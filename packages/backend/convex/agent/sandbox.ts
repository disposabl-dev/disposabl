"use node";

import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { getServiceToken } from "convex/server";
import type { FxHostTool, FxToolResult } from "libfx";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { resolveConvexToken } from "../lib/convex";
import { resolveGithubToken } from "../lib/github";
import { MODELS, SANDBOX_SNAPSHOT } from "./config";
import { buildBackgroundToolchainSyncCommand } from "./toolchainSync";

const { boat: boatComp } = components;
export const boat = new Boat(boatComp), SANDBOX_TYPE = "default" as const, READY_STATES = new Set(["ready", "idle", "running"]);
export { SANDBOX_SNAPSHOT };
const BROKEN_STATES = new Set(["error", "cancelled", "deleted"]), OPTS = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 3600 } as const;
const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const lastWarmSyncAt = new Map<string, number>();
const GH_CRED_HELPER = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const MIME_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

export const userRef = (userId: string): SandboxRef => ({ ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` });
export const trim = (s: string) => (s.length <= 12_000 ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`);
const redactSecrets = (s: string): string => {
  const pk = env.PEACH_API_KEY?.trim();
  if (!pk) return s;
  let out = s.includes(pk) ? s.split(pk).join("[REDACTED]") : s;
  const b64 = Buffer.from(pk, "utf8").toString("base64");
  if (out.includes(b64)) out = out.split(b64).join("[REDACTED]");
  return out;
};
export const detectImageMediaType = (b: Uint8Array, path = ""): string | null =>
  b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "image/png"
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg"
    : b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 ? "image/gif"
    : b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45 ? "image/webp"
    : MIME_EXT[path.toLowerCase().split(".").pop() ?? ""] ?? null;
const isMissing = (e: unknown) => { const b = boatError(e); return b !== null && ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) || b.status === 410); };

async function resolveSandboxEnv(ctx: ActionCtx, userId: Id<"users">): Promise<Record<string, string>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const [gh, cx, key] = await Promise.all([
    saved?.github ? resolveGithubToken(userId, saved.github, (t) => ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: saved.github!.installationId, ...t }).then(() => {})).catch(() => null) : null,
    saved?.convex ? resolveConvexToken(userId, saved.convex).catch(() => null) : null,
    ctx.runAction(internal.platformKeys.issueSandboxApiKey, { userId }),
  ]);
  const revylKey = env.REVYL_API_KEY?.trim();
  return {
    DISPOSABL_API_KEY: key.apiKey, DISPOSABL_API_ORIGIN: key.origin,
    ...(revylKey && { REVYL_API_KEY: revylKey }),
    PEACH_AGENT: "1",
    ...(gh && { GH_TOKEN: gh, GITHUB_TOKEN: gh, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: GH_CRED_HELPER }),
    ...(cx && { CONVEX_OVERRIDE_ACCESS_TOKEN: cx, CONVEX_ACCESS_TOKEN: cx }),
  };
}

export class OutOfCreditsError extends Error {
  balance: number;
  plan: string | null;
  constructor(balance = 0, plan: string | null = null) {
    super("Out of credits");
    this.name = "OutOfCreditsError";
    this.balance = balance;
    this.plan = plan;
  }
}

export async function ensureSandbox(ctx: ActionCtx, userId: Id<"users">, threadId: string, ref: SandboxRef, check: boolean, halted: () => Promise<boolean>, log: (event: string, durationMs: number, data?: Record<string, unknown>) => void): Promise<{ ready: boolean; peachReady?: Promise<void> }> {
  const t0 = Date.now();
  let row = await ctx.runQuery(boatComp.sandboxes.get, ref), envCache: Record<string, string> | undefined, actionKind = "warm";
  const getEnv = async () => (envCache ??= await resolveSandboxEnv(ctx, userId));
  const boot = async (kind: "create" | "recreate" | "resume") => {
    const ts = Date.now();
    if (kind === "recreate") {
      await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
      await boat.destroy(ctx, ref);
    }
    const next = kind === "resume" ? await boat.resume(ctx, { ...ref, options: { ...OPTS, env: await getEnv() } }) : await boat.create(ctx, { ...ref, options: { ...OPTS, from: SANDBOX_SNAPSHOT, env: await getEnv() } });
    actionKind = kind;
    log(`sandbox_${kind}`, Date.now() - ts, { snapshot: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, state: next.state });
    return next;
  };
  if (!row?.sandboxId) row = await boot("create");
  else if (check && READY_STATES.has(row.state)) try { row = await boat.refresh(ctx, ref); } catch (e) { if (!isMissing(e)) throw e; row = await boot("recreate"); }
  if (BROKEN_STATES.has(row.state)) row = await boot("recreate");
  for (let delayMs = 250, deadline = Date.now() + 180_000; !READY_STATES.has(row.state); ) {
    if (await halted()) return { ready: false };
    if (BROKEN_STATES.has(row.state)) throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (row.state === "archived") try { row = await boot("resume"); } catch (e) { if (!isMissing(e)) throw e; row = await boot("recreate"); }
    else if (Date.now() > deadline) throw new Error(`Boat sandbox timed out (${row.state})`);
    else {
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(2_000, delayMs * 2);
      row = (await ctx.runQuery(boatComp.sandboxes.get, ref))!;
    }
  }
  let peachReady: Promise<void> | undefined;
  const peachKey = env.PEACH_API_KEY?.trim();
  const keyB64 = peachKey ? Buffer.from(peachKey, "utf8").toString("base64") : undefined;
  const now = Date.now();
  if (actionKind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    const cmds = [
      ...(keyB64
        ? [`if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi`]
        : []),
      buildBackgroundToolchainSyncCommand(keyB64),
    ];
    // Run Peach bridge bootstrap + non-blocking background One/Peach sync concurrently so
    // sandbox boot, agent startup, and `disposabl devices` are never blocked or interrupted.
    peachReady = boat.exec(ctx, {
      ...ref,
      command: cmds.join("\n"),
      timeoutSeconds: 25,
    }).then(() => undefined, () => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    // Warm sandboxes running past 6h silently kick off background sync with zero turn delay.
    peachReady = boat.exec(ctx, {
      ...ref,
      command: buildBackgroundToolchainSyncCommand(keyB64),
      timeoutSeconds: 10,
    }).then(() => undefined, () => undefined);
  }
  await ctx.runMutation(internal.metering.startSandboxBilling, { userId });
  log("sandbox_ready", Date.now() - t0, { actionKind, snapshot: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, threadId });
  return { ready: true, peachReady };
}

const hostTool = <T extends Record<string, unknown>>(name: string, description: string, props: Record<string, "string" | "integer">, required: string[], writes: boolean, execute: FxHostTool<T>["execute"]): FxHostTool<T> =>
  ({ name, description, idempotent: !writes, writes, execute, inputSchema: { type: "object", properties: Object.fromEntries(Object.entries(props).map(([k, type]) => [k, { type }])), required } });

export type ImageCache = Map<string, Promise<FxToolResult | null>>;

export function buildSandboxTools(p: { ctx: ActionCtx; userId: Id<"users">; gatewayBaseUrl: string; onUsage: (u: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cost?: number }) => void; readOnly?: boolean; peachReady?: Promise<void>; imageCache?: ImageCache }): FxHostTool[] {
  const { ctx, userId, gatewayBaseUrl, onUsage, readOnly = false, peachReady, imageCache } = p, ref = userRef(userId);
  const readFile = hostTool<{ path: string; offset?: number; limit?: number }>("read_file", "Read a UTF-8 file or inspect an image from the Boat sandbox.", { path: "string", offset: "integer", limit: "integer" }, ["path"], false, async ({ path, offset, limit }, { signal }) => {
    signal.throwIfAborted();
    if (/\.(png|jpe?g|webp|gif)$/i.test(path)) {
      const loadImg = async (): Promise<FxToolResult | null> => {
        const safe = path.replace(/'/g, "'\\''"), tmp = `/tmp/.img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
        const shrunk = await boat.exec(ctx, {
          ...ref,
          command: `export PATH="$HOME/.bun/bin:$PATH"; bun -e 'const img = new Bun.Image(process.argv[1]); const bytes = await img.resize(960, undefined, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).bytes(); process.stdout.write(Buffer.from(bytes).toString("base64"));' '${safe}' 2>/dev/null || (ffmpeg -y -loglevel error -i '${safe}' -vf "scale='min(960,iw)':-2" -q:v 6 '${tmp}' && base64 -w0 '${tmp}' && rm -f '${tmp}')`,
          timeoutSeconds: 15,
        }).catch(() => null);
        if (shrunk?.exitCode === 0 && shrunk.stdout.trim()) {
          const b64 = shrunk.stdout.trim();
          return { type: "libfx.tool-result", text: `Loaded ${path} (image/jpeg, ${Math.round((b64.length * 3) / 4)}B resized).`, images: [{ type: "image", mimeType: "image/jpeg", data: b64 }] };
        }
        const base64 = await boat.readFile(ctx, { ...ref, path, encoding: "base64" }), bytes = Buffer.from(base64, "base64"), mimeType = detectImageMediaType(bytes, path);
        return mimeType ? { type: "libfx.tool-result", text: `Loaded ${path} (${mimeType}, ${bytes.byteLength}B).`, images: [{ type: "image", mimeType, data: base64 }] } : null;
      };
      let pending = imageCache?.get(path);
      if (!pending) {
        pending = loadImg();
        imageCache?.set(path, pending);
      }
      const imgRes = await pending;
      if (imgRes) return imgRes;
      imageCache?.delete(path);
    }
    const content = redactSecrets(await boat.readFile(ctx, { ...ref, path, encoding: "utf8" }));
    if (offset === undefined && limit === undefined) return trim(content);
    const start = Math.max(0, (offset ?? 1) - 1), lines = content.split("\n");
    return trim(lines.slice(start, limit !== undefined ? start + Math.max(1, limit) : lines.length).join("\n"));
  });
  const webSearch = hostTool<{ query: string; maxResults?: number }>("web_search", "Search the web via Convex AI Gateway native grounding.", { query: "string", maxResults: "integer" }, ["query"], false, async ({ query, maxResults }, { signal, executionId }) => {
    signal.throwIfAborted();
    const creditCheck = await ctx.runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 }).catch(() => null);
    if (creditCheck?.enabled && !creditCheck.allowed) {
      throw new OutOfCreditsError(creditCheck.effectiveBalance, creditCheck.plan);
    }
    const t0 = Date.now();
    const res = await fetch(`${gatewayBaseUrl}/chat/completions`, { method: "POST", redirect: "manual", signal, headers: { Authorization: `Bearer ${await getServiceToken("ai-gateway")}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: MODELS.webSearch, user: userId, web_search_options: { search_context_size: "medium" }, plugins: [{ id: "web", engine: "native", max_results: Math.max(1, Math.min(10, Math.floor(maxResults ?? 5))) }], messages: [{ role: "system", content: "Return concise, factual answers with versions, dates, and cited URLs." }, { role: "user", content: query }] }) });
    if (!res.ok) throw new Error(`Web search failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string; annotations?: Array<{ type?: string; url_citation?: { title?: string; url?: string } }> } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number } };
    if (json.usage) {
      onUsage({ inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens, cacheReadTokens: json.usage.prompt_tokens_details?.cached_tokens, cost: json.usage.cost });
      await ctx.runAction(internal.metering.settleAiUsage, {
        userId,
        model: MODELS.webSearch,
        actionName: "tool.web_search",
        idempotencyKey: `ws:${userId}:${executionId ?? Date.now()}:${Date.now()}`,
        ...(typeof json.usage.prompt_tokens === "number" ? { promptTokens: json.usage.prompt_tokens } : {}),
        ...(typeof json.usage.completion_tokens === "number" ? { completionTokens: json.usage.completion_tokens } : {}),
        ...(typeof json.usage.prompt_tokens_details?.cached_tokens === "number" ? { cachedTokens: json.usage.prompt_tokens_details.cached_tokens } : {}),
        ...(typeof json.usage.cost === "number" && Number.isFinite(json.usage.cost) ? { costUsd: json.usage.cost } : {}),
        latencyMs: Date.now() - t0,
      }).catch((err) => {
        console.error(JSON.stringify({ category: "metering", event: "web_search_settle_failed", userId, error: err instanceof Error ? err.message : String(err) }));
      });
    }
    const msg = json.choices?.[0]?.message;
    return { query, answer: trim(msg?.content?.trim() ?? ""), sources: (msg?.annotations ?? []).filter((a) => a.type === "url_citation" && a.url_citation?.url).map((a) => ({ title: a.url_citation!.title ?? a.url_citation!.url!, url: a.url_citation!.url! })) };
  });
  const listFiles = hostTool<{ dir: string; maxDepth?: number }>("list_files", "List files in a directory inside the Boat sandbox (excludes node_modules, .git, dist).", { dir: "string", maxDepth: "integer" }, ["dir"], false, async ({ dir, maxDepth }, { signal }) => {
    signal.throwIfAborted();
    const depth = Math.max(1, Math.min(6, Math.floor(maxDepth ?? 4))), safeDir = dir.replace(/'/g, "'\\''");
    const r = await boat.exec(ctx, { ...ref, command: `find '${safeDir}' -maxdepth ${depth} -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist/*' -not -path '*/_generated/*' | sort | head -n 300`, timeoutSeconds: 30 });
    return trim(r.stdout || r.stderr || "(empty)");
  });
  if (readOnly) return [listFiles, readFile, webSearch];
  return [
    hostTool<{ command: string; timeoutSeconds?: number }>("bash", "Run one shell command in the user's persistent Ubuntu Boat sandbox.", { command: "string", timeoutSeconds: "integer" }, ["command"], true, async ({ command, timeoutSeconds }, { signal }) => { signal.throwIfAborted(); if (peachReady && /\bpeach\b/i.test(command)) await peachReady; const r = await boat.exec(ctx, { ...ref, command: `[ -x /opt/disposabl/bin/one ] && export ONE_CLI_PREFIX=/opt/disposabl\nexport PATH="/opt/disposabl/bin:$HOME/.revyl/bin:$HOME/.bun/bin:$HOME/.local/bin:$PATH"\n${command}`, timeoutSeconds: Math.max(5, Math.min(600, Math.floor(timeoutSeconds ?? 300))) }); return { exitCode: r.exitCode, timedOut: r.timedOut, stdout: trim(redactSecrets(r.stdout)), stderr: trim(redactSecrets(r.stderr)) }; }),
    readFile,
    hostTool<{ path: string; content: string }>("write_file", "Create or overwrite a UTF-8 file in the Boat sandbox.", { path: "string", content: "string" }, ["path", "content"], true, async ({ path, content }, { signal }) => { signal.throwIfAborted(); await boat.writeFile(ctx, { ...ref, path, content, encoding: "utf8" }); return { ok: true, path, bytes: Buffer.byteLength(content, "utf8") }; }),
    hostTool<{ path: string; old_string: string; new_string: string }>("edit_file", "Replace one exact unique substring in a UTF-8 file in the Boat sandbox.", { path: "string", old_string: "string", new_string: "string" }, ["path", "old_string", "new_string"], true, async ({ path, old_string, new_string }, { signal }) => {
      signal.throwIfAborted();
      if (!old_string) throw new Error(`old_string must match uniquely in ${path}`);
      if (old_string.length + new_string.length <= 24_000) {
        const payload = Buffer.from(JSON.stringify({ path, old_string, new_string }), "utf8").toString("base64");
        const r = await boat.exec(ctx, {
          ...ref,
          command: `export PATH="$HOME/.bun/bin:$PATH"; bun -e 'const fs=require("node:fs");const{path,old_string,new_string}=JSON.parse(Buffer.from(process.argv[1],"base64").toString("utf8"));const c=fs.readFileSync(path,"utf8"),i=c.indexOf(old_string);if(i===-1||c.indexOf(old_string,i+old_string.length)!==-1){process.stderr.write("UNIQUE_MATCH_ERR");process.exit(2);}fs.writeFileSync(path,c.slice(0,i)+new_string+c.slice(i+old_string.length),"utf8");' '${payload}'`,
          timeoutSeconds: 20,
        });
        if (r.exitCode === 0) return { ok: true, path };
        if (r.exitCode === 2 && r.stderr.includes("UNIQUE_MATCH_ERR")) throw new Error(`old_string must match uniquely in ${path}`);
      }
      const content = await boat.readFile(ctx, { ...ref, path, encoding: "utf8" }), i = content.indexOf(old_string);
      if (i === -1 || content.indexOf(old_string, i + old_string.length) !== -1) throw new Error(`old_string must match uniquely in ${path}`);
      await boat.writeFile(ctx, { ...ref, path, content: content.slice(0, i) + new_string + content.slice(i + old_string.length), encoding: "utf8" });
      return { ok: true, path };
    }),
    webSearch,
  ];
}
