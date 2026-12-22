"use node";

import { compressUIMessageChunks, DeltaStreamer, saveMessage } from "@convex-dev/agent";
import { boatError } from "@boatdev/convex";
import { isSubscription, plans, topups } from "@disposabl/kit/payments";
import { getServiceToken, getServiceUrl } from "convex/server";
import { ConvexError, v } from "convex/values";
import { createFxEngine, type FxFetch, type FxHostTool, type FxModelOptions, type FxPromptBlock, type FxTool, type FxUsage } from "libfx";
import type { McpAdapter } from "libfx/mcp";
import { createSkillsAdapter } from "libfx/skills";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { ensure } from "../lib/core";
import { BASE_INSTRUCTIONS, buildConvexGatewayProvider, DEFAULT_SKILLS, MODELS, ROLE_PROMPTS, STARTER_APP_ICON_SHA256, type SubagentRole } from "./config";
import { checkBudget, stopped } from "./internal";
import { createConvexPersistence } from "./persistence";
import { createRevylMcpAdapter } from "./revylMcp";
import { buildSandboxTools, detectImageMediaType, ensureSandbox, OutOfCreditsError, SANDBOX_SNAPSHOT, SANDBOX_TYPE, trim, userRef, type ImageCache } from "./sandbox";

const { agent: agentComp, files } = components;
const GATEWAY_HOST = "https://ai-gateway.convex.dev", DEFAULT_YIELD_MS = 270_000, HARD_TURN_BUDGET_MS = 520_000, HALT_POLL_MS = 1_500;

export type TurnOutcome = { kind: "done" } | { kind: "failed" } | { kind: "continue"; promptMessageId: string; order: number; resume: boolean; nextStepIndex: number; nudge?: boolean };
export const turnOutcome = v.union(v.object({ kind: v.literal("done") }), v.object({ kind: v.literal("failed") }), v.object({ kind: v.literal("continue"), promptMessageId: v.string(), order: v.number(), resume: v.boolean(), nextStepIndex: v.number(), nudge: v.optional(v.boolean()) }));

type Usage = { inputTokens: number; cachedInputTokens: number; outputTokens: number; costUsd: number; hasTokens: boolean; hasCost: boolean };
const addUsage = (t: Usage, u?: FxUsage & { cost?: number }) => {
  if (!u) return;
  for (const [k, tk] of [["inputTokens", "inputTokens"], ["cacheReadTokens", "cachedInputTokens"], ["outputTokens", "outputTokens"]] as const) if (typeof u[k] === "number") { t[tk] += u[k]; t.hasTokens = true; }
  if (typeof u.cost === "number" && Number.isFinite(u.cost)) { t.costUsd += u.cost; t.hasCost = true; }
};

async function postOutOfCreditsCard(
  ctx: ActionCtx,
  userId: Id<"users">,
  threadId: string,
  order: number,
  plan: string | null,
) {
  const sortedPlans = [...plans].sort((a, b) => a.dollars - b.dollars);
  const currentPlan = sortedPlans.find((p) => p.id === plan) ?? null;
  const eligiblePlans = currentPlan
    ? sortedPlans.filter((p) => p.dollars > currentPlan.dollars)
    : sortedPlans;
  const eligibleProducts = [...eligiblePlans, ...topups];
  const checkouts = await Promise.all(
    eligibleProducts.map(async (item) => {
      const res = await ctx.runAction(internal.payments.checkout, { userId, productId: item.id }).catch(() => null);
      return { item, url: res?.url ?? null };
    }),
  );
  const links = checkouts
    .map(({ item, url }) => {
      const sub = isSubscription(item);
      const price = `$${item.dollars}${sub ? "/mo" : " once"}`;
      const detail = `${item.name} — ${price} (${item.credits.toLocaleString()} credits)`;
      return url ? `- [${detail}](${url}) <!-- product:${item.id} -->` : `- **${item.name}** — ${price} (${item.credits.toLocaleString()} credits)`;
    })
    .join("\n");
  const heading = currentPlan
    ? eligiblePlans.length > 0
      ? "You're out of credits. Upgrade your plan or add a credit pack to keep building:"
      : "You're out of credits. Add a credit pack to keep building:"
    : "Add credits or choose a plan to start building:";
  const outOfCreditsMsg = ["[[disposabl:billing]]", heading, links].join("\n\n");
  await saveMessage(ctx, agentComp, {
    threadId,
    userId,
    order,
    message: { role: "assistant", content: outOfCreditsMsg },
    metadata: { status: "success" },
  });
}

const createGatewayFetch = (
  ctx: ActionCtx,
  sessionId: string,
  userId: Id<"users">,
  onErr?: (s: number, m: string) => void,
  onOutOfCredits?: (err: OutOfCreditsError) => void,
): FxFetch => async (input, init) => {
  let nextInit = init;
  if (input.endsWith("/chat/completions") && init?.body) {
    // Check live Autumn balance before every single LLM request across main turns and subagents.
    const creditCheck = await ctx.runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 }).catch(() => null);
    if (creditCheck?.enabled && !creditCheck.allowed) {
      const err = new OutOfCreditsError(creditCheck.effectiveBalance, creditCheck.plan);
      onOutOfCredits?.(err);
      throw err;
    }
    const raw = typeof init.body === "string" ? init.body : init.body instanceof Uint8Array || init.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : null;
    if (raw) try { const b = JSON.parse(raw) as Record<string, unknown>; Object.assign(b, { session_id: sessionId, prompt_cache_key: sessionId, user: userId, cache_control: b.cache_control ?? { type: "ephemeral" }, ...(Array.isArray(b.tools) && b.tools.length > 0 && b.tool_choice === undefined && { tool_choice: "auto" }) }); nextInit = { ...init, body: JSON.stringify(b) }; } catch { /* ignore */ }
  }
  const res = await fetch(input, nextInit);
  if (!res.ok && onErr) onErr(res.status, (await res.clone().text().catch(() => "")).slice(0, 400));
  return res;
};

const makeEngine = (p: { ctx: ActionCtx; gatewayBaseUrl: string; model: FxModelOptions; sessionId: string; userId: Id<"users">; instructions: string; tools: FxTool[]; persistence?: ReturnType<typeof createConvexPersistence>; extraIds?: readonly string[]; onErr?: (s: number, m: string) => void; onOutOfCredits?: (err: OutOfCreditsError) => void; observe?: Parameters<typeof createFxEngine>[0]["observe"] }) => {
  const base = { provider: buildConvexGatewayProvider(p.gatewayBaseUrl, p.extraIds), model: p.model, sessionId: p.sessionId, instructions: p.instructions, tools: p.tools, credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }), fetch: createGatewayFetch(p.ctx, p.sessionId, p.userId, p.onErr, p.onOutOfCredits), ...(p.observe && { observe: p.observe }) };
  return p.persistence ? createFxEngine({ ...base, persistence: p.persistence }) : createFxEngine(base);
};

const ALL_ROLES = ["architect", "design", "frontend", "ios", "android", "qa", "cto", "reviewer"] as const;
const REVYL_ROLES = new Set<SubagentRole>(["qa", "ios", "android", "cto", "reviewer"]);
type ChildCtx = { ctx: ActionCtx; userId: Id<"users">; threadId: string; gatewayBaseUrl: string; usage: Usage; skills: ReturnType<typeof createSkillsAdapter>; revyl: McpAdapter; log: (c: string, e: string, ms?: number, d?: Record<string, unknown>) => void; deadlineMs: number; peachReady?: Promise<void>; imageCache: ImageCache; onOutOfCredits?: (err: OutOfCreditsError) => void; pendingMeters: Array<Promise<unknown>> };

async function runChildAgent(p: ChildCtx, opts: { label: string; role: SubagentRole; task: string; model?: string; readOnly?: boolean; extraSystem?: string; executionId: string; signal: AbortSignal; observe?: Parameters<typeof createFxEngine>[0]["observe"] }) {
  const t0 = Date.now(), base = MODELS.subagents[opts.role] ?? MODELS.subagents.frontend, chosen = opts.model?.trim() ? { id: opts.model.trim(), effort: base.effort } : base;
  const readOnly = opts.readOnly ?? (opts.role === "cto" || opts.role === "reviewer");
  const childTimeoutMs = Math.min(240_000, Math.max(45_000, p.deadlineMs - Date.now()));
  const childSignal = AbortSignal.any([opts.signal, AbortSignal.timeout(childTimeoutMs)]);
  const revylTools = REVYL_ROLES.has(opts.role) ? p.revyl.tools : [];
  const childModels = new Map<number, string>();
  const childObserve: NonNullable<Parameters<typeof createFxEngine>[0]["observe"]> = {
    onEvent(ev) {
      void opts.observe?.onEvent(ev);
      if (ev.type === "model.start") {
        childModels.set(ev.data.modelCallId, ev.data.model);
      } else if (ev.type === "model.end" && ev.data.usage) {
        const u = ev.data.usage;
        const model = childModels.get(ev.data.modelCallId) ?? chosen.id;
        childModels.delete(ev.data.modelCallId);
        addUsage(p.usage, {
          ...(typeof u.inputTokens === "number" && { inputTokens: u.inputTokens }),
          ...(typeof u.outputTokens === "number" && { outputTokens: u.outputTokens }),
          ...(typeof u.cacheReadTokens === "number" && { cacheReadTokens: u.cacheReadTokens }),
        });
        p.pendingMeters.push(
          p.ctx.runAction(internal.metering.settleAiUsage, {
            userId: p.userId,
            model,
            actionName: `subagent.${opts.role}`,
            idempotencyKey: `${p.threadId}:${opts.label}:${opts.executionId}:m${ev.data.modelCallId}`,
            ...(typeof u.inputTokens === "number" && { promptTokens: u.inputTokens }),
            ...(typeof u.outputTokens === "number" && { completionTokens: u.outputTokens }),
            ...(typeof u.cacheReadTokens === "number" && { cachedTokens: u.cacheReadTokens }),
            ...(ev.data.error && { error: ev.data.error.slice(0, 200) }),
          }).catch((err) => {
            console.error(JSON.stringify({ category: "metering", event: "child_settle_failed", userId: p.userId, error: err instanceof Error ? err.message : String(err) }));
          }),
        );
      }
    },
  };
  const child = await makeEngine({
    ctx: p.ctx, gatewayBaseUrl: p.gatewayBaseUrl, model: chosen, userId: p.userId, extraIds: [chosen.id], observe: childObserve, onOutOfCredits: p.onOutOfCredits,
    sessionId: `${p.threadId}-${opts.label}-${opts.executionId}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 255),
    instructions: [ROLE_PROMPTS[opts.role], opts.extraSystem, "SPEED DISCIPLINE: Batch parallel `read_file` / `write_file` calls and finish your assignment in <=12 tool calls (~60–110s). Return a crisp, verified engineering/design report with exact file paths.", p.skills.instructions, revylTools.length ? p.revyl.instructions : ""].filter(Boolean).join("\n\n"),
    tools: [...buildSandboxTools({ ctx: p.ctx, userId: p.userId, gatewayBaseUrl: p.gatewayBaseUrl, onUsage: (u) => addUsage(p.usage, u), readOnly, peachReady: p.peachReady, imageCache: p.imageCache }), ...revylTools, ...p.skills.tools],
  });
  const toolCalls: Array<{ name: string; isError: boolean }> = [];
  let output = "";
  try {
    const turn = child.prompt(opts.task, { signal: childSignal });
    for await (const ev of turn) { if (ev.type === "text_delta") output += ev.delta; else if (ev.type === "tool_end") toolCalls.push({ name: ev.name, isError: ev.isError }); }
    const res = await turn.result;
    addUsage(p.usage, res.usage);
    return { label: opts.label, role: opts.role, model: chosen.id, ok: true, durationMs: Date.now() - t0, stopReason: res.stopReason, toolCalls: toolCalls.length, toolErrors: toolCalls.filter((t) => t.isError).length, output: trim(output.trim()) };
  } catch (err) {
    return { label: opts.label, role: opts.role, model: chosen.id, ok: false, durationMs: Date.now() - t0, stopReason: "error", toolCalls: toolCalls.length, toolErrors: toolCalls.filter((t) => t.isError).length, output: trim(`${output.trim()}\n[Error: ${err instanceof Error ? err.message : String(err)}]`.trim()) };
  } finally { await child.close().catch(() => {}); }
}

const buildSubagentTool = (p: ChildCtx): FxHostTool<{ role?: SubagentRole; task: string; model?: string; readOnly?: boolean }> => ({
  name: "subagent", description: "Delegate one focused task to a Principal specialist (`architect`, `design`, `frontend`, `ios`, `android`, `qa`, `cto`, `reviewer`) with real sandbox tools.", idempotent: false, writes: true,
  inputSchema: { type: "object", properties: { role: { type: "string", enum: [...ALL_ROLES] }, task: { type: "string" }, model: { type: "string" }, readOnly: { type: "boolean" } }, required: ["task"] },
  async execute({ role = "frontend", task, model, readOnly }, toolCtx) {
    toolCtx.signal.throwIfAborted();
    const res = await runChildAgent(p, { label: `sub-${role}`, role, task, model, readOnly, executionId: toolCtx.executionId, signal: toolCtx.signal, observe: toolCtx.observation?.childObserve() });
    void p.log("subagent", "subagent_complete", res.durationMs, { role, ok: res.ok, toolCalls: res.toolCalls, toolErrors: res.toolErrors });
    return res;
  },
});

const buildTeamRunTool = (p: ChildCtx): FxHostTool<{ brief: string; members: Array<{ role: SubagentRole; task: string; filesOwned?: string[]; readOnly?: boolean }> }> => ({
  name: "team_run", idempotent: false, writes: true,
  description: "Run 2–6 real tool-using Principal specialists concurrently in parallel (`architect`, `design`, `frontend`, `ios`, `android`, `qa`) with disjoint file ownership.",
  inputSchema: { type: "object", properties: { brief: { type: "string" }, members: { type: "array", items: { type: "object", properties: { role: { type: "string", enum: [...ALL_ROLES] }, task: { type: "string" }, filesOwned: { type: "array", items: { type: "string" } }, readOnly: { type: "boolean" } }, required: ["role", "task"] } } }, required: ["brief", "members"] },
  async execute({ brief, members }, toolCtx) {
    toolCtx.signal.throwIfAborted();
    const list = members.slice(0, 6), t0 = Date.now();
    const results = await Promise.all(list.map((m, i) => runChildAgent(p, {
      label: `team-${i + 1}-${m.role}`, role: m.role, readOnly: m.readOnly ?? false, executionId: `${toolCtx.executionId}-${i + 1}`, signal: toolCtx.signal, observe: toolCtx.observation?.childObserve(),
      extraSystem: m.filesOwned?.length ? `FILE OWNERSHIP BOUNDARY: Only create or modify these paths: ${m.filesOwned.join(", ")}. You may read any other file for context, but NEVER edit files owned by teammates.` : undefined,
      task: `Product Brief:\n${brief}\n\nYour Assignment (${m.role}):\n${m.task}`,
    })));
    const durationMs = Date.now() - t0;
    void p.log("subagent", "team_run_complete", durationMs, { count: list.length, succeeded: results.filter((r) => r.ok).length, members: results.map((r) => ({ role: r.role, ok: r.ok, durationMs: r.durationMs, toolCalls: r.toolCalls })) });
    return { durationMs, count: list.length, succeeded: results.filter((r) => r.ok).length, results };
  },
});

const buildCtoReviewTool = (p: ChildCtx): FxHostTool<{ appDir: string; summary: string; routes: string[]; screenshots: string[]; verifySummary: string }> => ({
  name: "cto_review", idempotent: true, writes: false,
  description: "Run the fresh-context Final Release Review Gate: CTO + 3 independent Principal reviewers (Design Visual Critic, Cross-Platform Native Critic, Systems & QA Critic) concurrently with read-only sandbox + PNG screenshot vision.",
  inputSchema: { type: "object", properties: { appDir: { type: "string" }, summary: { type: "string" }, routes: { type: "array", items: { type: "string" } }, screenshots: { type: "array", items: { type: "string" } }, verifySummary: { type: "string" } }, required: ["appDir", "summary", "routes", "screenshots", "verifySummary"] },
  async execute({ appDir, summary, routes, screenshots, verifySummary }, toolCtx) {
    toolCtx.signal.throwIfAborted();
    const t0 = Date.now(), ctxBlock = `App directory: ${appDir}\nRoutes: ${routes.join(", ")}\nOne Verify summary: ${verifySummary}\nCaptured PNG screenshots (MUST inspect with read_file): ${screenshots.join(", ")}\n\nAuthor Summary:\n${summary}`;
    const board: Array<{ label: string; role: SubagentRole; mandate: string }> = [
      { label: "cto", role: "cto", mandate: `Batch parallel \`list_files\` + \`read_file\` on key routes, core engine/backend files, \`disposabl.json\`, \`apps/app/public/app-icon.png\`, and >=2 screenshots (<=10 calls). P0 APP ICON CHECK: verify \`apps/app/public/app-icon.png\` is a bespoke square PNG >=512×512 (NOT the Disposabl starter \`d\`/window mark or SHA-256 \`${STARTER_APP_ICON_SHA256}\`), \`disposabl.json\` is not named \`Disposabl\`/\`dev.disposabl.starter\`, and \`disposabl apps get\` returns a non-empty \`.app.iconUrl\`; REVISE if missing or still starter branding. Verify this is a complete native-feeling product (NOT a 1–2 screen mock, website landing page, or blocky placeholder). For apps: verify \`<UI.Scroll>\`/\`<UI.VirtualList>\` on every scrollable route. For 3D games: verify \`PerspectiveCamera.fov\` is in radians (~0.75–1.15, NEVER degrees!), real \`one/game/physics\` Jolt physics, zero fake 2D canvas masking \`<Scene.View>\`, correct landscape/portrait orientation, and full-bleed gameplay viewport. Give VERDICT: APPROVE or REVISE, P0 blockers, and concrete fixes.` },
      { label: "design-critic", role: "reviewer", mandate: "You are a fresh-context Principal Head of Design. Call `read_file` in ONE parallel batch on `apps/app/public/app-icon.png` and EVERY screenshot listed above plus `theme.css`/UI components (<=10 calls). P0 REJECT (`REVISE`) for: (0) `apps/app/public/app-icon.png` missing, blurry/tiny, text-cluttered, or still showing the default Disposabl `d`/window starter logo; (1) text clutter / walls of labels / bullet-joined metadata dumps / wordy uppercase button trays instead of clean icons, numbers, and whitespace; (2) upside-down, blank, or blocky primitive-box 3D visuals; (3) webpage header/tab-bar/drawer chrome cluttering live gameplay; (4) any clipped text/numbers or mobile horizontal overflow. List exact visual reductions and file paths." },
      { label: "platform-critic", role: "reviewer", mandate: "You are a fresh-context Principal Cross-Platform (iOS/Android/macOS/Web) Engineer (<=10 calls). P0 CHECKS: (1) For non-game scrollable routes, verify `<UI.Scroll style={{ flex: 1 }}>` or `<UI.VirtualList style={{ flex: 1 }}>` inside `flex: 1; minHeight: 0` (bare `<main>` DOES NOT SCROLL on native iOS/Android!); (2) For games, verify `native.app.orientation` in `one.config.ts` matches the genre (landscape for racing/FPS/platformers/fighters, portrait for vertical runners/puzzles/cards), `PerspectiveCamera.fov` is in radians, `<Scene.View>` is full-bleed with zero fake 2D fallback, and touch controls have >=44pt ergonomic thumb zones; (3) audit safe areas, haptics, and zero clipping." },
      { label: "systems-critic", role: "reviewer", mandate: "You are a fresh-context Principal Software & QA Engineer (<=10 calls). Inspect persistence (`packages/backend/convex/` or `One.Storage`), core simulation/physics (`one/game/physics` Jolt bodies/raycasts/FixedUpdate vs toy `setInterval` loops for games), interactive handlers, edge cases, and `apps/app/tests/*.one.test.ts`. Catch dead buttons, fake/stubbed mechanics, and data bugs with exact file paths." },
    ];
    const reviews = await Promise.all(board.map((b, i) => runChildAgent(p, {
      label: `review-${b.label}`, role: b.role, readOnly: true, executionId: `${toolCtx.executionId}-rev-${i + 1}`, signal: toolCtx.signal, observe: toolCtx.observation?.childObserve(),
      task: `${ctxBlock}\n\nYour Review Mandate (${b.label}):\n${b.mandate}`,
    })));
    const durationMs = Date.now() - t0;
    void p.log("subagent", "cto_review_complete", durationMs, { reviewers: reviews.map((r) => ({ label: r.label, ok: r.ok, durationMs: r.durationMs, toolCalls: r.toolCalls })) });
    return { durationMs, reviewers: reviews };
  },
});

const latestAt = async (ctx: ActionCtx, threadId: string, upToAndIncludingMessageId: string) => (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, { threadId, upToAndIncludingMessageId, order: "desc", paginationOpts: { cursor: null, numItems: 1 } })).page[0];
const pendingUserMessages = async (ctx: ActionCtx, threadId: string, fromOrder: number, stoppedThrough?: number, numItems = 25) => (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, { threadId, order: "desc", statuses: ["success"], paginationOpts: { cursor: null, numItems } })).page.filter((m) => m.message?.role === "user" && m.order >= fromOrder && (stoppedThrough === undefined || m.order > stoppedThrough)).sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
const isPermanent = (e: unknown) => { const s = boatError(e)?.status ?? (e && typeof e === "object" && "status" in e ? Number((e as { status?: unknown }).status) : NaN); return e instanceof ConvexError || (s >= 400 && s < 500 && ![408, 409, 429].includes(s)); };
const extractText = (msg?: { content?: unknown }) => !msg ? "" : typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: string }).text ?? "") : "")).filter(Boolean).join("\n") : "";

async function buildPromptBlocks(ctx: ActionCtx, userId: string, msg?: { content?: unknown }): Promise<FxPromptBlock[]> {
  if (!msg || typeof msg.content === "string") return typeof msg?.content === "string" && msg.content ? [{ type: "text", text: msg.content }] : [];
  if (!Array.isArray(msg.content)) return [];
  const parts = msg.content.filter((part): part is Record<string, unknown> => Boolean(part && typeof part === "object"));
  const resolved = await Promise.all(
    parts.map(async (rec) => {
      if (rec.type === "text" && typeof rec.text === "string" && rec.text) return { kind: "text" as const, text: rec.text };
      const fileId = rec.type === "file" ? (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference?.disposabl : undefined;
      if (!fileId) return null;
      const { url, size, contentType } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      const mediaType = (typeof rec.mediaType === "string" ? rec.mediaType : contentType) || "application/octet-stream";
      const filename = typeof rec.filename === "string" ? rec.filename : fileId;
      let bytesLen = size;
      if (bytesLen === undefined) {
        const probe = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
        await probe.body?.cancel();
        if (probe.status !== 416 && !probe.ok) throw probe.status >= 500 || probe.status === 429 ? new Error(`HTTP ${probe.status}`) : new ConvexError("Attachment download failed.");
        bytesLen = Number(/\/(\d+)$/.exec(probe.headers.get("content-range") ?? "")?.[1] ?? probe.headers.get("content-length") ?? NaN);
        ensure(Number.isFinite(bytesLen), "Attachment size could not be determined.");
      }
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const dl = await fetch(url, { redirect: "error" });
        ensure(dl.ok, "Attachment download failed.");
        const bytes = new Uint8Array(await dl.arrayBuffer()), detected = detectImageMediaType(bytes);
        return { kind: "file" as const, bytesLen, block: detected ? ({ type: "image", data: bytes, mimeType: detected } satisfies FxPromptBlock) : ({ type: "text", text: `[Attached image (${mediaType}): ${filename} — ${url}]` } satisfies FxPromptBlock) };
      }
      return { kind: "file" as const, bytesLen, block: { type: "text", text: `[Attached file (${mediaType}): ${filename} — ${url}]` } satisfies FxPromptBlock };
    }),
  );
  const blocks: FxPromptBlock[] = [];
  let total = 0;
  for (const item of resolved) {
    if (!item) continue;
    if (item.kind === "text") blocks.push({ type: "text", text: item.text });
    else {
      total = checkBudget(item.bytesLen, total);
      blocks.push(item.block);
    }
  }
  return blocks;
}

export const runTurn = internalAction({
  args: { userId: v.id("users"), promptMessageId: v.string(), order: v.number(), resume: v.boolean(), stepIndex: v.number(), nudge: v.optional(v.boolean()), yieldBudgetMs: v.optional(v.number()) },
  returns: turnOutcome,
  handler: async (ctx, { userId, promptMessageId, order, resume, stepIndex, nudge, yieldBudgetMs }): Promise<TurnOutcome> => {
    const tTurn = Date.now(), ref = userRef(userId), readState = () => ctx.runQuery(internal.agent.internal.getThreadState, { userId });
    let activeOrder = order, activePromptId = promptMessageId, threadId = "", halted = async () => false;
    const bufferedEvents: Array<{ ts: number; category: string; event: string; userId?: string; threadId?: string; durationMs?: number; data?: Record<string, unknown> }> = [];
    const log = (category: string, event: string, durationMs?: number, data?: Record<string, unknown>) => {
      bufferedEvents.push({ ts: Date.now(), category, event, userId, ...(threadId && { threadId }), ...(durationMs !== undefined && { durationMs }), ...(data !== undefined && { data }) });
    };
    const flushEvents = async () => {
      if (!bufferedEvents.length) return;
      const batch = bufferedEvents.splice(0, bufferedEvents.length);
      await ctx.runMutation(internal.telemetry.logEventsBatch, { events: batch }).catch(() => {});
    };
    const saveFailed = (text: string) => text ? saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, message: { role: "assistant", content: text }, metadata: { status: "failed", error: stopped } }) : Promise.resolve();

    try {
      const initial = await readState();
      if (!initial) return { kind: "done" };
      threadId = initial.threadId;
      log("agent", "turn_start", undefined, { order, resume, stepIndex, snapshot: SANDBOX_SNAPSHOT, sandboxType: SANDBOX_TYPE });
      halted = async () => {
        const st = await readState();
        return st !== null && st.state.stoppedThroughOrder >= activeOrder;
      };
      const promptDoc = await latestAt(ctx, threadId, activePromptId);
      if (!promptDoc || (promptDoc.order === activeOrder && promptDoc.status === "failed" && promptDoc.error === stopped) || (await halted())) return { kind: "done" };
      if (promptDoc.status === "failed" && !promptDoc.text) await ctx.runMutation(agentComp.messages.deleteByIds, { messageIds: [promptDoc._id] });

      const creditCheck = await ctx.runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 }).catch(() => null);
      if (creditCheck?.enabled && !creditCheck.allowed) {
        await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
        await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
        await postOutOfCreditsCard(ctx, userId, threadId, activeOrder, creditCheck.plan);
        log("agent", "credit_gate_blocked", Date.now() - tTurn, { stepIndex, balance: creditCheck.effectiveBalance, unbilledMinutes: creditCheck.unbilledMinutes, plan: creditCheck.plan });
        return { kind: "done" };
      }

      if (stepIndex === 0) {
        const savedConnections = await ctx.runQuery(internal.connections.internal.get, { userId }).catch(() => null);
        if (!savedConnections?.github || !savedConnections?.convex) {
          const connectionsMsg = [
            "[[disposabl:connections]]",
            "One quick step before we build — connect **GitHub** and **Convex** so your code and data stay 100% in your control.",
          ].join("\n\n");
          await saveMessage(ctx, agentComp, {
            threadId,
            userId,
            order: activeOrder,
            message: { role: "assistant", content: connectionsMsg },
            metadata: { status: "success" },
          });
          log("agent", "connections_gate_blocked", Date.now() - tTurn, {
            hasGithub: Boolean(savedConnections?.github),
            hasConvex: Boolean(savedConnections?.convex),
          });
          return { kind: "done" };
        }
      }

      const [sandboxRes, rawGatewayUrl, pendingDocs, revyl] = await Promise.all([
        ensureSandbox(ctx, userId, threadId, ref, stepIndex === 0, halted, (ev, ms, d) => log("sandbox", ev, ms, d)),
        getServiceUrl("ai-gateway").catch(() => ""),
        !resume && stepIndex === 0 ? pendingUserMessages(ctx, threadId, activeOrder, initial.state.stoppedThroughOrder) : Promise.resolve([promptDoc]),
        createRevylMcpAdapter(ctx, userId),
      ]);
      if (revyl.tools.length) log("agent", "revyl_mcp_ready", undefined, { toolCount: revyl.tools.length });
      if (!sandboxRes.ready || !pendingDocs.length || (await halted())) { await revyl.close().catch(() => {}); return { kind: "done" }; }
      const latestPending = pendingDocs.at(-1)!;
      if (latestPending.order > activeOrder) { await ctx.runMutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: latestPending.order }); activeOrder = latestPending.order; activePromptId = latestPending._id; }

      const gatewayBaseUrl = `${(rawGatewayUrl || GATEWAY_HOST).replace(/\/+$/, "")}/v1`, usage: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0, hasTokens: false, hasCost: false };
      let outOfCreditsErr: OutOfCreditsError | null = null;
      const pendingMeters: Array<Promise<unknown>> = [];
      const modelByCall = new Map<number, string>();
      const observeUsage: NonNullable<Parameters<typeof createFxEngine>[0]["observe"]> = {
        onEvent(ev) {
          if (ev.type === "model.start") {
            modelByCall.set(ev.data.modelCallId, ev.data.model);
          } else if (ev.type === "model.end" && ev.data.usage) {
            const u = ev.data.usage;
            const model = modelByCall.get(ev.data.modelCallId) ?? MODELS.main.id;
            modelByCall.delete(ev.data.modelCallId);
            addUsage(usage, {
              ...(typeof u.inputTokens === "number" && { inputTokens: u.inputTokens }),
              ...(typeof u.outputTokens === "number" && { outputTokens: u.outputTokens }),
              ...(typeof u.cacheReadTokens === "number" && { cacheReadTokens: u.cacheReadTokens }),
            });
            pendingMeters.push(
              ctx.runAction(internal.metering.settleAiUsage, {
                userId,
                model,
                actionName: "agent.main",
                idempotencyKey: `${threadId}:${activeOrder}:s${stepIndex}:m${ev.data.modelCallId}`,
                ...(typeof u.inputTokens === "number" && { promptTokens: u.inputTokens }),
                ...(typeof u.outputTokens === "number" && { completionTokens: u.outputTokens }),
                ...(typeof u.cacheReadTokens === "number" && { cachedTokens: u.cacheReadTokens }),
                ...(ev.data.error && { error: ev.data.error.slice(0, 200) }),
              }).catch((err) => {
                console.error(JSON.stringify({ category: "metering", event: "main_settle_failed", userId, error: err instanceof Error ? err.message : String(err) }));
              }),
            );
          }
        },
      };
      let permanentErr: { status: number; message: string } | null = null, fallbackResume = false;
      const imageCache: ImageCache = new Map();
      const onOutOfCredits = (err: OutOfCreditsError) => { outOfCreditsErr ??= err; };
      const skills = createSkillsAdapter(DEFAULT_SKILLS), tEng = Date.now(), childCtx: ChildCtx = { ctx, userId, threadId, gatewayBaseUrl, usage, skills, revyl, log, deadlineMs: tTurn + HARD_TURN_BUDGET_MS, peachReady: sandboxRes.peachReady, imageCache, onOutOfCredits, pendingMeters };
      const engOpts = {
        ctx, gatewayBaseUrl, model: MODELS.main, sessionId: threadId, userId, observe: observeUsage, onOutOfCredits,
        instructions: [BASE_INSTRUCTIONS, skills.instructions, revyl.instructions].filter(Boolean).join("\n\n"),
        tools: [...buildSandboxTools({ ctx, userId, gatewayBaseUrl, onUsage: (u) => addUsage(usage, u), peachReady: sandboxRes.peachReady, imageCache }), ...revyl.tools, buildSubagentTool(childCtx), buildTeamRunTool(childCtx), buildCtoReviewTool(childCtx), ...skills.tools],
        onErr: (status: number, message: string) => { log("agent", "gateway_error", undefined, { stepIndex, status, message: message.slice(0, 300) }); if (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) permanentErr = { status, message }; },
      };
      const engine = await Promise.race([
        makeEngine({ ...engOpts, persistence: createConvexPersistence(ctx, userId, threadId) }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("engine_init_timeout")), 25_000)),
      ]).catch(async (err) => {
        fallbackResume = true;
        void log("agent", "engine_init_fallback", Date.now() - tEng, { stepIndex, message: err instanceof Error ? err.message.slice(0, 200) : String(err) });
        return makeEngine(engOpts);
      });
      void log("agent", "engine_init", Date.now() - tEng, { model: MODELS.main.id, effort: MODELS.main.effort, fallbackResume });

      const yieldAt = Date.now() + (yieldBudgetMs ?? DEFAULT_YIELD_MS), yieldNow = yieldBudgetMs !== undefined && yieldBudgetMs <= 0, ctrl = new AbortController();
      const streamer = new DeltaStreamer(agentComp, ctx, { throttleMs: 150, compress: compressUIMessageChunks, abortSignal: ctrl.signal, onAsyncAbort: async (r) => ctrl.abort(r) }, { threadId, userId, order: activeOrder, stepOrder: stepIndex + 1, agentName: "Disposabl", model: MODELS.main.id, provider: "convexGateway", format: "UIMessageChunk" });
      let textIdx = 0, textId: string | null = null, assistantText = "", handedOff = false, firstEv = false, lastHaltCheck = Date.now();
      const tLoop = Date.now(), tools = new Map<string, { id: string; name: string; input: unknown; startedAt: number; output?: unknown; isError?: boolean }>();
      const persistStep = async () => {
        const parts = [...tools.values()].map((r) => ({ type: "tool-call" as const, toolCallId: r.id, toolName: r.name, input: r.input }));
        const content = assistantText ? (parts.length ? [...parts, { type: "text" as const, text: assistantText }] : assistantText) : parts;
        if (content.length > 0) await saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, message: { role: "assistant", content }, metadata: { status: "success", model: MODELS.main.id, provider: "convexGateway" } });
        const results = [...tools.values()].filter((r) => r.output !== undefined);
        if (results.length) await saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, metadata: { status: "success" }, message: { role: "tool", content: results.map((r) => ({ type: "tool-result" as const, toolCallId: r.id, toolName: r.name, output: typeof r.output === "string" ? { type: "text" as const, value: r.output } : { type: "json" as const, value: r.output as never } })) } });
      };

      try {
        await streamer.getStreamId();
        let fxTurn = resume && !fallbackResume ? engine.resume({ yieldAt, signal: ctrl.signal }) : null;
        if (!fxTurn) {
          const blocks: FxPromptBlock[] = nudge || fallbackResume
            ? [{ type: "text", text: "Continue from where you left off in ~/workspace/app (or /tmp/app if present): finish any remaining verification/CTO review, commit and push to the provisioned GitHub repository, monitor CI until all platforms succeed, and report the live URLs." }]
            : (await Promise.all(pendingDocs.map((d) => buildPromptBlocks(ctx, userId, d.message)))).flat();
          if (!blocks.length) { void log("agent", "early_exit", Date.now() - tTurn, { reason: "empty_blocks", stepIndex }); return { kind: "done" }; }
          fxTurn = engine.prompt(blocks, { turnId: `order_${activeOrder}_s${stepIndex}`, yieldAt, signal: ctrl.signal });
        }
        const closeText = async () => { if (textId) { await streamer.addParts([{ type: "text-end", id: textId }]); textId = null; } };
        const steeredMissed: Array<{ _id: string; order: number }> = [];
        const checkControl = async () => {
          const st = await readState();
          if (ctrl.signal.aborted || (st !== null && st.state.stoppedThroughOrder >= activeOrder)) { fxTurn.cancel(); ctrl.abort(stopped); return true; }
          if (st?.lastUserOrder !== undefined && st.lastUserOrder <= activeOrder) return false;
          for (const s of await pendingUserMessages(ctx, threadId, activeOrder + 1, st?.state.stoppedThroughOrder, 5)) {
            const txt = extractText(s.message);
            if (!txt) continue;
            await ctx.runMutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: s.order });
            activeOrder = s.order; activePromptId = s._id;
            await fxTurn.steer(txt, s._id).catch(() => { steeredMissed.push({ _id: s._id, order: s.order }); });
          }
          return false;
        };

        for await (const ev of fxTurn) {
          if (!firstEv && (ev.type === "text_delta" || ev.type === "tool_start")) { firstEv = true; void log("agent", "first_model_event", Date.now() - tLoop, { eventType: ev.type }); }
          if (ev.type === "text_delta") {
            if (!textId) { textId = `text-${++textIdx}`; await streamer.addParts([{ type: "text-start", id: textId }]); }
            assistantText += ev.delta;
            await streamer.addParts([{ type: "text-delta", id: textId, delta: ev.delta }]);
            if (ctrl.signal.aborted || (Date.now() - lastHaltCheck >= HALT_POLL_MS && ((lastHaltCheck = Date.now()), await halted()))) { fxTurn.cancel(); ctrl.abort(stopped); break; }
          } else if (ev.type === "tool_start") {
            await closeText();
            const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
            tools.set(ev.id, { id: ev.id, name: ev.name, input, startedAt: Date.now() });
            await streamer.addParts([{ type: "tool-input-available", toolCallId: ev.id, toolName: ev.name, input }]);
          } else if (ev.type === "tool_end") {
            let out: unknown = ev.content ?? "";
            if (typeof ev.content === "string") try { out = JSON.parse(ev.content); } catch { /* ignore */ }
            const rec = tools.get(ev.id);
            if (rec) {
              rec.output = out; rec.isError = ev.isError;
              const inp = rec.input as Record<string, unknown> | undefined, rawPrev = inp?.command ?? inp?.path ?? inp?.query ?? inp?.task ?? inp?.brief ?? inp?.name, exitCode = out && typeof out === "object" ? (out as { exitCode?: number }).exitCode : undefined;
              void log("tool", "tool_call", Date.now() - rec.startedAt, { name: ev.name, isError: ev.isError, ...(exitCode !== undefined && { exitCode }), preview: typeof rawPrev === "string" ? rawPrev.slice(0, 160) : "" });
            }
            await streamer.addParts([{ type: "tool-output-available", toolCallId: ev.id, output: out }]);
            if (await checkControl()) break;
            if (yieldNow || Date.now() >= yieldAt) { handedOff = true; fxTurn.cancel({ reason: "handoff" }); break; }
          }
        }

        await closeText();
        const result = await fxTurn.result.catch((err) => { if (handedOff || ctrl.signal.aborted || err instanceof OutOfCreditsError) return { stopReason: handedOff ? ("yielded" as const) : ("cancelled" as const), usage: {} }; throw err; });
        void log("agent", "turn_result", Date.now() - tTurn, { stepIndex, stopReason: result.stopReason, handedOff, outOfCredits: Boolean(outOfCreditsErr), toolCalls: tools.size, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens, costUsd: usage.costUsd });

        if (outOfCreditsErr) {
          await streamer.finish().catch(() => {});
          await persistStep().catch(() => {});
          await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
          await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
          await postOutOfCreditsCard(ctx, userId, threadId, activeOrder, (outOfCreditsErr as OutOfCreditsError).plan);
          log("agent", "credit_gate_blocked_mid_turn", Date.now() - tTurn, { stepIndex, balance: (outOfCreditsErr as OutOfCreditsError).balance, plan: (outOfCreditsErr as OutOfCreditsError).plan });
          return { kind: "done" };
        }
        if (handedOff || result.stopReason === "yielded") { await streamer.finish().catch(() => {}); await persistStep(); return { kind: "continue", promptMessageId: activePromptId, order: activeOrder, resume: true, nextStepIndex: stepIndex + 1 }; }
        if (ctrl.signal.aborted || (await halted())) { await streamer.fail(stopped).catch(() => {}); await saveFailed(assistantText); return { kind: "done" }; }
        if (permanentErr) { await streamer.fail((permanentErr as { message: string }).message || "Gateway error").catch(() => {}); return { kind: "failed" }; }

        await streamer.finish().catch(() => {});
        if (resume && result.stopReason === "end_turn" && tools.size === 0 && !assistantText && stepIndex < 8) {
          return { kind: "continue", promptMessageId: activePromptId, order: activeOrder, resume: false, nextStepIndex: stepIndex + 1, nudge: true };
        }
        await persistStep();
        const nextSteered = steeredMissed.at(-1) ?? (await pendingUserMessages(ctx, threadId, activeOrder + 1, (await readState())?.state.stoppedThroughOrder)).at(-1);
        if (nextSteered) { await ctx.runMutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: nextSteered.order }); return { kind: "continue", promptMessageId: nextSteered._id, order: nextSteered.order, resume: false, nextStepIndex: stepIndex + 1 }; }
        return { kind: "done" };
      } catch (err) {
        if (err instanceof OutOfCreditsError || outOfCreditsErr) {
          const ooc = (err instanceof OutOfCreditsError ? err : outOfCreditsErr)!;
          await streamer.finish().catch(() => {});
          await persistStep().catch(() => {});
          await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
          await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
          await postOutOfCreditsCard(ctx, userId, threadId, activeOrder, ooc.plan);
          log("agent", "credit_gate_blocked_mid_turn", Date.now() - tTurn, { stepIndex, balance: ooc.balance, plan: ooc.plan });
          return { kind: "done" };
        }
        const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        void log("agent", "turn_error", Date.now() - tTurn, { stepIndex, resume, phase: "inner", message: msg.slice(0, 400) });
        await streamer.fail(msg).catch(() => {});
        if ((ctrl.signal.aborted || (await halted())) && assistantText) { await saveFailed(assistantText); return { kind: "done" }; }
        if (/journal append failed|crashed fx three times|Fenced/i.test(msg) && stepIndex < 8) {
          await persistStep().catch(() => {});
          return { kind: "continue", promptMessageId: activePromptId, order: activeOrder, resume: false, nextStepIndex: stepIndex + 1, nudge: true };
        }
        throw err;
      } finally {
        if (pendingMeters.length) {
          await Promise.allSettled(pendingMeters);
        }
        await engine.close().catch(() => {});
        await revyl.close().catch(() => {});
      }
    } catch (error) {
      const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      void log("agent", "turn_error", Date.now() - tTurn, { stepIndex, resume, phase: "outer", permanent: isPermanent(error), message: msg.slice(0, 400) });
      if (await halted()) return { kind: "done" };
      if (isPermanent(error)) return { kind: "failed" };
      throw error;
    } finally {
      await flushEvents();
    }
  },
});
