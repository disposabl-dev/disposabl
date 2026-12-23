"use node";

import { isSubscription, plans, topups } from "@disposabl/kit/payments";
import { getServiceToken, getServiceUrl } from "convex/server";
import { v } from "convex/values";
import {
  createFxEngine,
  type FxFetch,
  type FxHostTool,
  type FxPromptBlock,
  type FxTool,
  type FxUsage,
} from "libfx";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../_generated/server";
import { checkBudget } from "../agent/internal";
import { createRevylMcpAdapter } from "../agent/revylMcp";
import {
  buildSandboxTools,
  detectImageMediaType,
  ensureSandbox,
  getActiveSnapshot,
  getSandboxProvider,
  isPermanentSandboxError,
  OutOfCreditsError,
  SANDBOX_TYPE,
  trim,
  userRef,
  type ImageCache,
} from "../agent/sandbox";
import {
  isOrderHalted,
  STOPPED_REASON,
  summarizeToolCommand,
} from "../components/agentV2/state";
import { ensure } from "../lib/core";
import {
  buildAgentV2GatewayProvider,
  LEAD_BUILDER_INSTRUCTIONS,
  resolveAgentV2Models,
  VERIFIER_INSTRUCTIONS,
} from "./config";
import { createAgentV2Persistence } from "./persistence";

const { agentV2, files } = components;
const GATEWAY_HOST = "https://ai-gateway.convex.dev";
const DEFAULT_YIELD_MS = 270_000;
const HARD_TURN_BUDGET_MS = 520_000;
const HALT_POLL_MS = 1_500;
const DELTA_FLUSH_MS = 150;

export type StepOutcome =
  | { kind: "done" }
  | { kind: "failed"; error?: string }
  | {
      kind: "continue";
      promptMessageId: string;
      order: number;
      resume: boolean;
      nextStepIndex: number;
      nudge?: boolean;
    };

export const stepOutcomeValidator = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({ kind: v.literal("failed"), error: v.optional(v.string()) }),
  v.object({
    kind: v.literal("continue"),
    promptMessageId: v.string(),
    order: v.number(),
    resume: v.boolean(),
    nextStepIndex: v.number(),
    nudge: v.optional(v.boolean()),
  }),
);

type UsageTotals = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  hasTokens: boolean;
  hasCost: boolean;
};

const addUsage = (target: UsageTotals, u?: FxUsage & { cost?: number }) => {
  if (!u) return;
  if (typeof u.inputTokens === "number") {
    target.inputTokens += u.inputTokens;
    target.hasTokens = true;
  }
  if (typeof u.cacheReadTokens === "number") {
    target.cachedInputTokens += u.cacheReadTokens;
    target.hasTokens = true;
  }
  if (typeof u.outputTokens === "number") {
    target.outputTokens += u.outputTokens;
    target.hasTokens = true;
  }
  if (typeof u.cost === "number" && Number.isFinite(u.cost)) {
    target.costUsd += u.cost;
    target.hasCost = true;
  }
};

type VerifierReport = {
  verdict: "PASS" | "REVISE";
  confidence: number;
  protectedVeto: boolean;
  p0Blockers: string[];
  fixes: string[];
  summary: string;
};

export function parseVerifierOutput(raw: string): VerifierReport {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as Partial<VerifierReport>;
      const verdict = parsed.verdict === "PASS" ? "PASS" : "REVISE";
      const confidence =
        typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
          ? Math.max(0, Math.min(100, Math.round(parsed.confidence)))
          : verdict === "PASS"
            ? 90
            : 40;
      return {
        verdict,
        confidence,
        protectedVeto: Boolean(parsed.protectedVeto),
        p0Blockers: Array.isArray(parsed.p0Blockers) ? parsed.p0Blockers.map(String) : [],
        fixes: Array.isArray(parsed.fixes) ? parsed.fixes.map(String) : [],
        summary: typeof parsed.summary === "string" ? parsed.summary : "",
      };
    } catch {
      // Fall through to structured REVISE fallback.
    }
  }
  return {
    verdict: "REVISE",
    confidence: 0,
    protectedVeto: false,
    p0Blockers: ["Verifier did not return valid JSON report."],
    fixes: [],
    summary: raw.trim().slice(0, 300),
  };
}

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
      const res = await ctx
        .runAction(internal.payments.checkout, { userId, productId: item.id })
        .catch(() => null);
      return { item, url: res?.url ?? null };
    }),
  );
  const links = checkouts
    .map(({ item, url }) => {
      const sub = isSubscription(item);
      const price = `$${item.dollars}${sub ? "/mo" : " once"}`;
      const detail = `${item.name} — ${price} (${item.credits.toLocaleString()} credits)`;
      return url
        ? `- [${detail}](${url}) <!-- product:${item.id} -->`
        : `- **${item.name}** — ${price} (${item.credits.toLocaleString()} credits)`;
    })
    .join("\n");
  const heading = currentPlan
    ? eligiblePlans.length > 0
      ? "You're out of credits. Upgrade your plan or add a credit pack to keep building:"
      : "You're out of credits. Add a credit pack to keep building:"
    : "Add credits or choose a plan to start building:";
  await ctx.runMutation(agentV2.lib.postAssistantCard, {
    threadId,
    order,
    text: ["[[disposabl:billing]]", heading, links].join("\n\n"),
  });
}

function createGatewayFetch(
  ctx: ActionCtx,
  sessionId: string,
  userId: Id<"users">,
  onErr?: (status: number, message: string) => void,
  onOutOfCredits?: (err: OutOfCreditsError) => void,
): FxFetch {
  return async (input, init) => {
    let nextInit = init;
    if (input.endsWith("/chat/completions") && init?.body) {
      const creditCheck = await ctx
        .runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 })
        .catch(() => null);
      if (creditCheck?.enabled && !creditCheck.allowed) {
        const err = new OutOfCreditsError(creditCheck.effectiveBalance, creditCheck.plan);
        onOutOfCredits?.(err);
        throw err;
      }
      const raw =
        typeof init.body === "string"
          ? init.body
          : init.body instanceof Uint8Array || init.body instanceof ArrayBuffer
            ? new TextDecoder().decode(init.body)
            : null;
      if (raw) {
        try {
          const body = JSON.parse(raw) as Record<string, unknown>;
          Object.assign(body, {
            session_id: sessionId,
            prompt_cache_key: sessionId,
            user: userId,
            cache_control: body.cache_control ?? { type: "ephemeral" },
            ...(Array.isArray(body.tools) &&
              body.tools.length > 0 &&
              body.tool_choice === undefined && { tool_choice: "auto" }),
          });
          nextInit = { ...init, body: JSON.stringify(body) };
        } catch {
          // Ignore non-JSON bodies.
        }
      }
    }
    const res = await fetch(input, nextInit);
    if (!res.ok && onErr) {
      onErr(res.status, (await res.clone().text().catch(() => "")).slice(0, 400));
    }
    return res;
  };
}

async function buildBlocksFromMessage(
  ctx: ActionCtx,
  userId: string,
  msg: { text: string; attachments: Array<{ fileId: string; filename: string; mediaType: string; size?: number }> },
): Promise<FxPromptBlock[]> {
  const blocks: FxPromptBlock[] = [];
  if (msg.text.trim()) blocks.push({ type: "text", text: msg.text });
  let total = 0;
  for (const att of msg.attachments) {
    const info = await ctx.runQuery(files.lib.fileInfo, { userId, fileId: att.fileId }).catch(() => null);
    if (!info?.url) {
      blocks.push({ type: "text", text: `[Unavailable attachment: ${att.filename}]` });
      continue;
    }
    const size = info.size ?? att.size;
    if (size !== undefined) total = checkBudget(size, total);
    if (/^image\/(png|jpeg|webp|gif)$/i.test(att.mediaType)) {
      const dl = await fetch(info.url, { redirect: "error" });
      ensure(dl.ok, "Attachment download failed.");
      const bytes = new Uint8Array(await dl.arrayBuffer());
      const detected = detectImageMediaType(bytes, att.filename);
      blocks.push(
        detected
          ? { type: "image", data: bytes, mimeType: detected }
          : { type: "text", text: `[Attached image (${att.mediaType}): ${att.filename} — ${info.url}]` },
      );
    } else {
      blocks.push({
        type: "text",
        text: `[Attached file (${att.mediaType}): ${att.filename} — ${info.url}]`,
      });
    }
  }
  return blocks;
}

function buildVerifierTool(p: {
  ctx: ActionCtx;
  userId: Id<"users">;
  threadId: string;
  gatewayBaseUrl: string;
  models: ReturnType<typeof resolveAgentV2Models>;
  usage: UsageTotals;
  deadlineMs: number;
  peachReady?: Promise<void>;
  imageCache: ImageCache;
  onOutOfCredits: (err: OutOfCreditsError) => void;
  pendingMeters: Array<Promise<unknown>>;
  onReport: (report: VerifierReport) => void;
  log: (category: string, event: string, durationMs?: number, data?: Record<string, unknown>) => void;
}): FxHostTool<{
  appDir: string;
  routes: string[];
  screenshots: string[];
  verifySummary: string;
  prUrl?: string;
  summary: string;
}> {
  return {
    name: "verify_app",
    description:
      "Run the independent fresh-context read-only verifier across source files, disposabl.json, app-icon.png, screenshots, and verification output. Returns structured PASS/REVISE verdict, confidence score (0-100), protected-surface veto flag, and concrete P0 blockers.",
    idempotent: true,
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        appDir: { type: "string" },
        routes: { type: "array", items: { type: "string" } },
        screenshots: { type: "array", items: { type: "string" } },
        verifySummary: { type: "string" },
        prUrl: { type: "string" },
        summary: { type: "string" },
      },
      required: ["appDir", "routes", "screenshots", "verifySummary", "summary"],
    },
    async execute({ appDir, routes, screenshots, verifySummary, prUrl, summary }, toolCtx) {
      toolCtx.signal.throwIfAborted();
      const t0 = Date.now();
      const timeoutMs = Math.min(180_000, Math.max(45_000, p.deadlineMs - Date.now()));
      const verifierSignal = AbortSignal.any([toolCtx.signal, AbortSignal.timeout(timeoutMs)]);
      const callModels = new Map<number, string>();
      const engine = await createFxEngine({
        provider: buildAgentV2GatewayProvider(p.gatewayBaseUrl, p.models),
        model: p.models.verifier,
        sessionId: `${p.threadId}-verify-${toolCtx.executionId}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 255),
        instructions: VERIFIER_INSTRUCTIONS,
        tools: buildSandboxTools({
          ctx: p.ctx,
          userId: p.userId,
          gatewayBaseUrl: p.gatewayBaseUrl,
          onUsage: (u) => addUsage(p.usage, u),
          readOnly: true,
          peachReady: p.peachReady,
          imageCache: p.imageCache,
        }),
        credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }),
        fetch: createGatewayFetch(p.ctx, `${p.threadId}-verifier`, p.userId, undefined, p.onOutOfCredits),
        observe: {
          onEvent(ev) {
            if (ev.type === "model.start") callModels.set(ev.data.modelCallId, ev.data.model);
            else if (ev.type === "model.end" && ev.data.usage) {
              const u = ev.data.usage;
              const model = callModels.get(ev.data.modelCallId) ?? p.models.verifier.id;
              callModels.delete(ev.data.modelCallId);
              addUsage(p.usage, {
                ...(typeof u.inputTokens === "number" && { inputTokens: u.inputTokens }),
                ...(typeof u.outputTokens === "number" && { outputTokens: u.outputTokens }),
                ...(typeof u.cacheReadTokens === "number" && { cacheReadTokens: u.cacheReadTokens }),
              });
              p.pendingMeters.push(
                p.ctx
                  .runAction(internal.metering.settleAiUsage, {
                    userId: p.userId,
                    model,
                    actionName: "agentV2.verifier",
                    idempotencyKey: `${p.threadId}:verify:${toolCtx.executionId}:m${ev.data.modelCallId}`,
                    ...(typeof u.inputTokens === "number" && { promptTokens: u.inputTokens }),
                    ...(typeof u.outputTokens === "number" && { completionTokens: u.outputTokens }),
                    ...(typeof u.cacheReadTokens === "number" && { cachedTokens: u.cacheReadTokens }),
                  })
                  .catch(() => {}),
              );
            }
          },
        },
      });
      let output = "";
      try {
        const prompt = [
          `App directory: ${appDir}`,
          `Routes: ${routes.join(", ")}`,
          ...(prUrl ? [`PR URL: ${prUrl}`] : []),
          `Verification summary: ${verifySummary}`,
          `Captured PNG screenshots (inspect in one parallel read_file batch along with ${appDir}/apps/app/public/app-icon.png and ${appDir}/disposabl.json): ${screenshots.join(", ")}`,
          "",
          `Builder summary:\n${summary}`,
        ].join("\n");
        const turn = engine.prompt(prompt, { signal: verifierSignal });
        for await (const ev of turn) {
          if (ev.type === "text_delta") output += ev.delta;
        }
        const res = await turn.result;
        addUsage(p.usage, res.usage);
        const report = parseVerifierOutput(output);
        p.onReport(report);
        p.log("verifier", "verify_app_complete", Date.now() - t0, {
          verdict: report.verdict,
          confidence: report.confidence,
          protectedVeto: report.protectedVeto,
          blockers: report.p0Blockers.length,
        });
        return { ...report, durationMs: Date.now() - t0, ...(prUrl && { prUrl }) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        p.log("verifier", "verify_app_error", Date.now() - t0, { message: trim(msg) });
        return {
          verdict: "REVISE" as const,
          confidence: 0,
          protectedVeto: false,
          p0Blockers: [`Verifier error: ${msg.slice(0, 200)}`],
          fixes: [],
          summary: "Verifier failed to complete.",
          durationMs: Date.now() - t0,
        };
      } finally {
        await engine.close().catch(() => {});
      }
    },
  };
}

export const runStep = internalAction({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    promptMessageId: v.string(),
    order: v.number(),
    runSeq: v.number(),
    resume: v.boolean(),
    stepIndex: v.number(),
    nudge: v.optional(v.boolean()),
    yieldBudgetMs: v.optional(v.number()),
  },
  returns: stepOutcomeValidator,
  handler: async (
    ctx,
    { userId, threadId, promptMessageId, order, runSeq, resume, stepIndex, nudge, yieldBudgetMs },
  ): Promise<StepOutcome> => {
    const tTurn = Date.now();
    const ref = userRef(userId);
    let activeOrder = order;
    let activePromptId = promptMessageId;
    const models = resolveAgentV2Models({
      AGENT_V2_MODEL: env.AGENT_V2_MODEL,
      AGENT_V2_VERIFIER_MODEL: env.AGENT_V2_VERIFIER_MODEL,
    });

    const bufferedEvents: Array<{
      threadId: string;
      userId: string;
      ts: number;
      category: string;
      event: string;
      durationMs?: number;
      data?: Record<string, unknown>;
    }> = [];
    const log = (
      category: string,
      event: string,
      durationMs?: number,
      data?: Record<string, unknown>,
    ) => {
      bufferedEvents.push({
        threadId,
        userId,
        ts: Date.now(),
        category,
        event,
        ...(durationMs !== undefined && { durationMs }),
        ...(data !== undefined && { data }),
      });
    };
    const flushEvents = async () => {
      if (!bufferedEvents.length) return;
      const batch = bufferedEvents.splice(0, bufferedEvents.length);
      await ctx.runMutation(agentV2.events.logBatch, { events: batch }).catch(() => {});
    };

    const readState = () => ctx.runQuery(agentV2.lib.getThreadState, { threadId });
    const halted = async () => {
      const st = await readState();
      return (
        !st ||
        st.activeRunSeq !== runSeq ||
        st.status !== "running" ||
        isOrderHalted(activeOrder, st.stoppedThroughOrder)
      );
    };

    try {
      log("agent", "step_start", undefined, {
        order,
        runSeq,
        resume,
        stepIndex,
        model: models.lead.id,
        provider: getSandboxProvider(),
        snapshot: getActiveSnapshot(),
        sandboxType: SANDBOX_TYPE,
      });

      if (await halted()) return { kind: "done" };

      // Credit gate before spinning up sandbox or LLM.
      const creditCheck = await ctx
        .runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 })
        .catch(() => null);
      if (creditCheck?.enabled && !creditCheck.allowed) {
        await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
        await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
        await postOutOfCreditsCard(ctx, userId, threadId, activeOrder, creditCheck.plan);
        return { kind: "done" };
      }

      // Connections gate on step 0.
      if (stepIndex === 0) {
        const savedConnections = await ctx
          .runQuery(internal.connections.internal.get, { userId })
          .catch(() => null);
        if (!savedConnections?.github || !savedConnections?.convex) {
          await ctx.runMutation(agentV2.lib.postAssistantCard, {
            threadId,
            order: activeOrder,
            text: [
              "[[disposabl:connections]]",
              "One quick step before we build — connect **GitHub** and **Convex** so your code and data stay 100% in your control.",
            ].join("\n\n"),
          });
          return { kind: "done" };
        }
      }

      const [sandboxRes, rawGatewayUrl, promptDoc, revyl] = await Promise.all([
        ensureSandbox(ctx, userId, threadId, ref, stepIndex === 0, halted, (ev, ms, d) =>
          log("sandbox", ev, ms, d),
        ),
        getServiceUrl("ai-gateway").catch(() => ""),
        ctx.runQuery(agentV2.lib.getMessage, { messageId: activePromptId }),
        createRevylMcpAdapter(ctx, userId),
      ]);

      if (!sandboxRes.ready || !promptDoc || (await halted())) {
        await revyl.close().catch(() => {});
        return { kind: "done" };
      }

      const gatewayBaseUrl = `${(rawGatewayUrl || GATEWAY_HOST).replace(/\/+$/, "")}/v1`;
      const usage: UsageTotals = {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        hasTokens: false,
        hasCost: false,
      };
      let outOfCreditsErr: OutOfCreditsError | null = null;
      let permanentErr: { status: number; message: string } | null = null;
      let lastVerifierReport: VerifierReport | null = null;
      const pendingMeters: Array<Promise<unknown>> = [];
      const modelByCall = new Map<number, string>();
      const imageCache: ImageCache = new Map();
      const onOutOfCredits = (err: OutOfCreditsError) => {
        outOfCreditsErr ??= err;
      };

      const toolsList: FxTool[] = [
        ...buildSandboxTools({
          ctx,
          userId,
          gatewayBaseUrl,
          onUsage: (u) => addUsage(usage, u),
          peachReady: sandboxRes.peachReady,
          imageCache,
        }),
        ...revyl.tools,
        buildVerifierTool({
          ctx,
          userId,
          threadId,
          gatewayBaseUrl,
          models,
          usage,
          deadlineMs: tTurn + HARD_TURN_BUDGET_MS,
          peachReady: sandboxRes.peachReady,
          imageCache,
          onOutOfCredits,
          pendingMeters,
          onReport: (r) => {
            lastVerifierReport = r;
          },
          log,
        }),
      ];

      const engOpts = {
        provider: buildAgentV2GatewayProvider(gatewayBaseUrl, models),
        model: models.lead,
        sessionId: threadId,
        instructions: [LEAD_BUILDER_INSTRUCTIONS, revyl.instructions].filter(Boolean).join("\n\n"),
        tools: toolsList,
        credentials: async () => ({ apiKey: await getServiceToken("ai-gateway") }),
        fetch: createGatewayFetch(
          ctx,
          threadId,
          userId,
          (status, message) => {
            log("agent", "gateway_error", undefined, {
              stepIndex,
              status,
              message: message.slice(0, 300),
            });
            if (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) {
              permanentErr = { status, message };
            }
          },
          onOutOfCredits,
        ),
        observe: {
          onEvent(ev: { type: string; data: Record<string, unknown> }) {
            if (ev.type === "model.start") {
              modelByCall.set(
                Number(ev.data.modelCallId),
                typeof ev.data.model === "string" ? ev.data.model : models.lead.id,
              );
            } else if (ev.type === "model.end" && ev.data.usage) {
              const u = ev.data.usage as FxUsage & { cost?: number };
              const model = modelByCall.get(Number(ev.data.modelCallId)) ?? models.lead.id;
              modelByCall.delete(Number(ev.data.modelCallId));
              addUsage(usage, u);
              pendingMeters.push(
                ctx
                  .runAction(internal.metering.settleAiUsage, {
                    userId,
                    model,
                    actionName: "agentV2.lead",
                    idempotencyKey: `${threadId}:${activeOrder}:s${stepIndex}:m${String(ev.data.modelCallId)}`,
                    ...(typeof u.inputTokens === "number" && { promptTokens: u.inputTokens }),
                    ...(typeof u.outputTokens === "number" && { completionTokens: u.outputTokens }),
                    ...(typeof u.cacheReadTokens === "number" && { cachedTokens: u.cacheReadTokens }),
                  })
                  .catch(() => {}),
              );
            }
          },
        },
      };

      let fallbackResume = false;
      const engine = await Promise.race([
        createFxEngine({
          ...engOpts,
          persistence: createAgentV2Persistence(ctx, userId, threadId),
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("engine_init_timeout")), 25_000)),
      ]).catch(async () => {
        fallbackResume = true;
        return createFxEngine(engOpts);
      });

      const streamId = `r${runSeq}_o${activeOrder}_s${stepIndex}`;
      const opened = await ctx.runMutation(agentV2.lib.openStream, {
        threadId,
        streamId,
        order: activeOrder,
        stepIndex,
        model: models.lead.id,
      });
      if (opened.aborted) {
        await engine.close().catch(() => {});
        await revyl.close().catch(() => {});
        return { kind: "done" };
      }

      const yieldAt = Date.now() + (yieldBudgetMs ?? DEFAULT_YIELD_MS);
      const yieldNow = yieldBudgetMs !== undefined && yieldBudgetMs <= 0;
      const ctrl = new AbortController();

      let assistantText = "";
      let handedOff = false;
      let lastHaltCheck = Date.now();
      const pendingParts: unknown[] = [];
      let lastDeltaFlush = Date.now();

      const flushDeltas = async (force = false) => {
        if (!pendingParts.length) return;
        if (!force && Date.now() - lastDeltaFlush < DELTA_FLUSH_MS) return;
        const batch = pendingParts.splice(0, pendingParts.length);
        lastDeltaFlush = Date.now();
        const res = await ctx.runMutation(agentV2.lib.appendStreamDelta, {
          threadId,
          streamId,
          order: activeOrder,
          stepIndex,
          parts: batch,
        });
        if (res.aborted) ctrl.abort(STOPPED_REASON);
      };

      const toolRecords = new Map<
        string,
        {
          id: string;
          name: string;
          command: string;
          state: string;
          startedAt: number;
          exitCode?: number;
          durationMs?: number;
          isError?: boolean;
        }
      >();

      const buildUsagePayload = () =>
        usage.hasTokens || usage.hasCost
          ? {
              ...(usage.hasTokens && {
                inputTokens: usage.inputTokens,
                cachedInputTokens: usage.cachedInputTokens,
                outputTokens: usage.outputTokens,
              }),
              ...(usage.hasCost && { costUsd: usage.costUsd }),
            }
          : undefined;

      const buildVerificationPayload = () =>
        lastVerifierReport
          ? {
              verdict: lastVerifierReport.verdict,
              confidence: lastVerifierReport.confidence,
              summary: lastVerifierReport.summary,
            }
          : undefined;

      const serializeToolSteps = () =>
        [...toolRecords.values()].map((r) => ({
          id: r.id,
          name: r.name,
          command: r.command,
          state: r.state,
          ...(r.exitCode !== undefined && { exitCode: r.exitCode }),
          ...(r.durationMs !== undefined && { durationMs: r.durationMs }),
          ...(r.isError !== undefined && { isError: r.isError }),
        }));

      try {
        let fxTurn = resume && !fallbackResume ? engine.resume({ yieldAt, signal: ctrl.signal }) : null;
        if (!fxTurn) {
          const blocks: FxPromptBlock[] =
            nudge || fallbackResume
              ? [
                  {
                    type: "text",
                    text: "Continue from where you left off: complete any remaining implementation, verification (`one check`, `one verify --json`, `verify_app`), and PR/merge steps, then summarize the final result.",
                  },
                ]
              : await buildBlocksFromMessage(ctx, userId, promptDoc);
          if (!blocks.length) {
            await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "finished" });
            return { kind: "done" };
          }
          fxTurn = engine.prompt(blocks, {
            turnId: `r${runSeq}_o${activeOrder}_s${stepIndex}`,
            yieldAt,
            signal: ctrl.signal,
          });
        }

        for await (const ev of fxTurn) {
          if (ev.type === "text_delta") {
            assistantText += ev.delta;
            pendingParts.push({ type: "text-delta", delta: ev.delta });
            await flushDeltas(false);
            if (
              ctrl.signal.aborted ||
              (Date.now() - lastHaltCheck >= HALT_POLL_MS &&
                ((lastHaltCheck = Date.now()), await halted()))
            ) {
              fxTurn.cancel();
              ctrl.abort(STOPPED_REASON);
              break;
            }
          } else if (ev.type === "tool_start") {
            const input = ev.input ?? (ev.inputTruncated ? { preview: ev.inputPreview } : {});
            const command = summarizeToolCommand(input);
            toolRecords.set(ev.id, {
              id: ev.id,
              name: ev.name,
              command,
              state: "running",
              startedAt: Date.now(),
            });
            pendingParts.push({ type: "tool-start", id: ev.id, name: ev.name, command });
            await flushDeltas(true);
          } else if (ev.type === "tool_end") {
            let out: unknown = ev.content ?? "";
            if (typeof ev.content === "string") {
              try {
                out = JSON.parse(ev.content);
              } catch {
                // Keep plain string output.
              }
            }
            const rec = toolRecords.get(ev.id);
            const exitCode =
              out && typeof out === "object" && typeof (out as { exitCode?: unknown }).exitCode === "number"
                ? (out as { exitCode: number }).exitCode
                : undefined;
            if (rec) {
              rec.state = ev.isError ? "error" : "done";
              rec.isError = ev.isError;
              rec.durationMs = Date.now() - rec.startedAt;
              if (exitCode !== undefined) rec.exitCode = exitCode;
              log("tool", "tool_call", rec.durationMs, {
                name: ev.name,
                isError: ev.isError,
                ...(exitCode !== undefined && { exitCode }),
                preview: rec.command,
              });
            }
            pendingParts.push({
              type: "tool-end",
              id: ev.id,
              name: ev.name,
              state: ev.isError ? "error" : "done",
              ...(exitCode !== undefined && { exitCode }),
            });
            await flushDeltas(true);

            // Check stop or steered follow-up messages cleanly between tool calls.
            const claimed = await ctx.runMutation(agentV2.lib.claimSteeredMessages, {
              threadId,
              runSeq,
              afterOrder: activeOrder,
            });
            if (claimed.halted) {
              fxTurn.cancel();
              ctrl.abort(STOPPED_REASON);
              break;
            }
            if (claimed.messages.length > 0) {
              // Persist work so far on the previous order before advancing activeOrder.
              await ctx.runMutation(agentV2.lib.commitAssistantStep, {
                threadId,
                order: activeOrder,
                textDelta: assistantText,
                toolSteps: serializeToolSteps(),
                status: "completed",
                model: models.lead.id,
                usage: buildUsagePayload(),
              });
              assistantText = "";
              toolRecords.clear();
              usage.inputTokens = 0;
              usage.cachedInputTokens = 0;
              usage.outputTokens = 0;
              usage.costUsd = 0;
              usage.hasTokens = false;
              usage.hasCost = false;
              activeOrder = claimed.activeOrder;
              activePromptId = claimed.messages[claimed.messages.length - 1].id;
              for (const m of claimed.messages) {
                if (m.text) await fxTurn.steer(m.text, m.id).catch(() => {});
              }
            }

            if (yieldNow || Date.now() >= yieldAt) {
              handedOff = true;
              fxTurn.cancel({ reason: "handoff" });
              break;
            }
          }
        }

        await flushDeltas(true);
        const result = await fxTurn.result.catch((err) => {
          if (handedOff || ctrl.signal.aborted || err instanceof OutOfCreditsError) {
            return {
              stopReason: handedOff ? ("yielded" as const) : ("cancelled" as const),
              usage: {},
            };
          }
          throw err;
        });

        if (outOfCreditsErr) {
          await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "finished" });
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "completed",
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
          await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
          await postOutOfCreditsCard(
            ctx,
            userId,
            threadId,
            activeOrder,
            (outOfCreditsErr as OutOfCreditsError).plan,
          );
          return { kind: "done" };
        }

        if (handedOff || result.stopReason === "yielded") {
          await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "finished" });
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "streaming",
            model: models.lead.id,
            usage: buildUsagePayload(),
            verification: buildVerificationPayload(),
          });
          return {
            kind: "continue",
            promptMessageId: activePromptId,
            order: activeOrder,
            resume: true,
            nextStepIndex: stepIndex + 1,
          };
        }

        if (ctrl.signal.aborted || (await halted())) {
          await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "aborted" });
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "stopped",
            error: STOPPED_REASON,
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          return { kind: "done" };
        }

        if (permanentErr) {
          const msg = (permanentErr as { message: string }).message || "Gateway error";
          await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "aborted" });
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "failed",
            error: msg,
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          return { kind: "failed", error: msg };
        }

        await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "finished" });
        if (
          resume &&
          result.stopReason === "end_turn" &&
          toolRecords.size === 0 &&
          !assistantText &&
          stepIndex < 8
        ) {
          return {
            kind: "continue",
            promptMessageId: activePromptId,
            order: activeOrder,
            resume: false,
            nextStepIndex: stepIndex + 1,
            nudge: true,
          };
        }

        await ctx.runMutation(agentV2.lib.commitAssistantStep, {
          threadId,
          order: activeOrder,
          textDelta: assistantText,
          toolSteps: serializeToolSteps(),
          status: "completed",
          model: models.lead.id,
          usage: buildUsagePayload(),
          verification: buildVerificationPayload(),
        });
        return { kind: "done" };
      } catch (err) {
        if (err instanceof OutOfCreditsError || outOfCreditsErr) {
          const ooc = (err instanceof OutOfCreditsError ? err : outOfCreditsErr)!;
          await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "finished" });
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "completed",
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
          await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId }).catch(() => {});
          await postOutOfCreditsCard(ctx, userId, threadId, activeOrder, ooc.plan);
          return { kind: "done" };
        }
        const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        log("agent", "step_error", Date.now() - tTurn, {
          stepIndex,
          resume,
          message: msg.slice(0, 400),
        });
        await ctx.runMutation(agentV2.lib.closeStream, { streamId, status: "aborted" });
        if (ctrl.signal.aborted || (await halted())) {
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "stopped",
            error: STOPPED_REASON,
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          return { kind: "done" };
        }
        if (/journal append failed|crashed fx three times|fenced/i.test(msg) && stepIndex < 8) {
          await ctx.runMutation(agentV2.lib.commitAssistantStep, {
            threadId,
            order: activeOrder,
            textDelta: assistantText,
            toolSteps: serializeToolSteps(),
            status: "streaming",
            model: models.lead.id,
            usage: buildUsagePayload(),
          });
          return {
            kind: "continue",
            promptMessageId: activePromptId,
            order: activeOrder,
            resume: false,
            nextStepIndex: stepIndex + 1,
            nudge: true,
          };
        }
        throw err;
      } finally {
        if (pendingMeters.length) await Promise.allSettled(pendingMeters);
        await engine.close().catch(() => {});
        await revyl.close().catch(() => {});
      }
    } catch (error) {
      const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log("agent", "outer_error", Date.now() - tTurn, {
        stepIndex,
        permanent: isPermanentSandboxError(error),
        message: msg.slice(0, 400),
      });
      if (await halted()) return { kind: "done" };
      if (isPermanentSandboxError(error)) return { kind: "failed", error: msg };
      throw error;
    } finally {
      await flushEvents();
    }
  },
});
