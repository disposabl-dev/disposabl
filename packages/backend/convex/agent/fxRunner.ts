"use node";

import { compressUIMessageChunks, DeltaStreamer, saveMessage } from "@convex-dev/agent";
import { boatError } from "@boatdev/convex";
import { getServiceToken, getServiceUrl } from "convex/server";
import { ConvexError, v } from "convex/values";
import { createFxEngine, type FxFetch, type FxHostTool, type FxModelOptions, type FxPromptBlock, type FxTool, type FxUsage } from "libfx";
import { createSkillsAdapter } from "libfx/skills";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { ensure } from "../lib/core";
import { BASE_INSTRUCTIONS, buildConvexGatewayProvider, DEFAULT_SKILLS, MODELS, type SubagentRole } from "./config";
import { checkBudget, stopped } from "./internal";
import { createConvexPersistence } from "./persistence";
import { boat, buildSandboxTools, detectImageMediaType, ensureSandbox, READY_STATES, SANDBOX_SNAPSHOT, SANDBOX_TYPE, trim, userRef } from "./sandbox";

const { agent: agentComp, boat: boatComp, files } = components;
const GATEWAY_HOST = "https://ai-gateway.convex.dev", DEFAULT_YIELD_MS = 7 * 60_000, HALT_POLL_MS = 1_500;

export type TurnOutcome = { kind: "done" } | { kind: "failed" } | { kind: "continue"; promptMessageId: string; order: number; resume: boolean; nextStepIndex: number };
export const turnOutcome = v.union(v.object({ kind: v.literal("done") }), v.object({ kind: v.literal("failed") }), v.object({ kind: v.literal("continue"), promptMessageId: v.string(), order: v.number(), resume: v.boolean(), nextStepIndex: v.number() }));

type Usage = { inputTokens: number; cachedInputTokens: number; outputTokens: number; costUsd: number; hasTokens: boolean; hasCost: boolean };
const addUsage = (t: Usage, u?: FxUsage & { cost?: number }) => {
  if (!u) return;
  for (const [k, tk] of [["inputTokens", "inputTokens"], ["cacheReadTokens", "cachedInputTokens"], ["outputTokens", "outputTokens"]] as const) if (typeof u[k] === "number") { t[tk] += u[k]; t.hasTokens = true; }
  if (typeof u.cost === "number" && Number.isFinite(u.cost)) { t.costUsd += u.cost; t.hasCost = true; }
};

const createGatewayFetch = (sessionId: string, userId: string, onErr?: (s: number, m: string) => void): FxFetch => async (input, init) => {
  let nextInit = init;
  if (input.endsWith("/chat/completions") && init?.body) {
    const raw = typeof init.body === "string" ? init.body : init.body instanceof Uint8Array || init.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : null;
    if (raw) try { const b = JSON.parse(raw) as Record<string, unknown>; Object.assign(b, { session_id: sessionId, prompt_cache_key: sessionId, user: userId, cache_control: b.cache_control ?? { type: "ephemeral" }, ...(Array.isArray(b.tools) && b.tools.length > 0 && b.tool_choice === undefined && { tool_choice: "auto" }) }); nextInit = { ...init, body: JSON.stringify(b) }; } catch { /* ignore */ }
  }
  const res = await fetch(input, nextInit);
  if (!res.ok && onErr) onErr(res.status, (await res.clone().text().catch(() => "")).slice(0, 400));
  return res;
};

const makeEngine = (p: { gatewayBaseUrl: string; model: FxModelOptions; sessionId: string; userId: string; instructions: string; tools: FxTool[]; persistence?: ReturnType<typeof createConvexPersistence>; extraIds?: readonly string[]; onErr?: (s: number, m: string) => void; observe?: Parameters<typeof createFxEngine>[0]["observe"] }) => {
  const base = { provider: buildConvexGatewayProvider(p.gatewayBaseUrl, p.extraIds), model: p.model, sessionId: p.sessionId, instructions: p.instructions, tools: p.tools, credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }), fetch: createGatewayFetch(p.sessionId, p.userId, p.onErr), ...(p.observe && { observe: p.observe }) };
  return p.persistence ? createFxEngine({ ...base, persistence: p.persistence }) : createFxEngine(base);
};

const buildSubagentTool = (p: { ctx: ActionCtx; userId: Id<"users">; threadId: string; gatewayBaseUrl: string; usage: Usage; skills: ReturnType<typeof createSkillsAdapter> }): FxHostTool<{ role?: SubagentRole; task: string; model?: string }> => ({
  name: "subagent", description: "Delegate a focused subtask to a specialized child agent (`coder`, `qa`, `research`, `design`).", idempotent: false, writes: false,
  inputSchema: { type: "object", properties: { role: { type: "string", enum: ["coder", "research", "qa", "design"] }, task: { type: "string" }, model: { type: "string" } }, required: ["task"] },
  async execute({ role = "coder", task, model }, toolCtx) {
    toolCtx.signal.throwIfAborted();
    const base = MODELS.subagents[role] ?? MODELS.subagents.coder, chosen = model?.trim() ? { id: model.trim(), effort: base.effort } : base;
    const child = await makeEngine({ gatewayBaseUrl: p.gatewayBaseUrl, model: chosen, userId: p.userId, extraIds: [chosen.id], observe: toolCtx.observation?.childObserve(), sessionId: `${p.threadId}-sub-${role}-${toolCtx.executionId}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 255), instructions: [`You are a focused Disposabl ${role} subagent. Complete the task and return a concise verified summary.`, p.skills.instructions].filter(Boolean).join("\n\n"), tools: [...buildSandboxTools({ ctx: p.ctx, userId: p.userId, gatewayBaseUrl: p.gatewayBaseUrl, onUsage: (u) => addUsage(p.usage, u), readOnly: role === "research" || role === "design" }), ...p.skills.tools] });
    const toolCalls: Array<{ name: string; isError: boolean }> = [];
    let output = "";
    try {
      const turn = child.prompt(task, { signal: toolCtx.signal });
      for await (const ev of turn) { if (ev.type === "text_delta") output += ev.delta; else if (ev.type === "tool_end") toolCalls.push({ name: ev.name, isError: ev.isError }); }
      const res = await turn.result;
      addUsage(p.usage, res.usage);
      return { role, model: chosen.id, stopReason: res.stopReason, output: trim(output.trim()), toolCalls };
    } finally { await child.close().catch(() => {}); }
  },
});

const buildSubagentSwarmTool = (p: { userId: Id<"users">; threadId: string; gatewayBaseUrl: string; usage: Usage; log: (c: string, e: string, ms?: number, d?: Record<string, unknown>) => Promise<unknown> }): FxHostTool<{ brief: string; tasks: Array<{ role: string; focus: string }> }> => ({
  name: "subagent_swarm", idempotent: false, writes: false,
  description: "Run up to 100 specialized design/engineering/critique subagents concurrently (each making a real Ember max-effort LLM call at 50-way concurrency) and return all structured verdicts.",
  inputSchema: { type: "object", properties: { brief: { type: "string" }, tasks: { type: "array", items: { type: "object", properties: { role: { type: "string" }, focus: { type: "string" } }, required: ["role", "focus"] } } }, required: ["brief", "tasks"] },
  async execute({ brief, tasks }, { signal }) {
    signal.throwIfAborted();
    const list = tasks.slice(0, 100), pool = Math.max(1, Math.min(50, list.length)), t0 = Date.now(), token = await getServiceToken("ai-gateway");
    const verdicts: Array<{ idx: number; role: string; ok: boolean; spec: string }> = new Array(list.length), latencies: number[] = [];
    let cursor = 0, succeeded = 0, failed = 0, swarmIn = 0, swarmOut = 0;
    const runOne = async (idx: number) => {
      const { role, focus } = list[idx], ts = Date.now();
      for (let attempt = 0; attempt < 3; attempt++) {
        signal.throwIfAborted();
        try {
          const res = await fetch(`${p.gatewayBaseUrl}/chat/completions`, {
            method: "POST", redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: MODELS.main.id, reasoning_effort: "max", max_completion_tokens: 4096, user: p.userId, session_id: `${p.threadId}-swarm-${idx}`, messages: [{ role: "system", content: "You are a principal product craft specialist on a 100-agent studio team crafting a flagship cross-platform app (Web, iOS, Android, macOS). Output ONLY 3 ultra-specific, non-generic implementation bullets (<=320 chars total): concrete hex colors, exact spacing/typography, real domain data, or specific native interactions. Zero fluff." }, { role: "user", content: `Product Brief: ${brief}\nYour Role (#${idx + 1}/${list.length}): ${role}\nFocus: ${focus}` }] }),
          });
          if (!res.ok) { if ((res.status === 429 || res.status >= 500) && attempt < 2) { await new Promise((r) => setTimeout(r, 400 * (attempt + 1) + Math.random() * 400)); continue; } throw new Error(`HTTP ${res.status}`); }
          const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number } };
          if (json.usage) { swarmIn += json.usage.prompt_tokens ?? 0; swarmOut += json.usage.completion_tokens ?? 0; addUsage(p.usage, { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens, cacheReadTokens: json.usage.prompt_tokens_details?.cached_tokens, cost: json.usage.cost }); }
          latencies.push(Date.now() - ts); succeeded++;
          verdicts[idx] = { idx: idx + 1, role, ok: true, spec: (json.choices?.[0]?.message?.content ?? "").trim().replace(/\s+/g, " ").slice(0, 340) || "(no output)" };
          return;
        } catch (err) {
          if (attempt < 2 && !signal.aborted) { await new Promise((r) => setTimeout(r, 400 * (attempt + 1))); continue; }
          failed++; verdicts[idx] = { idx: idx + 1, role, ok: false, spec: err instanceof Error ? err.message.slice(0, 80) : "error" };
        }
      }
    };
    await Promise.all(Array.from({ length: pool }, async () => { while (cursor < list.length) await runOne(cursor++); }));
    latencies.sort((a, b) => a - b);
    const durationMs = Date.now() - t0, avgMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0, p95Ms = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    void p.log("subagent", "swarm_complete", durationMs, { requested: list.length, succeeded, failed, concurrency: pool, avgLatencyMs: avgMs, p95LatencyMs: p95Ms, inputTokens: swarmIn, outputTokens: swarmOut });
    return { requested: list.length, succeeded, failed, durationMs, summary: verdicts.map((v) => `#${v.idx} [${v.role}]: ${v.spec}`).join("\n") };
  },
});

const latestAt = async (ctx: ActionCtx, threadId: string, upToAndIncludingMessageId: string) => (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, { threadId, upToAndIncludingMessageId, order: "desc", paginationOpts: { cursor: null, numItems: 1 } })).page[0];
const pendingUserMessages = async (ctx: ActionCtx, threadId: string, fromOrder: number, stoppedThrough?: number) => (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, { threadId, order: "desc", statuses: ["success"], paginationOpts: { cursor: null, numItems: 25 } })).page.filter((m) => m.message?.role === "user" && m.order >= fromOrder && (stoppedThrough === undefined || m.order > stoppedThrough)).sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
const isPermanent = (e: unknown) => { const s = boatError(e)?.status ?? (e && typeof e === "object" && "status" in e ? Number((e as { status?: unknown }).status) : NaN); return e instanceof ConvexError || (s >= 400 && s < 500 && ![408, 409, 429].includes(s)); };
const extractText = (msg?: { content?: unknown }) => !msg ? "" : typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: string }).text ?? "") : "")).filter(Boolean).join("\n") : "";

async function buildPromptBlocks(ctx: ActionCtx, userId: string, msg?: { content?: unknown }): Promise<FxPromptBlock[]> {
  if (!msg || typeof msg.content === "string") return typeof msg?.content === "string" && msg.content ? [{ type: "text", text: msg.content }] : [];
  if (!Array.isArray(msg.content)) return [];
  const blocks: FxPromptBlock[] = [];
  let total = 0;
  for (const part of msg.content) {
    if (!part || typeof part !== "object") continue;
    const rec = part as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text) { blocks.push({ type: "text", text: rec.text }); continue; }
    const fileId = rec.type === "file" ? (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference?.disposabl : undefined;
    if (!fileId) continue;
    const { url, size, contentType } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId }), mediaType = (typeof rec.mediaType === "string" ? rec.mediaType : contentType) || "application/octet-stream", filename = typeof rec.filename === "string" ? rec.filename : fileId;
    if (size !== undefined) total = checkBudget(size, total);
    else {
      const probe = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
      await probe.body?.cancel();
      if (probe.status !== 416 && !probe.ok) throw probe.status >= 500 || probe.status === 429 ? new Error(`HTTP ${probe.status}`) : new ConvexError("Attachment download failed.");
      const bytes = Number(/\/(\d+)$/.exec(probe.headers.get("content-range") ?? "")?.[1] ?? probe.headers.get("content-length") ?? NaN);
      ensure(Number.isFinite(bytes), "Attachment size could not be determined.");
      total = checkBudget(bytes, total);
    }
    if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
      const dl = await fetch(url, { redirect: "error" });
      ensure(dl.ok, "Attachment download failed.");
      const bytes = new Uint8Array(await dl.arrayBuffer()), detected = detectImageMediaType(bytes);
      blocks.push(detected ? { type: "image", data: bytes, mimeType: detected } : { type: "text", text: `[Attached image (${mediaType}): ${filename} — ${url}]` });
    } else blocks.push({ type: "text", text: `[Attached file (${mediaType}): ${filename} — ${url}]` });
  }
  return blocks;
}

export const runTurn = internalAction({
  args: { userId: v.id("users"), promptMessageId: v.string(), order: v.number(), resume: v.boolean(), stepIndex: v.number(), yieldBudgetMs: v.optional(v.number()) },
  returns: turnOutcome,
  handler: async (ctx, { userId, promptMessageId, order, resume, stepIndex, yieldBudgetMs }): Promise<TurnOutcome> => {
    const tTurn = Date.now(), ref = userRef(userId), readState = () => ctx.runQuery(internal.agent.internal.getThreadState, { userId });
    let outcome: TurnOutcome = { kind: "done" }, activeOrder = order, activePromptId = promptMessageId, threadId = "", halted = async () => false;
    const log = (category: string, event: string, durationMs?: number, data?: Record<string, unknown>) => ctx.runMutation(internal.telemetry.logEvent, { ts: Date.now(), category, event, userId, threadId: threadId || undefined, durationMs, data }).catch(() => {});
    const saveFailed = (text: string) => text ? saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, message: { role: "assistant", content: text }, metadata: { status: "failed", error: stopped } }) : Promise.resolve();

    try {
      const initial = await readState();
      if (!initial) return outcome;
      threadId = initial.threadId;
      void log("agent", "turn_start", undefined, { order, resume, stepIndex, snapshot: SANDBOX_SNAPSHOT, sandboxType: SANDBOX_TYPE });
      halted = async () => { const [st, latest] = await Promise.all([readState(), latestAt(ctx, threadId, activePromptId)]); return (st?.stoppedThroughOrder !== undefined && st.stoppedThroughOrder >= activeOrder) || (latest?.order === activeOrder && latest.status === "failed" && latest.error === stopped); };
      const promptDoc = await latestAt(ctx, threadId, activePromptId);
      if (!promptDoc || (await halted())) return outcome;
      if (promptDoc.status === "failed" && !promptDoc.text) await ctx.runMutation(agentComp.messages.deleteByIds, { messageIds: [promptDoc._id] });

      const [sandboxOk, rawGatewayUrl, pendingDocs] = await Promise.all([
        ensureSandbox(ctx, userId, threadId, ref, stepIndex === 0, halted, (ev, ms, d) => log("sandbox", ev, ms, d)),
        getServiceUrl("ai-gateway").catch(() => ""),
        !resume && stepIndex === 0 ? pendingUserMessages(ctx, threadId, activeOrder, initial.stoppedThroughOrder) : Promise.resolve([promptDoc]),
      ]);
      if (!sandboxOk || !pendingDocs.length || (await halted())) return outcome;
      const latestPending = pendingDocs.at(-1)!;
      if (latestPending.order > activeOrder) { await ctx.runMutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: latestPending.order }); activeOrder = latestPending.order; activePromptId = latestPending._id; }

      const gatewayBaseUrl = `${(rawGatewayUrl || GATEWAY_HOST).replace(/\/+$/, "")}/v1`, usage: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0, hasTokens: false, hasCost: false };
      let permanentErr: { status: number; message: string } | null = null;
      const skills = createSkillsAdapter(DEFAULT_SKILLS), tEng = Date.now();
      const engine = await makeEngine({
        gatewayBaseUrl, model: MODELS.main, sessionId: threadId, userId, persistence: createConvexPersistence(ctx, userId, threadId),
        instructions: [BASE_INSTRUCTIONS, skills.instructions].filter(Boolean).join("\n\n"),
        tools: [...buildSandboxTools({ ctx, userId, gatewayBaseUrl, onUsage: (u) => addUsage(usage, u) }), buildSubagentTool({ ctx, userId, threadId, gatewayBaseUrl, usage, skills }), buildSubagentSwarmTool({ userId, threadId, gatewayBaseUrl, usage, log }), ...skills.tools],
        onErr: (status, message) => { if (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) permanentErr = { status, message }; },
      });
      void log("agent", "engine_init", Date.now() - tEng, { model: MODELS.main.id, effort: MODELS.main.effort });

      const yieldAt = Date.now() + (yieldBudgetMs ?? DEFAULT_YIELD_MS), yieldNow = yieldBudgetMs !== undefined && yieldBudgetMs <= 0, ctrl = new AbortController();
      const streamer = new DeltaStreamer(agentComp, ctx, { throttleMs: 150, compress: compressUIMessageChunks, abortSignal: ctrl.signal, onAsyncAbort: async (r) => ctrl.abort(r) }, { threadId, userId, order: activeOrder, stepOrder: stepIndex + 1, agentName: "Disposabl", model: MODELS.main.id, provider: "convexGateway", format: "UIMessageChunk" });
      let textIdx = 0, textId: string | null = null, assistantText = "", handedOff = false, firstEv = false, lastHaltCheck = Date.now();
      const tLoop = Date.now(), tools = new Map<string, { id: string; name: string; input: unknown; startedAt: number; output?: unknown; isError?: boolean }>();

      try {
        await streamer.getStreamId();
        let fxTurn = resume ? engine.resume({ yieldAt, signal: ctrl.signal }) : null;
        if (!fxTurn) { const blocks = (await Promise.all(pendingDocs.map((d) => buildPromptBlocks(ctx, userId, d.message)))).flat(); if (!blocks.length) return outcome; fxTurn = engine.prompt(blocks, { turnId: `order_${activeOrder}`, yieldAt, signal: ctrl.signal }); }
        const closeText = async () => { if (textId) { await streamer.addParts([{ type: "text-end", id: textId }]); textId = null; } };
        const steeredMissed: Array<{ _id: string; order: number }> = [];
        const checkControl = async () => {
          const st = await readState();
          if (ctrl.signal.aborted || (st?.stoppedThroughOrder !== undefined && st.stoppedThroughOrder >= activeOrder)) { fxTurn.cancel(); ctrl.abort(stopped); return true; }
          for (const s of await pendingUserMessages(ctx, threadId, activeOrder + 1, st?.stoppedThroughOrder)) {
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
        const result = await fxTurn.result.catch((err) => { if (handedOff || ctrl.signal.aborted) return { stopReason: handedOff ? ("yielded" as const) : ("cancelled" as const), usage: {} }; throw err; });
        addUsage(usage, result.usage);
        if (usage.hasTokens || usage.hasCost) await ctx.runMutation(internal.agent.internal.recordUsage, { userId, ...(usage.hasTokens && { inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens }), ...(usage.hasCost && { costUsd: usage.costUsd }) });
        void log("agent", "turn_result", Date.now() - tTurn, { stepIndex, stopReason: result.stopReason, handedOff, toolCalls: tools.size, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens, costUsd: usage.costUsd });

        if (handedOff || result.stopReason === "yielded") { await streamer.finish().catch(() => {}); return (outcome = { kind: "continue", promptMessageId: activePromptId, order: activeOrder, resume: true, nextStepIndex: stepIndex + 1 }); }
        if (ctrl.signal.aborted || (await halted())) { await streamer.fail(stopped).catch(() => {}); await saveFailed(assistantText); return outcome; }
        if (permanentErr) { await streamer.fail((permanentErr as { message: string }).message || "Gateway error").catch(() => {}); return (outcome = { kind: "failed" }); }

        await streamer.finish().catch(() => {});
        const parts = [...tools.values()].map((r) => ({ type: "tool-call" as const, toolCallId: r.id, toolName: r.name, input: r.input }));
        const content = assistantText ? (parts.length ? [...parts, { type: "text" as const, text: assistantText }] : assistantText) : parts;
        if (content.length > 0) await saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, message: { role: "assistant", content }, metadata: { status: "success", model: MODELS.main.id, provider: "convexGateway" } });
        const results = [...tools.values()].filter((r) => r.output !== undefined);
        if (results.length) await saveMessage(ctx, agentComp, { threadId, userId, order: activeOrder, metadata: { status: "success" }, message: { role: "tool", content: results.map((r) => ({ type: "tool-result" as const, toolCallId: r.id, toolName: r.name, output: typeof r.output === "string" ? { type: "text" as const, value: r.output } : { type: "json" as const, value: r.output as never } })) } });
        const nextSteered = steeredMissed.at(-1) ?? (await pendingUserMessages(ctx, threadId, activeOrder + 1, (await readState())?.stoppedThroughOrder)).at(-1);
        if (nextSteered) { await ctx.runMutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: nextSteered.order }); return (outcome = { kind: "continue", promptMessageId: nextSteered._id, order: nextSteered.order, resume: false, nextStepIndex: stepIndex + 1 }); }
        return outcome;
      } catch (err) {
        await streamer.fail(err instanceof Error ? err.message : String(err)).catch(() => {});
        if ((ctrl.signal.aborted || (await halted())) && assistantText) { await saveFailed(assistantText); return outcome; }
        throw err;
      } finally { await engine.close().catch(() => {}); }
    } catch (error) {
      if (await halted()) return outcome;
      if (isPermanent(error)) return (outcome = { kind: "failed" });
      throw error;
    } finally {
      if (outcome.kind === "done" || outcome.kind === "failed") {
        if (READY_STATES.has((await ctx.runQuery(boatComp.sandboxes.get, ref))?.state ?? "")) { const ts = Date.now(); await boat.stop(ctx, ref).catch((e) => console.warn("Sandbox stop failed", userId, e)); void log("sandbox", "sandbox_stop", Date.now() - ts); }
        await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId }).catch(() => {});
      }
    }
  },
});
