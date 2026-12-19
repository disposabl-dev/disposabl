"use node";

import { createMcpAdapter, type McpAdapter, type McpClient } from "libfx/mcp";
import { components } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";

const REVYL_MCP_URL = "https://backend.revyl.ai/api/v1/mcp";
const ALLOWED_TOOLS = new Set([
  "start_device_session",
  "stop_device_session",
  "get_device_session",
  "list_device_sessions",
  "list_device_targets",
  "screenshot",
  "device_action",
  "device_instruction",
  "device_validation",
  "get_device_step",
  "get_device_logs",
  "get_device_hierarchy",
]);

const EMPTY_ADAPTER: McpAdapter = { tools: [], instructions: "", close: async () => {} };
const TOOL_CACHE_TTL_MS = 5 * 60_000;
let cachedTools: { apiKey: string; fetchedAt: number; tools: Array<{ name: string; [key: string]: unknown }> } | null = null;

async function parseMcpResponse(res: Response): Promise<{ result?: unknown; error?: { code?: number; message?: string } }> {
  const text = await res.text();
  if (!res.ok) throw new Error(`Revyl MCP HTTP ${res.status}: ${text.slice(0, 300)}`);
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("text/event-stream") || text.includes("\ndata: ") || text.startsWith("data: ")) {
    const payloads = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter((l) => l && l !== "[DONE]");
    for (let i = payloads.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(payloads[i]) as { result?: unknown; error?: { code?: number; message?: string } };
        if (parsed.result !== undefined || parsed.error !== undefined) return parsed;
      } catch { /* continue */ }
    }
    throw new Error(`Revyl MCP returned unreadable SSE stream: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as { result?: unknown; error?: { code?: number; message?: string } };
}

async function resolveDisposablUrl(ctx: ActionCtx, userId: Id<"users">, url: unknown): Promise<unknown> {
  if (typeof url !== "string" || !url.includes("/download?file=")) return url;
  try {
    const parsed = new URL(url);
    const fileId = parsed.searchParams.get("file");
    if (!fileId) return url;
    const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
    return info?.url || url;
  } catch {
    return url;
  }
}

async function rewriteArtifactUrls(ctx: ActionCtx, userId: Id<"users">, name: string, args: unknown): Promise<unknown> {
  if (!args || typeof args !== "object") return args;
  const rec = { ...(args as Record<string, unknown>) };
  if (name === "start_device_session") {
    if (rec.app_url) rec.app_url = await resolveDisposablUrl(ctx, userId, rec.app_url);
    if (rec.idle_timeout_seconds === undefined) rec.idle_timeout_seconds = 180;
  } else if (name === "device_action" && Array.isArray(rec.actions)) {
    rec.actions = await Promise.all(rec.actions.map(async (a) => {
      if (!a || typeof a !== "object") return a;
      const act = { ...(a as Record<string, unknown>) };
      if (act.url) act.url = await resolveDisposablUrl(ctx, userId, act.url);
      if (act.app_url) act.app_url = await resolveDisposablUrl(ctx, userId, act.app_url);
      return act;
    }));
  }
  return rec;
}

export async function createRevylMcpAdapter(ctx: ActionCtx, userId: Id<"users">): Promise<McpAdapter> {
  const apiKey = env.REVYL_API_KEY?.trim();
  if (!apiKey) return EMPTY_ADAPTER;

  let sessionId: string | null = null;
  let nextId = 1;

  const rpc = async (method: string, params: Record<string, unknown>, signal?: AbortSignal) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    const res = await fetch(REVYL_MCP_URL, {
      method: "POST",
      headers,
      signal: signal ?? AbortSignal.timeout(55_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    });
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    const body = await parseMcpResponse(res);
    if (body.error) throw new Error(`Revyl MCP ${method} error (${body.error.code ?? "?"}): ${body.error.message ?? "unknown"}`);
    return body.result;
  };

  try {
    const hasFreshTools =
      cachedTools && cachedTools.apiKey === apiKey && Date.now() - cachedTools.fetchedAt < TOOL_CACHE_TTL_MS;
    const ensureInitialized = async () => {
      if (sessionId) return;
      await rpc(
        "initialize",
        { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "disposabl", version: "1.0.0" } },
        AbortSignal.timeout(4_000),
      );
    };
    if (!hasFreshTools) await ensureInitialized();
    const client: McpClient = {
      getServerVersion: () => ({ name: "revyl" }),
      async listTools(params) {
        if (!params?.cursor && hasFreshTools && cachedTools) return { tools: cachedTools.tools };
        await ensureInitialized();
        const res = (await rpc("tools/list", params ? { cursor: params.cursor } : {}, AbortSignal.timeout(5_000))) as {
          tools?: Array<{ name?: string }>;
        };
        const tools = (res?.tools ?? []).filter(
          (t): t is { name: string } => typeof t.name === "string" && ALLOWED_TOOLS.has(t.name),
        );
        if (!params?.cursor) cachedTools = { apiKey, fetchedAt: Date.now(), tools };
        return { tools };
      },
      async callTool(params, _schema, options) {
        await ensureInitialized();
        const rewritten = await rewriteArtifactUrls(ctx, userId, params.name, params.arguments);
        return await rpc("tools/call", { name: params.name, arguments: rewritten ?? {} }, options?.signal);
      },
      async close() {
        if (!sessionId) return;
        const sid = sessionId;
        sessionId = null;
        await fetch(REVYL_MCP_URL, { method: "DELETE", headers: { Authorization: `Bearer ${apiKey}`, "Mcp-Session-Id": sid }, signal: AbortSignal.timeout(3_000) }).catch(() => {});
      },
    };
    return await createMcpAdapter(client, { serverName: "revyl", prefix: "revyl_" });
  } catch {
    return EMPTY_ADAPTER;
  }
}
