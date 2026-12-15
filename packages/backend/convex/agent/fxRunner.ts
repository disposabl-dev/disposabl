"use node";

import {
  compressUIMessageChunks,
  DeltaStreamer,
  saveMessage,
} from "@convex-dev/agent";
import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { getServiceToken, getServiceUrl } from "convex/server";
import { ConvexError, v } from "convex/values";
import {
  createFxEngine,
  FxFencedError,
  type FxFetch,
  type FxHostTool,
  type FxPromptBlock,
  type FxToolResult,
  type FxUsage,
  type Persistence,
} from "libfx";
import { createSkillsAdapter } from "libfx/skills";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { resolveConvexToken } from "../lib/convex";
import { ensure } from "../lib/errors";
import { resolveGithubToken } from "../lib/github";
import { checkBudget, stopped } from "./internal";
import { buildConvexGatewayProvider, MODELS, type SubagentRole } from "./models";
import { DEFAULT_SKILLS } from "./skills";

const { agent: agentComp, boat: boatComp, files } = components;
const boat = new Boat(boatComp);

const PRODUCTION_GATEWAY_HOST = "https://ai-gateway.convex.dev";
const SANDBOX_SNAPSHOT = "android-dual-emu";
const SANDBOX_TYPE = "large" as const;
const createBaseOptions = { from: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 1800 } as const;
const resumeBaseOptions = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 1800 } as const;
const SANDBOX_SETUP_COMMAND =
  'npm install -g @disposabl/cli@latest; command -v one >/dev/null 2>&1 || (curl -fsSL https://onestack.dev/install.sh | ONE_NO_MODIFY_PATH=1 sh && ln -sf "$HOME/.local/bin/one" "$(dirname "$(command -v node)")/one")';
const gitHubCredentialHelper =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const ready = new Set(["ready", "idle", "running"]);
const broken = new Set(["error", "cancelled", "deleted"]);
const userRef = (userId: string): SandboxRef => ({ ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` });

// Yield cleanly before Convex's 10-minute Node action limit so workflow resumes seamlessly.
const DEFAULT_YIELD_BUDGET_MS = 7 * 60_000;
const INLINE_JOURNAL_MAX_BYTES = 512 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const trim = (s: string) =>
  s.length <= 12_000 ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`;

const BASE_INSTRUCTIONS = [
  "You are Disposabl, an expert software engineering agent running outside the user's persistent Ubuntu Boat sandbox.",
  "Use `bash`, `read_file`, `write_file`, and `edit_file` to work inside the sandbox (working directory resets per bash call; use absolute paths or chain commands).",
  "Use `read_file` on PNG, JPEG, WebP, or GIF screenshots (e.g. from web previews or Android emulators) to visually inspect images directly.",
  "Use `subagent` to delegate focused parallel or isolated tasks (roles: `coder`, `research`, `qa`, `design`).",
  "Use `web_search` for up-to-date documentation, package versions, and web research.",
  "When connected, GitHub (`gh`/`git`), Convex (`convex`), One (`one`), the Disposabl CLI (`disposabl`), OpenJDK 21, and the Android SDK/NDK (`ANDROID_HOME=/opt/android-sdk`) are ready in the sandbox. Two headless Android 17 emulators (`emulator-5554`, `emulator-5556`) auto-start on boot/resume; run `wait-for-emulators` before `adb`. Report what you verified.",
].join(" ");

export type TurnOutcome =
  | { kind: "done" }
  | { kind: "failed" }
  | { kind: "continue"; promptMessageId: string; order: number; resume: boolean; nextStepIndex: number };

export const turnOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({ kind: v.literal("failed") }),
  v.object({
    kind: v.literal("continue"),
    promptMessageId: v.string(),
    order: v.number(),
    resume: v.boolean(),
    nextStepIndex: v.number(),
  }),
);

type TrackedUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  hasTokens: boolean;
  hasCost: boolean;
};

function createTrackedUsage(): TrackedUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    hasTokens: false,
    hasCost: false,
  };
}

function addFxUsage(target: TrackedUsage, usage?: FxUsage) {
  if (!usage) return;
  if (typeof usage.inputTokens === "number") {
    target.inputTokens += usage.inputTokens;
    target.hasTokens = true;
  }
  if (typeof usage.cacheReadTokens === "number") {
    target.cachedInputTokens += usage.cacheReadTokens;
    target.hasTokens = true;
  }
  if (typeof usage.outputTokens === "number") {
    target.outputTokens += usage.outputTokens;
    target.hasTokens = true;
  }
}

function detectImageMediaType(bytes: Uint8Array, filePath: string): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return null;
}

function isLikelyImagePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  for (const ext of IMAGE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

async function resolveGatewayBaseUrl(): Promise<string> {
  const serviceUrl = await getServiceUrl("ai-gateway").catch(() => "");
  return `${(serviceUrl || PRODUCTION_GATEWAY_HOST).replace(/\/+$/, "")}/v1`;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Convex DB + Storage Persistence adapter for libfx.
 * Enforces CAS fencing via FxFencedError and keeps checkpoints/large records in Convex storage.
 */
function createConvexPersistence(
  ctx: ActionCtx,
  userId: Id<"users">,
  threadId: string,
): Persistence {
  return {
    async load() {
      const state = await ctx.runQuery(internal.agent.persistence.load, { threadId });
      let checkpoint: { data: Uint8Array; through: string } | undefined;
      if (state.checkpointStorageId && state.checkpointThrough) {
        const blob = await ctx.storage.get(state.checkpointStorageId);
        if (blob) {
          checkpoint = {
            through: state.checkpointThrough,
            data: new Uint8Array(await blob.arrayBuffer()),
          };
        }
      }
      const journal: Array<{ cursor: string; data: Uint8Array }> = [];
      for (const rec of state.records) {
        if (rec.data) {
          journal.push({ cursor: rec.cursor, data: new Uint8Array(rec.data) });
        } else if (rec.storageId) {
          const blob = await ctx.storage.get(rec.storageId);
          if (blob) {
            journal.push({ cursor: rec.cursor, data: new Uint8Array(await blob.arrayBuffer()) });
          }
        }
      }
      return {
        ...(checkpoint ? { checkpoint } : {}),
        ...(journal.length > 0 ? { journal } : {}),
        head: state.headCursor,
      };
    },
    async append({ expected, idempotencyKey, data }) {
      const buf = toArrayBuffer(data);
      let storageId: Id<"_storage"> | undefined;
      let inlineData: ArrayBuffer | undefined;
      if (buf.byteLength > INLINE_JOURNAL_MAX_BYTES) {
        storageId = await ctx.storage.store(new Blob([buf], { type: "application/octet-stream" }));
      } else {
        inlineData = buf;
      }
      const res = await ctx.runMutation(internal.agent.persistence.append, {
        userId,
        threadId,
        expected,
        idempotencyKey,
        ...(inlineData !== undefined ? { data: inlineData } : {}),
        ...(storageId !== undefined ? { storageId } : {}),
      });
      if (!res.ok) {
        throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
      }
      return { cursor: res.cursor };
    },
    async saveCheckpoint({ through, data }) {
      const storageId = await ctx.storage.store(
        new Blob([toArrayBuffer(data)], { type: "application/octet-stream" }),
      );
      await ctx.runMutation(internal.agent.persistence.saveCheckpoint, {
        userId,
        threadId,
        through,
        storageId,
      });
    },
  };
}

function parseCostFromUsageObject(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const cost = (usage as { cost?: unknown }).cost;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : undefined;
}

/**
 * Wraps fetch for libfx custom provider requests:
 * - Pins Convex AI Gateway KV-cache shard (`session_id`, `prompt_cache_key`, `cache_control`, `user`).
 * - Preserves `redirect: "manual"` as required by libfx.
 * - Non-invasively taps SSE / JSON responses to capture Convex AI Gateway dollar cost.
 */
function readBodyText(body: RequestInit["body"]): string | null {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (ArrayBuffer.isView(body)) {
    return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  }
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  return null;
}

function createGatewayFetch(
  threadId: string,
  userId: string,
  usageTracker: TrackedUsage,
  onHttpError?: (status: number, message: string) => void,
): FxFetch {
  return async (input, init) => {
    let nextInit = init;
    const rawBody = input.endsWith("/chat/completions") ? readBodyText(init?.body) : null;
    if (rawBody !== null) {
      try {
        const body = JSON.parse(rawBody) as Record<string, unknown>;
        body.session_id = threadId;
        body.prompt_cache_key = threadId;
        body.user = userId;
        if (body.cache_control === undefined) {
          body.cache_control = { type: "ephemeral" };
        }
        if (Array.isArray(body.tools) && body.tools.length > 0 && body.tool_choice === undefined) {
          body.tool_choice = "auto";
        }
        nextInit = { ...init, body: JSON.stringify(body) };
      } catch {
        // Leave non-JSON body untouched.
      }
    }

    const response = await globalThis.fetch(input, nextInit);
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok) {
      if (onHttpError) {
        const bodyText = await response.clone().text().catch(() => "");
        onHttpError(response.status, bodyText.slice(0, 400));
      }
      return response;
    }
    if (!response.body) return response;

    if (contentType.includes("text/event-stream")) {
      const decoder = new TextDecoder();
      let buffer = "";
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(chunk);
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const dataStr = trimmed.slice(5).trim();
            if (!dataStr || dataStr === "[DONE]") continue;
            try {
              const parsed = JSON.parse(dataStr) as { usage?: unknown };
              const cost = parseCostFromUsageObject(parsed.usage);
              if (cost !== undefined) {
                usageTracker.costUsd += cost;
                usageTracker.hasCost = true;
              }
            } catch {
              // Ignore partial/non-JSON SSE frames.
            }
          }
        },
      });
      return new Response(response.body.pipeThrough(tap), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    if (contentType.includes("application/json")) {
      const cloned = response.clone();
      void cloned
        .json()
        .then((parsed: unknown) => {
          const cost = parseCostFromUsageObject((parsed as { usage?: unknown } | null)?.usage);
          if (cost !== undefined) {
            usageTracker.costUsd += cost;
            usageTracker.hasCost = true;
          }
        })
        .catch(() => {});
    }

    return response;
  };
}

async function runMetaWebSearch(args: {
  query: string;
  maxResults: number;
  gatewayBaseUrl: string;
  userId: string;
  usageTracker: TrackedUsage;
  signal: AbortSignal;
}) {
  const token = await getServiceToken("ai-gateway");
  const response = await globalThis.fetch(`${args.gatewayBaseUrl}/chat/completions`, {
    method: "POST",
    redirect: "manual",
    signal: args.signal,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: MODELS.webSearch,
      user: args.userId,
      plugins: [{ id: "web", engine: "native", max_results: args.maxResults }],
      web_search_options: { search_context_size: "medium" },
      messages: [
        {
          role: "system",
          content:
            "Search the web using native web grounding and return a concise, factual answer with exact dates, versions, and key details. Cite sources.",
        },
        { role: "user", content: args.query },
      ],
    }),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Meta web search failed (${response.status}): ${errText.slice(0, 400)}`);
  }
  const json = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string;
        annotations?: Array<{
          type?: string;
          url_citation?: { title?: string; url?: string; content?: string };
        }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      cost?: number;
    };
  };
  if (json.usage) {
    addFxUsage(args.usageTracker, {
      inputTokens: json.usage.prompt_tokens,
      outputTokens: json.usage.completion_tokens,
      cacheReadTokens: json.usage.prompt_tokens_details?.cached_tokens,
    });
    if (typeof json.usage.cost === "number") {
      args.usageTracker.costUsd += json.usage.cost;
      args.usageTracker.hasCost = true;
    }
  }
  const message = json.choices?.[0]?.message;
  const sources = (message?.annotations ?? [])
    .filter((a) => a.type === "url_citation" && a.url_citation?.url)
    .map((a) => ({
      title: a.url_citation!.title ?? a.url_citation!.url!,
      url: a.url_citation!.url!,
      ...(a.url_citation!.content ? { snippet: a.url_citation!.content.slice(0, 300) } : {}),
    }));
  return {
    query: args.query,
    model: MODELS.webSearch,
    answer: trim(message?.content?.trim() ?? ""),
    sources,
  };
}

function buildSandboxAndWebTools(params: {
  ctx: ActionCtx;
  userId: Id<"users">;
  gatewayBaseUrl: string;
  usageTracker: TrackedUsage;
  readOnly?: boolean;
  afterTool?: () => Promise<void>;
}): FxHostTool[] {
  const { ctx, userId, gatewayBaseUrl, usageTracker, readOnly = false, afterTool } = params;
  const ref = userRef(userId);

  const readFileTool: FxHostTool<{ path: string; offset?: number; limit?: number }> = {
    name: "read_file",
    description:
      "Read a text file or visually inspect an image file (PNG, JPEG, WebP, GIF) from the user's persistent Boat sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or sandbox-relative file path." },
        offset: { type: "integer", description: "Optional 1-based starting line number for text files." },
        limit: { type: "integer", description: "Optional max number of lines to return for text files." },
      },
      required: ["path"],
    },
    idempotent: true,
    writes: false,
    async execute({ path, offset, limit }, { signal }) {
      signal.throwIfAborted();
      if (isLikelyImagePath(path)) {
        const base64 = await boat.readFile(ctx, { ...ref, path, encoding: "base64" });
        const bytes = Buffer.from(base64, "base64");
        const mediaType = detectImageMediaType(bytes, path);
        if (mediaType) {
          const result: FxToolResult = {
            type: "libfx.tool-result",
            text: `Loaded image ${path} (${mediaType}, ${bytes.byteLength} bytes).`,
            images: [{ type: "image", mimeType: mediaType, data: base64 }],
          };
          return result;
        }
      }
      const content = await boat.readFile(ctx, { ...ref, path, encoding: "utf8" });
      if (offset !== undefined || limit !== undefined) {
        const lines = content.split("\n");
        const start = Math.max(0, (offset ?? 1) - 1);
        const end = limit !== undefined ? start + Math.max(1, limit) : lines.length;
        return trim(lines.slice(start, end).join("\n"));
      }
      return trim(content);
    },
  };

  const webSearchTool: FxHostTool<{ query: string; maxResults?: number }> = {
    name: "web_search",
    description:
      "Search the web using Meta's native web search grounding via Convex AI Gateway and return grounded facts with source URLs.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Focused web search query." },
        maxResults: { type: "integer", description: "Maximum web results to consult (1-10, default 5)." },
      },
      required: ["query"],
    },
    idempotent: true,
    writes: false,
    async execute({ query, maxResults }, { signal }) {
      signal.throwIfAborted();
      const clamped = Math.max(1, Math.min(10, Math.floor(maxResults ?? 5)));
      return runMetaWebSearch({
        query,
        maxResults: clamped,
        gatewayBaseUrl,
        userId,
        usageTracker,
        signal,
      });
    },
  };

  if (readOnly) {
    return [readFileTool, webSearchTool];
  }

  const bashTool: FxHostTool<{ command: string; timeoutSeconds?: number }> = {
    name: "bash",
    description: "Run one shell command in the user's persistent Ubuntu Boat sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run inside the sandbox." },
        timeoutSeconds: { type: "integer", description: "Command timeout in seconds (default 300, max 600)." },
      },
      required: ["command"],
    },
    idempotent: false,
    writes: true,
    async execute({ command, timeoutSeconds }, { signal }) {
      signal.throwIfAborted();
      const clampedTimeout = Math.max(5, Math.min(600, Math.floor(timeoutSeconds ?? 300)));
      const r = await boat.exec(ctx, { ...ref, command, timeoutSeconds: clampedTimeout });
      await afterTool?.();
      return {
        exitCode: r.exitCode,
        timedOut: r.timedOut,
        stdout: trim(r.stdout),
        stderr: trim(r.stderr),
      };
    },
  };

  const writeFileTool: FxHostTool<{ path: string; content: string }> = {
    name: "write_file",
    description: "Create or overwrite a UTF-8 text file in the user's persistent Boat sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path inside the sandbox." },
        content: { type: "string", description: "Full UTF-8 file contents." },
      },
      required: ["path", "content"],
    },
    idempotent: false,
    writes: true,
    async execute({ path, content }, { signal }) {
      signal.throwIfAborted();
      await boat.writeFile(ctx, { ...ref, path, content, encoding: "utf8" });
      return { ok: true, path, bytes: Buffer.byteLength(content, "utf8") };
    },
  };

  const editFileTool: FxHostTool<{ path: string; old_string: string; new_string: string }> = {
    name: "edit_file",
    description: "Replace one exact unique substring inside an existing UTF-8 file in the Boat sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path inside the sandbox." },
        old_string: { type: "string", description: "Exact existing substring to replace (must occur once)." },
        new_string: { type: "string", description: "Replacement text." },
      },
      required: ["path", "old_string", "new_string"],
    },
    idempotent: false,
    writes: true,
    async execute({ path, old_string, new_string }, { signal }) {
      signal.throwIfAborted();
      const content = await boat.readFile(ctx, { ...ref, path, encoding: "utf8" });
      if (!old_string) throw new Error("old_string must be non-empty");
      const firstIdx = content.indexOf(old_string);
      if (firstIdx === -1) throw new Error(`old_string not found in ${path}`);
      if (content.indexOf(old_string, firstIdx + old_string.length) !== -1) {
        throw new Error(`old_string occurs more than once in ${path}; provide more surrounding context`);
      }
      const updated = content.slice(0, firstIdx) + new_string + content.slice(firstIdx + old_string.length);
      await boat.writeFile(ctx, { ...ref, path, content: updated, encoding: "utf8" });
      return { ok: true, path };
    },
  };

  return [bashTool, readFileTool, writeFileTool, editFileTool, webSearchTool];
}

function buildSubagentTool(params: {
  ctx: ActionCtx;
  userId: Id<"users">;
  threadId: string;
  gatewayBaseUrl: string;
  usageTracker: TrackedUsage;
  skills: ReturnType<typeof createSkillsAdapter>;
}): FxHostTool<{ role?: SubagentRole; task: string; model?: string }> {
  const { ctx, userId, threadId, gatewayBaseUrl, usageTracker, skills } = params;
  return {
    name: "subagent",
    description:
      "Delegate a focused subtask to a specialized child libfx agent running outside the sandbox. Roles: `coder` (full sandbox tools), `qa` (full sandbox + visual screenshot inspection), `research` (read-only files + Meta web search), `design` (read-only visual review + web search).",
    inputSchema: {
      type: "object",
      properties: {
        role: {
          type: "string",
          enum: ["coder", "research", "qa", "design"],
          description: "Subagent specialization (default: coder).",
        },
        task: { type: "string", description: "Clear self-contained task description and expected output." },
        model: { type: "string", description: "Optional model ID override for this subagent." },
      },
      required: ["task"],
    },
    idempotent: false,
    writes: false,
    async execute({ role = "coder", task, model }, toolCtx) {
      toolCtx.signal.throwIfAborted();
      const readOnly = role === "research" || role === "design";
      const defaultChoice = MODELS.subagents[role] ?? MODELS.subagents.coder;
      const chosenModel = model?.trim() ? { id: model.trim(), effort: defaultChoice.effort } : defaultChoice;
      const childSessionId = `${threadId}-sub-${role}-${toolCtx.executionId}`
        .replace(/[^A-Za-z0-9._-]/g, "-")
        .slice(0, 255);
      const childTools = [
        ...buildSandboxAndWebTools({ ctx, userId, gatewayBaseUrl, usageTracker, readOnly }),
        ...skills.tools,
      ];
      const childInstructions = [
        `You are a focused Disposabl ${role} subagent. Complete the assigned task thoroughly and return a concise, verified summary.`,
        readOnly
          ? "You have read-only sandbox file access (including visual screenshot inspection via `read_file`) and `web_search`."
          : "You have full sandbox tools (`bash`, `read_file`, `write_file`, `edit_file`) and `web_search`.",
        skills.instructions,
      ]
        .filter(Boolean)
        .join("\n\n");

      const childEngine = await createFxEngine({
        provider: buildConvexGatewayProvider(gatewayBaseUrl, [chosenModel.id]),
        model: chosenModel,
        sessionId: childSessionId,
        credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }),
        fetch: createGatewayFetch(childSessionId, userId, usageTracker),
        instructions: childInstructions,
        tools: childTools,
        ...(toolCtx.observation ? { observe: toolCtx.observation.childObserve() } : {}),
      });

      const toolCalls: Array<{ name: string; isError: boolean }> = [];
      let output = "";
      try {
        const turn = childEngine.prompt(task, { signal: toolCtx.signal });
        for await (const event of turn) {
          if (event.type === "text_delta") {
            output += event.delta;
          } else if (event.type === "tool_end") {
            toolCalls.push({ name: event.name, isError: event.isError });
          }
        }
        const result = await turn.result;
        addFxUsage(usageTracker, result.usage);
        return {
          role,
          model: chosenModel.id,
          stopReason: result.stopReason,
          output: trim(output.trim()),
          toolCalls,
        };
      } finally {
        await childEngine.close().catch(() => {});
      }
    },
  };
}

async function latestAt(ctx: ActionCtx, threadId: string, upToAndIncludingMessageId: string) {
  const paginationOpts = { cursor: null, numItems: 1 };
  const args = { threadId, upToAndIncludingMessageId, order: "desc" as const, paginationOpts };
  return (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, args)).page[0];
}

async function listPendingUserMessages(
  ctx: ActionCtx,
  threadId: string,
  fromOrder: number,
  stoppedThroughOrder: number | undefined,
) {
  const page = await ctx.runQuery(agentComp.messages.listMessagesByThreadId, {
    threadId,
    order: "desc",
    statuses: ["success"],
    paginationOpts: { cursor: null, numItems: 25 },
  });
  const pending = page.page.filter(
    (m) =>
      m.message?.role === "user" &&
      m.order >= fromOrder &&
      (stoppedThroughOrder === undefined || m.order > stoppedThroughOrder),
  );
  pending.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
  return pending;
}

async function listSteeredUserMessages(
  ctx: ActionCtx,
  threadId: string,
  afterOrder: number,
  stoppedThroughOrder: number | undefined,
) {
  return listPendingUserMessages(ctx, threadId, afterOrder + 1, stoppedThroughOrder);
}

const isStopMsg = (m: Awaited<ReturnType<typeof latestAt>>, order: number) =>
  m?.order === order && m.status === "failed" && m.error === stopped;

function isPermanent(error: unknown) {
  const b = boatError(error);
  if (b) return b.status >= 400 && b.status < 500 && ![408, 409, 429].includes(b.status);
  if (error instanceof ConvexError) return true;
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500 && ![408, 409, 429].includes(status)) {
      return true;
    }
  }
  return false;
}

function extractTextFromMessage(message: { content?: unknown } | undefined): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) => (part && typeof part === "object" && (part as { type?: string }).type === "text" ? String((part as { text?: string }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

async function buildPromptBlocks(
  ctx: ActionCtx,
  userId: string,
  message: { content?: unknown } | undefined,
): Promise<FxPromptBlock[]> {
  if (!message) return [];
  if (typeof message.content === "string") {
    return message.content ? [{ type: "text", text: message.content }] : [];
  }
  if (!Array.isArray(message.content)) return [];
  const blocks: FxPromptBlock[] = [];
  let total = 0;
  for (const part of message.content) {
    if (!part || typeof part !== "object") continue;
    const rec = part as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text.length > 0) {
      blocks.push({ type: "text", text: rec.text });
      continue;
    }
    if (rec.type === "file") {
      const data = rec.data as { type?: string; reference?: { disposabl?: string } } | undefined;
      const fileId = data?.type === "reference" ? data.reference?.disposabl : undefined;
      if (!fileId) continue;
      const { url, size, contentType } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      const mediaType = (typeof rec.mediaType === "string" ? rec.mediaType : contentType) || "application/octet-stream";
      if (size === undefined) {
        const probe = await globalThis.fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
        await probe.body?.cancel();
        const retryable = probe.status >= 500 || probe.status === 429;
        if (probe.status !== 416 && !probe.ok) {
          throw retryable ? new Error(`HTTP ${probe.status}`) : new ConvexError("Attachment download failed.");
        }
        const range = /\/(\d+)$/.exec(probe.headers.get("content-range") ?? "")?.[1];
        const bytes = Number(range ?? probe.headers.get("content-length") ?? NaN);
        ensure(Number.isFinite(bytes), "Attachment size could not be determined.");
        total = checkBudget(bytes, total);
      } else {
        total = checkBudget(size, total);
      }
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const dl = await globalThis.fetch(url, { redirect: "error" });
        if (!dl.ok) throw new ConvexError("Attachment download failed.");
        const bytes = new Uint8Array(await dl.arrayBuffer());
        const detected = detectImageMediaType(bytes, "");
        if (detected) {
          blocks.push({ type: "image", data: bytes, mimeType: detected });
        } else {
          const filename = typeof rec.filename === "string" ? rec.filename : fileId;
          blocks.push({
            type: "text",
            text: `[Attached image (${mediaType}): ${filename} — ${url}]`,
          });
        }
      } else {
        const filename = typeof rec.filename === "string" ? rec.filename : fileId;
        blocks.push({
          type: "text",
          text: `[Attached file (${mediaType}): ${filename} — ${url}]`,
        });
      }
    }
  }
  return blocks;
}

async function sandboxEnv(ctx: ActionCtx, userId: Id<"users">): Promise<Record<string, string>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const [githubToken, convexToken, disposablKey] = await Promise.all([
    saved?.github
      ? resolveGithubToken(userId, saved.github, async (tokens) => {
          await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
            userId,
            installationId: saved.github!.installationId,
            ...tokens,
          });
        }).catch((error) => {
          console.warn("Sandbox GitHub token unavailable", userId, error);
          return null;
        })
      : Promise.resolve(null),
    saved?.convex
      ? resolveConvexToken(userId, saved.convex).catch((error) => {
          console.warn("Sandbox Convex token unavailable", userId, error);
          return null;
        })
      : Promise.resolve(null),
    ctx.runAction(internal.platformKeys.issueSandboxApiKey, { userId }),
  ]);

  const envVars: Record<string, string> = {
    DISPOSABL_API_KEY: disposablKey.apiKey,
    DISPOSABL_API_ORIGIN: disposablKey.origin,
    ANDROID_HOME: "/opt/android-sdk",
    ANDROID_SDK_ROOT: "/opt/android-sdk",
    JAVA_HOME: "/usr/lib/jvm/java-21-openjdk-amd64",
  };
  if (githubToken) {
    envVars.GH_TOKEN = githubToken;
    envVars.GITHUB_TOKEN = githubToken;
    envVars.GIT_CONFIG_COUNT = "2";
    envVars.GIT_CONFIG_KEY_0 = "credential.https://github.com.helper";
    envVars.GIT_CONFIG_VALUE_0 = "";
    envVars.GIT_CONFIG_KEY_1 = "credential.https://github.com.helper";
    envVars.GIT_CONFIG_VALUE_1 = gitHubCredentialHelper;
  }
  if (convexToken) {
    envVars.CONVEX_OVERRIDE_ACCESS_TOKEN = convexToken;
    envVars.CONVEX_ACCESS_TOKEN = convexToken;
  }
  return envVars;
}

function missingSandbox(error: unknown) {
  const b = boatError(error);
  return b !== null && ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) || b.status === 410);
}

async function ensureSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef,
  check: boolean,
  halted: () => Promise<boolean>,
) {
  let row = await ctx.runQuery(boatComp.sandboxes.get, ref);
  let resolvedEnv: Record<string, string> | undefined;
  const getEnv = async () => (resolvedEnv ??= await sandboxEnv(ctx, userId));
  const getCreateOptions = async () => ({ ...createBaseOptions, env: await getEnv() });
  const getResumeOptions = async () => ({ ...resumeBaseOptions, env: await getEnv() });

  let opened = false;
  const recreate = async () => {
    await boat.destroy(ctx, ref);
    const created = await boat.create(ctx, { ...ref, options: await getCreateOptions() });
    opened = true;
    return created;
  };

  if (!row?.sandboxId) {
    row = await boat.create(ctx, { ...ref, options: await getCreateOptions() });
    opened = true;
  } else if (check && ready.has(row.state)) {
    try {
      row = await boat.refresh(ctx, ref);
    } catch (error) {
      if (!missingSandbox(error)) throw error;
      row = await recreate();
    }
  }
  if (broken.has(row.state)) {
    row = await recreate();
  }
  for (const deadline = Date.now() + 180_000; !ready.has(row.state); ) {
    if (await halted()) return false;
    if (broken.has(row.state)) {
      throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    }
    if (row.state === "archived") {
      try {
        row = await boat.resume(ctx, { ...ref, options: await getResumeOptions() });
        opened = true;
      } catch (error) {
        if (!missingSandbox(error)) throw error;
        row = await recreate();
      }
    } else if (Date.now() > deadline) {
      throw new Error(`Boat sandbox timed out (${row.state})`);
    } else {
      await new Promise((r) => setTimeout(r, 2_000));
      row = (await ctx.runQuery(boatComp.sandboxes.get, ref))!;
    }
  }
  if (opened) {
    if (await halted()) return false;
    await boat
      .exec(ctx, { ...ref, command: SANDBOX_SETUP_COMMAND, timeoutSeconds: 90 })
      .catch((error) => console.warn("Sandbox CLI/One setup failed", userId, error));
  }
  return true;
}

export const runTurn = internalAction({
  args: {
    userId: v.id("users"),
    promptMessageId: v.string(),
    order: v.number(),
    resume: v.boolean(),
    stepIndex: v.number(),
    yieldBudgetMs: v.optional(v.number()),
  },
  returns: turnOutcome,
  handler: async (
    ctx,
    { userId, promptMessageId, order, resume, stepIndex, yieldBudgetMs },
  ): Promise<TurnOutcome> => {
    const ref = userRef(userId);
    const readState = () => ctx.runQuery(internal.agent.internal.getThreadState, { userId });

    let outcome: TurnOutcome = { kind: "done" };
    let activeOrder = order;
    let activePromptId = promptMessageId;
    let halted = async () => false;

    try {
      const initialState = await readState();
      if (!initialState) return outcome;
      const { threadId } = initialState;

      halted = async () => {
        const [state, latest] = await Promise.all([readState(), latestAt(ctx, threadId, activePromptId)]);
        return (
          (state?.stoppedThroughOrder !== undefined && state.stoppedThroughOrder >= activeOrder) ||
          isStopMsg(latest, activeOrder)
        );
      };

      const readPendingSteered = async () => {
        const state = await readState();
        return listSteeredUserMessages(ctx, threadId, activeOrder, state?.stoppedThroughOrder);
      };

      const promptDoc = await latestAt(ctx, threadId, activePromptId);
      if (!promptDoc || (await halted())) return outcome;

      if (promptDoc.status === "failed" && !promptDoc.text) {
        await ctx.runMutation(agentComp.messages.deleteByIds, { messageIds: [promptDoc._id] });
      }

      if (!(await ensureSandbox(ctx, userId, ref, stepIndex === 0, halted))) return outcome;

      // Coalesce all rapid user messages queued before generation starts into a single prompt.
      const preRunState = await readState();
      const pendingDocs =
        !resume && stepIndex === 0
          ? await listPendingUserMessages(ctx, threadId, activeOrder, preRunState?.stoppedThroughOrder)
          : [promptDoc];
      if (pendingDocs.length === 0 || (await halted())) return outcome;
      const latestPending = pendingDocs.at(-1)!;
      if (latestPending.order > activeOrder) {
        await ctx.runMutation(internal.agent.internal.advanceActiveOrder, {
          userId,
          activeOrder: latestPending.order,
        });
        activeOrder = latestPending.order;
        activePromptId = latestPending._id;
      }

      const gatewayBaseUrl = await resolveGatewayBaseUrl();
      const usageTracker = createTrackedUsage();
      const permanentGatewayError: { current: { status: number; message: string } | null } = { current: null };
      const skills = createSkillsAdapter(DEFAULT_SKILLS);
      let checkControlFn: (() => Promise<boolean>) | null = null;
      const baseTools = buildSandboxAndWebTools({
        ctx,
        userId,
        gatewayBaseUrl,
        usageTracker,
        afterTool: async () => {
          await checkControlFn?.();
        },
      });
      const subagentTool = buildSubagentTool({
        ctx,
        userId,
        threadId,
        gatewayBaseUrl,
        usageTracker,
        skills,
      });
      const instructions = [BASE_INSTRUCTIONS, skills.instructions].filter(Boolean).join("\n\n");

      const engine = await createFxEngine({
        provider: buildConvexGatewayProvider(gatewayBaseUrl),
        model: MODELS.main,
        sessionId: threadId,
        credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }),
        fetch: createGatewayFetch(threadId, userId, usageTracker, (status, message) => {
          if (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) {
            permanentGatewayError.current = { status, message };
          }
        }),
        persistence: createConvexPersistence(ctx, userId, threadId),
        instructions,
        tools: [...baseTools, subagentTool, ...skills.tools],
      });

      const shouldYieldImmediately = yieldBudgetMs !== undefined && yieldBudgetMs <= 0;
      const yieldAt = Date.now() + (yieldBudgetMs ?? DEFAULT_YIELD_BUDGET_MS);
      const turnController = new AbortController();
      let handedOff = false;
      const streamer = new DeltaStreamer(
        agentComp,
        ctx,
        {
          throttleMs: 150,
          compress: compressUIMessageChunks,
          abortSignal: turnController.signal,
          onAsyncAbort: async (reason) => {
            turnController.abort(reason);
          },
        },
        {
          threadId,
          userId,
          order: activeOrder,
          stepOrder: stepIndex + 1,
          agentName: "Disposabl",
          model: MODELS.main.id,
          provider: "convexGateway",
          format: "UIMessageChunk",
        },
      );
      let textPartIndex = 0;
      let currentTextId: string | null = null;
      let assistantText = "";
      const toolRecords = new Map<
        string,
        { id: string; name: string; input: unknown; output?: unknown; isError?: boolean }
      >();

      try {
        await streamer.getStreamId();
        let fxTurn = resume ? engine.resume({ yieldAt, signal: turnController.signal }) : null;
        if (!fxTurn) {
          const blocks: FxPromptBlock[] = [];
          for (const doc of pendingDocs) {
            const docBlocks = await buildPromptBlocks(ctx, userId, doc.message);
            blocks.push(...docBlocks);
          }
          if (blocks.length === 0) return outcome;
          fxTurn = engine.prompt(blocks, {
            turnId: `order_${activeOrder}`,
            yieldAt,
            signal: turnController.signal,
          });
        }

        const closeTextSegment = async () => {
          if (currentTextId) {
            await streamer.addParts([{ type: "text-end", id: currentTextId }]);
            currentTextId = null;
          }
        };

        const steeredNotDelivered: Array<{ _id: string; order: number }> = [];
        const checkControl = async () => {
          if (turnController.signal.aborted || (await halted())) {
            fxTurn.cancel();
            turnController.abort(stopped);
            return true;
          }
          const steeredList = await readPendingSteered();
          for (const steered of steeredList) {
            const steeredText = extractTextFromMessage(steered.message);
            if (!steeredText) continue;
            await ctx.runMutation(internal.agent.internal.advanceActiveOrder, {
              userId,
              activeOrder: steered.order,
            });
            activeOrder = steered.order;
            activePromptId = steered._id;
            try {
              await fxTurn.steer(steeredText, steered._id);
            } catch {
              steeredNotDelivered.push({ _id: steered._id, order: steered.order });
            }
          }
          return false;
        };
        checkControlFn = checkControl;

        for await (const event of fxTurn) {
          if (event.type === "text_delta") {
            if (!currentTextId) {
              currentTextId = `text-${++textPartIndex}`;
              await streamer.addParts([{ type: "text-start", id: currentTextId }]);
            }
            assistantText += event.delta;
            await streamer.addParts([{ type: "text-delta", id: currentTextId, delta: event.delta }]);
            if (turnController.signal.aborted || (await halted())) {
              fxTurn.cancel();
              turnController.abort(stopped);
              break;
            }
          } else if (event.type === "tool_start") {
            await closeTextSegment();
            const input = event.input ?? (event.inputTruncated ? { preview: event.inputPreview } : {});
            toolRecords.set(event.id, { id: event.id, name: event.name, input });
            await streamer.addParts([
              {
                type: "tool-input-available",
                toolCallId: event.id,
                toolName: event.name,
                input,
              },
            ]);
          } else if (event.type === "tool_end") {
            const existing = toolRecords.get(event.id);
            let parsedOutput: unknown = event.content ?? "";
            if (typeof event.content === "string") {
              try {
                parsedOutput = JSON.parse(event.content);
              } catch {
                parsedOutput = event.content;
              }
            }
            if (existing) {
              existing.output = parsedOutput;
              existing.isError = event.isError;
            }
            await streamer.addParts([
              {
                type: "tool-output-available",
                toolCallId: event.id,
                output: parsedOutput,
              },
            ]);
            if (await checkControl()) break;
            if (shouldYieldImmediately || Date.now() >= yieldAt) {
              handedOff = true;
              fxTurn.cancel({ reason: "handoff" });
              break;
            }
          }
        }

        await closeTextSegment();
        const result = await fxTurn.result.catch((err) => {
          if (handedOff || turnController.signal.aborted) {
            return { stopReason: handedOff ? ("yielded" as const) : ("cancelled" as const), usage: {} };
          }
          throw err;
        });
        addFxUsage(usageTracker, result.usage);

        if (usageTracker.hasTokens || usageTracker.hasCost) {
          await ctx.runMutation(internal.agent.internal.recordUsage, {
            userId,
            ...(usageTracker.hasTokens
              ? {
                  inputTokens: usageTracker.inputTokens,
                  cachedInputTokens: usageTracker.cachedInputTokens,
                  outputTokens: usageTracker.outputTokens,
                }
              : {}),
            ...(usageTracker.hasCost ? { costUsd: usageTracker.costUsd } : {}),
          });
        }

        if (handedOff || result.stopReason === "yielded") {
          await streamer.finish().catch(() => {});
          outcome = {
            kind: "continue",
            promptMessageId: activePromptId,
            order: activeOrder,
            resume: true,
            nextStepIndex: stepIndex + 1,
          };
          return outcome;
        }

        if (turnController.signal.aborted || (await halted())) {
          await streamer.fail(stopped).catch(() => {});
          if (assistantText) {
            await saveMessage(ctx, agentComp, {
              threadId,
              userId,
              order: activeOrder,
              message: { role: "assistant", content: assistantText },
              metadata: { status: "failed", error: stopped },
            });
          }
          return outcome;
        }

        if (permanentGatewayError.current) {
          await streamer.fail(permanentGatewayError.current.message || "Gateway error").catch(() => {});
          outcome = { kind: "failed" };
          return outcome;
        }

        const assistantContent: Array<
          | { type: "text"; text: string }
          | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
        > = [];
        for (const rec of toolRecords.values()) {
          assistantContent.push({
            type: "tool-call",
            toolCallId: rec.id,
            toolName: rec.name,
            input: rec.input,
          });
        }
        if (assistantText) {
          assistantContent.push({ type: "text", text: assistantText });
        }

        await streamer.finish().catch(() => {});

        if (assistantContent.length > 0) {
          await saveMessage(ctx, agentComp, {
            threadId,
            userId,
            order: activeOrder,
            message: {
              role: "assistant",
              content:
                assistantContent.length === 1 && assistantContent[0].type === "text"
                  ? assistantContent[0].text
                  : assistantContent,
            },
            metadata: {
              status: "success",
              model: MODELS.main.id,
              provider: "convexGateway",
            },
          });
        }

        const toolResults = [...toolRecords.values()].filter((rec) => rec.output !== undefined);
        if (toolResults.length > 0) {
          await saveMessage(ctx, agentComp, {
            threadId,
            userId,
            order: activeOrder,
            message: {
              role: "tool",
              content: toolResults.map((rec) => ({
                type: "tool-result" as const,
                toolCallId: rec.id,
                toolName: rec.name,
                output:
                  typeof rec.output === "string"
                    ? { type: "text" as const, value: rec.output }
                    : { type: "json" as const, value: rec.output as never },
              })),
            },
            metadata: { status: "success" },
          });
        }

        if (steeredNotDelivered.length > 0) {
          const next = steeredNotDelivered.at(-1)!;
          outcome = {
            kind: "continue",
            promptMessageId: next._id,
            order: next.order,
            resume: false,
            nextStepIndex: stepIndex + 1,
          };
          return outcome;
        }

        const steeredAfter = await readPendingSteered();
        if (steeredAfter.length > 0) {
          const next = steeredAfter.at(-1)!;
          await ctx.runMutation(internal.agent.internal.advanceActiveOrder, {
            userId,
            activeOrder: next.order,
          });
          outcome = {
            kind: "continue",
            promptMessageId: next._id,
            order: next.order,
            resume: false,
            nextStepIndex: stepIndex + 1,
          };
          return outcome;
        }

        return outcome;
      } catch (err) {
        await streamer.fail(err instanceof Error ? err.message : String(err)).catch(() => {});
        if ((turnController.signal.aborted || (await halted())) && assistantText) {
          await saveMessage(ctx, agentComp, {
            threadId,
            userId,
            order: activeOrder,
            message: { role: "assistant", content: assistantText },
            metadata: { status: "failed", error: stopped },
          });
          return outcome;
        }
        throw err;
      } finally {
        await engine.close().catch(() => {});
      }
    } catch (error) {
      if (await halted()) return outcome;
      if (isPermanent(error)) {
        outcome = { kind: "failed" };
        return outcome;
      }
      throw error;
    } finally {
      if (outcome.kind === "done" || outcome.kind === "failed") {
        if (ready.has((await ctx.runQuery(boatComp.sandboxes.get, ref))?.state ?? "")) {
          await boat.stop(ctx, ref).catch((e) => console.warn("Sandbox stop failed", userId, e));
        }
        await ctx
          .runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId })
          .catch((e) => console.warn("Sandbox API key revoke failed", userId, e));
      }
    }
  },
});
