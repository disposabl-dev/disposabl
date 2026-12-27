import { register as registerAgent } from "@convex-dev/agent/test";
import { register as registerAiBudget } from "@convex-dev/ai-budget/test";
import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import { registerEmail, registerResendStub } from "@convex-dev/auth/components/email/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { register as registerWorkflow } from "@convex-dev/workflow/test";
import workpoolTest from "@convex-dev/workpool/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { formatRelativeTime } from "../../../apps/app/lib/usageFormat";
import { api, internal } from "../convex/_generated/api";
import { budget, CREDIT } from "../convex/billing";
import agentSchema from "../convex/components/agent/schema";
import schema from "../convex/schema";
import {
  aggregateUsageBreakdown,
  clampUsageLimit,
  classifyUsageKind,
  formatUsageLabel,
  roundCredits,
  USAGE_RETENTION_MS,
  type UsageRequestRecord,
} from "../convex/usage";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const agentModules = import.meta.glob("../convex/components/agent/**/*.{ts,js}");

function setupConvexTest() {
  const t = convexTest(schema, modules);
  registerAiBudget(t, "aiBudget");
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  return t;
}

function setupFullPurgeTest() {
  const t = convexTest(schema, modules);
  registerCore(t);
  registerPassword(t);
  registerEmail(t);
  registerResendStub(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerUsername(t);
  registerMcp(t);
  rateLimiterTest.register(t);
  registerAiBudget(t, "aiBudget");
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      deleteUserFiles: mutationGeneric({ args: { userId: v.string() }, handler: async () => null }),
    }),
  });
  t.registerComponent("agent", agentSchema, agentModules);
  registerAgent(t, "agent/agent");
  registerWorkflow(t, "agent/workflow");
  registerStateMachines(t, "agent/stateMachines");
  return t;
}

const ENV_KEYS = ["BOAT_API_KEY", "CUBICLE_API_KEY"] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.BOAT_API_KEY = "";
  process.env.CUBICLE_API_KEY = "";
});

afterEach(() => {
  vi.useRealTimers();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("usage breakdown helpers", () => {
  test("classifyUsageKind distinguishes sandbox compute from AI inference", () => {
    expect(
      classifyUsageKind({
        model: "cubicle/sandbox-compute",
        tags: [{ dimension: "kind", value: "compute" }],
      }),
    ).toBe("compute");

    expect(
      classifyUsageKind({
        model: "boat/sandbox-compute",
        tags: [],
      }),
    ).toBe("compute");

    expect(
      classifyUsageKind({
        model: "custom/model",
        tags: [{ dimension: "kind", value: "compute" }],
      }),
    ).toBe("compute");

    expect(
      classifyUsageKind({
        model: "subquadratic/subq-savant-1.5",
        tags: [{ dimension: "kind", value: "ai" }],
      }),
    ).toBe("ai");

    expect(
      classifyUsageKind({
        model: "parallel/search",
        tags: undefined,
      }),
    ).toBe("ai");
  });

  test("clampUsageLimit enforces bounds and defaults cleanly", () => {
    expect(clampUsageLimit(undefined)).toBe(60);
    expect(clampUsageLimit(Number.NaN)).toBe(60);
    expect(clampUsageLimit(0)).toBe(1);
    expect(clampUsageLimit(-5)).toBe(1);
    expect(clampUsageLimit(250)).toBe(100);
    expect(clampUsageLimit(25.9)).toBe(25);
  });

  test("roundCredits handles zero, normal, and sub-cent values cleanly", () => {
    expect(roundCredits(0)).toBe(0);
    expect(roundCredits(-100)).toBe(0);
    expect(roundCredits(124_000_000)).toBe(12.4);
    expect(roundCredits(100_000_000)).toBe(10);
    expect(roundCredits(12_345_678)).toBe(1.23);
    expect(roundCredits(40_000)).toBe(0.004);
    expect(roundCredits(1)).toBeGreaterThan(0);
  });

  test("formatUsageLabel produces concise user-friendly labels", () => {
    expect(
      formatUsageLabel({
        model: "cubicle/sandbox-compute",
        tags: [{ dimension: "kind", value: "compute" }],
      }),
    ).toBe("Cloud sandbox");
    expect(
      formatUsageLabel({
        model: "subquadratic/subq-savant-1.5",
        tags: [{ dimension: "purpose", value: "agent" }],
      }),
    ).toBe("Agent turn");
    expect(
      formatUsageLabel({
        model: "parallel/search",
        tags: [{ dimension: "purpose", value: "web_search" }],
      }),
    ).toBe("Web search");
    expect(
      formatUsageLabel({
        model: "google/gemini-nano-banana-3",
        tags: [{ dimension: "purpose", value: "generate_image" }],
      }),
    ).toBe("Image generation");
    expect(formatUsageLabel({ model: "openai/gpt-5", tags: [] })).toBe("gpt-5");
    expect(
      formatUsageLabel({
        model: "subquadratic/subq-savant-1.5",
        tags: [{ dimension: "purpose", value: "code_review" }],
      }),
    ).toBe("Code review");
  });

  test("formatRelativeTime returns Just now for 0-59s and never renders 0m ago", () => {
    const now = 1_750_000_000_000;
    expect(formatRelativeTime(now, now)).toBe("Just now");
    expect(formatRelativeTime(now - 44_000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 45_000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 59_000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 60_000, now)).toBe("1m ago");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(formatRelativeTime(now - 3 * 86_400_000, now)).toBe("3d ago");
  });

  test("aggregateUsageBreakdown returns zeroes for an empty list", () => {
    expect(aggregateUsageBreakdown([])).toEqual({
      totalCredits: 0,
      aiCredits: 0,
      aiCount: 0,
      aiPct: 0,
      computeCredits: 0,
      computeCount: 0,
      computePct: 0,
      totalTokens: 0,
      sampledCount: 0,
      entries: [],
      byThread: [],
    });
  });

  test("aggregateUsageBreakdown excludes pending and zero-cost requests, splits AI vs compute, and groups by thread", () => {
    const requests: UsageRequestRecord[] = [
      // Pending (no finishedAt) -> excluded
      {
        _id: "req_pending",
        model: "subquadratic/subq-savant-1.5",
        tags: [{ dimension: "kind", value: "ai" }],
        costNanos: 50_000_000,
        status: "pending",
      },
      // Zero-cost settled -> excluded
      {
        _id: "req_zero",
        model: "subquadratic/subq-savant-1.5",
        tags: [{ dimension: "kind", value: "ai" }],
        costNanos: 0,
        finishedAt: 1_700_000_100_000,
      },
      // Settled AI call 1 (older finishedAt)
      {
        _id: "req_ai_1",
        model: "subquadratic/subq-savant-1.5",
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "purpose", value: "agent" },
          { dimension: "thread", value: "thread_a" },
          { dimension: "app", value: "app_1" },
        ],
        costNanos: 124_000_000, // 12.4 cr
        promptTokens: 10_000,
        completionTokens: 2_500,
        cachedTokens: 6_000, // subset of promptTokens, must NOT double-count
        finishedAt: 1_700_000_200_000,
      },
      // Settled sandbox compute slot (middle finishedAt)
      {
        _id: "req_compute_1",
        model: "cubicle/sandbox-compute",
        actionName: "agent.v2.sandbox",
        tags: [{ dimension: "kind", value: "compute" }],
        costNanos: 100_000_000, // 10.0 cr
        finishedAt: 1_700_000_300_000,
      },
      // Settled AI web search on same thread (newest finishedAt)
      {
        _id: "req_ai_2",
        model: "parallel/search",
        actionName: "agent.v2.web_search",
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "purpose", value: "web_search" },
          { dimension: "thread", value: "thread_a" },
        ],
        costNanos: 5_000_000, // 0.5 cr
        finishedAt: 1_700_000_400_000,
      },
    ];

    const result = aggregateUsageBreakdown(requests);

    expect(result.sampledCount).toBe(3);
    expect(result.aiCount).toBe(2);
    expect(result.computeCount).toBe(1);
    expect(result.aiCredits).toBe(12.9);
    expect(result.computeCredits).toBe(10);
    expect(result.totalCredits).toBe(22.9);
    expect(result.aiPct + result.computePct).toBe(100);
    expect(result.aiPct).toBe(56);
    expect(result.computePct).toBe(44);
    expect(result.totalTokens).toBe(12_500);

    // Entries sorted newest finishedAt first
    expect(result.entries.map((e) => e.id)).toEqual(["req_ai_2", "req_compute_1", "req_ai_1"]);
    expect(result.entries[0]).toEqual({
      id: "req_ai_2",
      kind: "ai",
      credits: 0.5,
      label: "Web search",
      model: "parallel/search",
      threadId: "thread_a",
      finishedAt: 1_700_000_400_000,
    });
    expect(result.entries[1]).toEqual({
      id: "req_compute_1",
      kind: "compute",
      credits: 10,
      label: "Cloud sandbox",
      model: "cubicle/sandbox-compute",
      finishedAt: 1_700_000_300_000,
    });
    expect(result.entries[2]).toEqual({
      id: "req_ai_1",
      kind: "ai",
      credits: 12.4,
      label: "Agent turn",
      model: "subquadratic/subq-savant-1.5",
      threadId: "thread_a",
      appId: "app_1",
      tokens: 12_500,
      finishedAt: 1_700_000_200_000,
    });

    // Thread attribution summary
    expect(result.byThread).toEqual([
      {
        threadId: "thread_a",
        totalCredits: 12.9,
        aiCredits: 12.9,
        computeCredits: 0,
        aiCount: 2,
        computeCount: 0,
        tokens: 12_500,
        lastFinishedAt: 1_700_000_400_000,
      },
    ]);
  });

  test("aggregateUsageBreakdown keeps percentages summing to 100% across edge ratios and caps entries to 20", () => {
    // 100% AI
    const aiOnly = aggregateUsageBreakdown([
      { _id: "a1", model: "openai/gpt-5", costNanos: 10_000_000, finishedAt: 100 },
    ]);
    expect(aiOnly.aiPct).toBe(100);
    expect(aiOnly.computePct).toBe(0);

    // 100% compute
    const computeOnly = aggregateUsageBreakdown([
      { _id: "c1", model: "boat/sandbox-compute", costNanos: 10_000_000, finishedAt: 100 },
    ]);
    expect(computeOnly.aiPct).toBe(0);
    expect(computeOnly.computePct).toBe(100);

    // Tiny non-zero AI + large compute -> clamped to 1% / 99% so both stay visible and sum to 100%
    const skewed = aggregateUsageBreakdown([
      { _id: "a_tiny", model: "openai/gpt-5", costNanos: 10_000, finishedAt: 100 },
      { _id: "c_huge", model: "cubicle/sandbox-compute", costNanos: 100_000_000, finishedAt: 200 },
    ]);
    expect(skewed.aiPct).toBe(1);
    expect(skewed.computePct).toBe(99);
    expect(skewed.aiPct + skewed.computePct).toBe(100);

    // 25 settled entries -> sampledCount 25, entries capped at 20
    const many: UsageRequestRecord[] = Array.from({ length: 25 }, (_, idx) => ({
      _id: `req_${idx}`,
      model: idx % 2 === 0 ? "openai/gpt-5" : "cubicle/sandbox-compute",
      costNanos: CREDIT,
      finishedAt: 1_700_000_000_000 + idx * 1_000,
    }));
    const capped = aggregateUsageBreakdown(many);
    expect(capped.sampledCount).toBe(25);
    expect(capped.entries).toHaveLength(20);
    expect(capped.entries[0]?.id).toBe("req_24");
    expect(capped.totalCredits).toBe(25);
  });
});

describe("api.usage.breakdown persistence, deduplication, retention, and GDPR deletion", () => {
  test("returns null when unauthenticated and isolates per-user AI vs sandbox compute usage", async () => {
    const t = setupConvexTest();
    const [aliceId, bobId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", {}),
      await ctx.db.insert("users", {}),
    ]);
    const alice = t.withIdentity({ subject: aliceId });

    expect(await t.query(api.usage.breakdown, {})).toBeNull();

    const empty = await alice.query(api.usage.breakdown, {});
    expect(empty).not.toBeNull();
    expect(empty?.sampledCount).toBe(0);
    expect(empty?.totalCredits).toBe(0);

    const aiReq = await t.run((ctx) =>
      budget.begin(ctx, {
        userId: aliceId,
        model: "subquadratic/subq-savant-1.5",
        action: "agent.v2.agent",
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "purpose", value: "agent" },
          { dimension: "thread", value: "thr_alice_1" },
        ],
        estimatedCostNanos: 15_000_000,
        idempotencyKey: "usage-test-ai-1",
      }),
    );
    const computeReq = await t.run((ctx) =>
      budget.begin(ctx, {
        userId: aliceId,
        model: "cubicle/sandbox-compute",
        action: "agent.v2.sandbox",
        tags: [{ dimension: "kind", value: "compute" }],
        estimatedCostNanos: 100_000_000,
        idempotencyKey: "usage-test-compute-1",
      }),
    );
    const pendingReq = await t.run((ctx) =>
      budget.begin(ctx, {
        userId: aliceId,
        model: "subquadratic/subq-savant-1.5",
        action: "agent.v2.agent",
        tags: [{ dimension: "kind", value: "ai" }],
        estimatedCostNanos: 25_000_000,
        idempotencyKey: "usage-test-pending",
      }),
    );
    const bobReq = await t.run((ctx) =>
      budget.begin(ctx, {
        userId: bobId,
        model: "subquadratic/subq-savant-1.5",
        action: "agent.v2.agent",
        tags: [{ dimension: "kind", value: "ai" }],
        estimatedCostNanos: 90_000_000,
        idempotencyKey: "usage-test-bob",
      }),
    );

    expect(aiReq.allowed && computeReq.allowed && pendingReq.allowed && bobReq.allowed).toBe(true);
    if (aiReq.allowed && computeReq.allowed && bobReq.allowed) {
      await t.run((ctx) =>
        budget.settle(ctx, {
          requestId: aiReq.requestId,
          costNanos: 30_000_000, // 3.0 cr
          promptTokens: 4_000,
          completionTokens: 1_200,
        }),
      );
      await t.run((ctx) =>
        budget.settle(ctx, {
          requestId: computeReq.requestId,
          costNanos: 70_000_000, // 7.0 cr
        }),
      );
      await t.run((ctx) =>
        budget.settle(ctx, {
          requestId: bobReq.requestId,
          costNanos: 90_000_000, // 9.0 cr (belongs to Bob, must not leak to Alice)
        }),
      );
    }

    const result = await alice.query(api.usage.breakdown, { limit: 50 });
    expect(result).not.toBeNull();
    expect(result?.sampledCount).toBe(2);
    expect(result?.totalCredits).toBe(10);
    expect(result?.aiCredits).toBe(3);
    expect(result?.aiCount).toBe(1);
    expect(result?.aiPct).toBe(30);
    expect(result?.computeCredits).toBe(7);
    expect(result?.computeCount).toBe(1);
    expect(result?.computePct).toBe(70);
    expect(result?.totalTokens).toBe(5_200);
    expect(result?.entries).toHaveLength(2);
    expect(result?.byThread).toHaveLength(1);
    expect(result?.byThread[0]?.threadId).toBe("thr_alice_1");
    expect(result?.byThread[0]?.aiCredits).toBe(3);
  });

  test("billing.settle persists usageEvents idempotently and breakdown deduplicates live + persisted rows", async () => {
    vi.useFakeTimers();
    const t = setupConvexTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // 1. Begin an AI request and settle through internal.billing.settle
    const aiAdmission = await t.run((ctx) =>
      budget.begin(ctx, {
        userId,
        model: "subquadratic/subq-savant-1.5",
        action: "agent.v2.agent",
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "purpose", value: "agent" },
          { dimension: "thread", value: "thr_persist" },
          { dimension: "app", value: "app_persist" },
        ],
        estimatedCostNanos: 20_000_000,
        idempotencyKey: "persist-ai-1",
      }),
    );
    expect(aiAdmission.allowed).toBe(true);
    if (!aiAdmission.allowed) return;

    await t.mutation(internal.billing.settle, {
      userId,
      requestId: aiAdmission.requestId,
      latencyMs: 320,
      costNanos: 40_000_000, // 4.0 cr
      promptTokens: 3_000,
      completionTokens: 800,
    });

    // Verify persisted in usageEvents AND idempotent on repeated recordEvent call
    const storedBefore = await t.run((ctx) =>
      ctx.db
        .query("usageEvents")
        .withIndex("by_requestId", (q) => q.eq("requestId", aiAdmission.requestId))
        .collect(),
    );
    expect(storedBefore).toHaveLength(1);
    expect(storedBefore[0]?.kind).toBe("ai");
    expect(storedBefore[0]?.costNanos).toBe(40_000_000);
    expect(storedBefore[0]?.tokens).toBe(3_800);
    expect(storedBefore[0]?.purpose).toBe("agent");
    expect(storedBefore[0]?.threadId).toBe("thr_persist");
    expect(storedBefore[0]?.appId).toBe("app_persist");

    const duplicateInserted = await t.mutation(internal.usage.recordEvent, {
      userId,
      requestId: aiAdmission.requestId,
      kind: "ai",
      costNanos: 40_000_000,
      model: "subquadratic/subq-savant-1.5",
      finishedAt: Date.now(),
    });
    expect(duplicateInserted).toBe(false);

    // 2. Also persist an older sandbox compute event that has NO live aiBudget row (simulating >1h retention wipe!)
    const oldComputeInserted = await t.mutation(internal.usage.recordEvent, {
      userId,
      requestId: "wiped-compute-req-1",
      kind: "compute",
      costNanos: 60_000_000, // 6.0 cr
      model: "cubicle/sandbox-compute",
      actionName: "agent.v2.sandbox",
      finishedAt: Date.now() - 4 * 60 * 60 * 1000, // 4 hours ago
    });
    expect(oldComputeInserted).toBe(true);

    // 3. Also have a pre-existing live aiBudget row NOT yet in usageEvents
    const liveOnly = await t.run((ctx) =>
      budget.begin(ctx, {
        userId,
        model: "parallel/search",
        action: "agent.v2.web_search",
        tags: [
          { dimension: "kind", value: "ai" },
          { dimension: "purpose", value: "web_search" },
          { dimension: "thread", value: "thr_persist" },
        ],
        estimatedCostNanos: 5_000_000,
        idempotencyKey: "live-only-ws",
      }),
    );
    expect(liveOnly.allowed).toBe(true);
    if (liveOnly.allowed) {
      await t.run((ctx) =>
        budget.settle(ctx, { requestId: liveOnly.requestId, costNanos: 5_000_000 }),
      );
    }

    // Breakdown must deduplicate aiAdmission (present in both usageEvents and aiBudget),
    // retain wiped-compute-req-1 (only in usageEvents), and include liveOnly (only in aiBudget).
    const result = await authed.query(api.usage.breakdown, {});
    expect(result).not.toBeNull();
    expect(result?.sampledCount).toBe(3);
    expect(result?.aiCount).toBe(2);
    expect(result?.computeCount).toBe(1);
    expect(result?.aiCredits).toBe(4.5);
    expect(result?.computeCredits).toBe(6);
    expect(result?.totalCredits).toBe(10.5);
    expect(result?.totalTokens).toBe(3_800);
    expect(result?.entries.map((e) => e.id)).toContain("wiped-compute-req-1");
    expect(result?.entries.filter((e) => e.id === aiAdmission.requestId)).toHaveLength(1);
  });

  test("pruneOldEvents deletes usageEvents older than 30 days while preserving recent events", async () => {
    const t = setupConvexTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const now = Date.now();

    await t.mutation(internal.usage.recordEvent, {
      userId,
      requestId: "old-event-1",
      kind: "ai",
      costNanos: 20_000_000,
      model: "subquadratic/subq-savant-1.5",
      finishedAt: now - USAGE_RETENTION_MS - 60_000,
    });
    await t.mutation(internal.usage.recordEvent, {
      userId,
      requestId: "recent-event-1",
      kind: "compute",
      costNanos: 50_000_000,
      model: "cubicle/sandbox-compute",
      finishedAt: now - 2 * 24 * 60 * 60 * 1000, // 2 days ago
    });

    const deleted = await t.mutation(internal.usage.pruneOldEvents, {});
    expect(deleted).toBe(1);

    const remaining = await t.run((ctx) =>
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", userId))
        .collect(),
    );
    expect(remaining.map((r) => r.requestId)).toEqual(["recent-event-1"]);
  });

  test("purgeAccount removes usageEvents for the deleted user while keeping other users intact", async () => {
    vi.useFakeTimers();
    const t = setupFullPurgeTest();
    const [victimId, otherId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", {}),
      await ctx.db.insert("users", {}),
    ]);

    await t.mutation(internal.usage.recordEvent, {
      userId: victimId,
      requestId: "victim-usage-1",
      kind: "ai",
      costNanos: 25_000_000,
      model: "subquadratic/subq-savant-1.5",
      finishedAt: Date.now() - 10_000,
    });
    await t.mutation(internal.usage.recordEvent, {
      userId: victimId,
      requestId: "victim-usage-2",
      kind: "compute",
      costNanos: 50_000_000,
      model: "cubicle/sandbox-compute",
      finishedAt: Date.now() - 5_000,
    });
    await t.mutation(internal.usage.recordEvent, {
      userId: otherId,
      requestId: "other-usage-1",
      kind: "ai",
      costNanos: 30_000_000,
      model: "subquadratic/subq-savant-1.5",
      finishedAt: Date.now() - 1_000,
    });

    await t.mutation(internal.users.purgeAccount, { userId: victimId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const victimRows = await t.run((ctx) =>
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", victimId))
        .collect(),
    );
    const otherRows = await t.run((ctx) =>
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", otherId))
        .collect(),
    );
    expect(victimRows).toEqual([]);
    expect(otherRows.map((r) => r.requestId)).toEqual(["other-usage-1"]);

    // In-flight sandbox.tick / billing.settle arriving after purgeAccount must not recreate rows for a deleted user
    const lateInsert = await t.mutation(internal.usage.recordEvent, {
      userId: victimId,
      requestId: "victim-late-compute-after-delete",
      kind: "compute",
      costNanos: 50_000_000,
      model: "cubicle/sandbox-compute",
      actionName: "agent.v2.sandbox",
      finishedAt: Date.now(),
    });
    expect(lateInsert).toBe(false);
    const victimRowsAfterLate = await t.run((ctx) =>
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", victimId))
        .collect(),
    );
    expect(victimRowsAfterLate).toEqual([]);
  });
});
