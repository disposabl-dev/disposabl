import { getAuthUserId } from "@convex-dev/auth/server";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { budget, toCredits } from "./billing";

export const USAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH_SIZE = 200;
const DEFAULT_LIMIT = 60;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const DEFAULT_MAX_ENTRIES = 20;
const DEFAULT_MAX_THREADS = 10;
const PURPOSE_LABELS: Record<string, string> = {
  agent: "Agent turn",
  web_search: "Web search",
  generate_image: "Image generation",
  title: "Chat title",
  compaction: "Context summary",
  compact: "Context summary",
  vision: "Vision",
};

const usageKindValidator = v.union(v.literal("ai"), v.literal("compute"));
const usageEventValidator = v.object({
  userId: v.id("users"),
  requestId: v.string(),
  kind: usageKindValidator,
  costNanos: v.number(),
  model: v.string(),
  actionName: v.optional(v.string()),
  purpose: v.optional(v.string()),
  threadId: v.optional(v.string()),
  appId: v.optional(v.string()),
  tokens: v.optional(v.number()),
  finishedAt: v.number(),
});
const usageEntryValidator = v.object({
  id: v.string(),
  kind: usageKindValidator,
  credits: v.number(),
  label: v.string(),
  model: v.string(),
  threadId: v.optional(v.string()),
  appId: v.optional(v.string()),
  tokens: v.optional(v.number()),
  finishedAt: v.number(),
});
const threadUsageSummaryValidator = v.object({
  threadId: v.string(),
  totalCredits: v.number(),
  aiCredits: v.number(),
  computeCredits: v.number(),
  aiCount: v.number(),
  computeCount: v.number(),
  tokens: v.number(),
  lastFinishedAt: v.number(),
});
export const usageBreakdownValidator = v.object({
  totalCredits: v.number(),
  aiCredits: v.number(),
  aiCount: v.number(),
  aiPct: v.number(),
  computeCredits: v.number(),
  computeCount: v.number(),
  computePct: v.number(),
  totalTokens: v.number(),
  sampledCount: v.number(),
  entries: v.array(usageEntryValidator),
  byThread: v.array(threadUsageSummaryValidator),
});

export type UsageKind = Infer<typeof usageKindValidator>;
export type UsageTag = { dimension: string; value: string };
export type UsageEventInput = Infer<typeof usageEventValidator>;
export type UsageEntry = Infer<typeof usageEntryValidator>;
export type ThreadUsageSummary = Infer<typeof threadUsageSummaryValidator>;
export type UsageBreakdown = Infer<typeof usageBreakdownValidator>;
export type UsageRequestRecord = {
  _id: string;
  _creationTime?: number;
  model: string;
  actionName?: string;
  tags?: readonly UsageTag[];
  kind?: UsageKind;
  purpose?: string;
  threadId?: string;
  appId?: string;
  costNanos?: number;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  tokens?: number;
  finishedAt?: number;
  status?: string;
};
type PersistedUsageEvent = Pick<
  Doc<"usageEvents">,
  | "_creationTime"
  | "requestId"
  | "kind"
  | "costNanos"
  | "model"
  | "actionName"
  | "purpose"
  | "threadId"
  | "appId"
  | "tokens"
  | "finishedAt"
>;

const findTag = (tags: readonly UsageTag[] | undefined, dim: string) =>
  tags?.find((t) => t.dimension === dim && t.value.trim().length > 0)?.value.trim();
const safeTokens = (n: number | undefined) =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
const isBilled = (
  r: UsageRequestRecord,
): r is UsageRequestRecord & { finishedAt: number; costNanos: number } =>
  typeof r.finishedAt === "number" &&
  Number.isFinite(r.finishedAt) &&
  typeof r.costNanos === "number" &&
  Number.isFinite(r.costNanos) &&
  r.costNanos > 0;
const compareDesc = (a: UsageRequestRecord, b: UsageRequestRecord) =>
  (b.finishedAt ?? 0) - (a.finishedAt ?? 0) ||
  (b._creationTime ?? 0) - (a._creationTime ?? 0) ||
  b._id.localeCompare(a._id);

export const clampUsageLimit = (limit?: number): number =>
  typeof limit !== "number" || !Number.isFinite(limit)
    ? DEFAULT_LIMIT
    : Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(limit)));

export function roundCredits(nanos: number): number {
  if (!Number.isFinite(nanos) || nanos <= 0) return 0;
  const raw = toCredits(nanos);
  return raw < 0.01 ? Math.round(raw * 10_000) / 10_000 || raw : Math.round(raw * 100) / 100;
}

export const classifyUsageKind = (
  req: Pick<UsageRequestRecord, "kind" | "model" | "tags">,
): UsageKind =>
  req.kind ??
  (req.tags?.some((t) => t.dimension === "kind" && t.value === "compute") ||
  req.model.endsWith("/sandbox-compute")
    ? "compute"
    : "ai");

export function extractUsageEventMetadata(
  req: Pick<
    UsageRequestRecord,
    "kind" | "model" | "actionName" | "tags" | "purpose" | "threadId" | "appId"
  >,
): Pick<UsageEventInput, "kind" | "model" | "actionName" | "purpose" | "threadId" | "appId"> {
  const actionName = req.actionName?.trim() || undefined;
  const purpose = req.purpose?.trim() || findTag(req.tags, "purpose");
  const threadId = req.threadId?.trim() || findTag(req.tags, "thread");
  const appId = req.appId?.trim() || findTag(req.tags, "app");
  return {
    kind: classifyUsageKind(req),
    model: req.model,
    ...(actionName ? { actionName } : {}),
    ...(purpose ? { purpose } : {}),
    ...(threadId ? { threadId } : {}),
    ...(appId ? { appId } : {}),
  };
}

export function formatUsageLabel(
  req: Pick<UsageRequestRecord, "kind" | "model" | "actionName" | "tags" | "purpose">,
  kind: UsageKind = classifyUsageKind(req),
): string {
  if (kind === "compute") return "Cloud sandbox";
  const purpose = req.purpose?.trim() || findTag(req.tags, "purpose");
  if (purpose) {
    const key = purpose.toLowerCase();
    if (PURPOSE_LABELS[key]) return PURPOSE_LABELS[key];
    const cleaned = key.replace(/[_-]+/g, " ").trim();
    return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : "AI inference";
  }
  const suffix = req.actionName?.trim().toLowerCase().split(".").at(-1);
  if (suffix && PURPOSE_LABELS[suffix]) return PURPOSE_LABELS[suffix];
  const trimmed = req.model.trim();
  return (trimmed.includes("/") ? trimmed.split("/").at(-1)?.trim() : trimmed) || "AI inference";
}

export function mergeUsageRecords(
  persisted: readonly PersistedUsageEvent[],
  live: readonly UsageRequestRecord[],
  limit: number,
): UsageRequestRecord[] {
  const seen = new Set<string>();
  const merged: UsageRequestRecord[] = [];
  for (const d of persisted) {
    if (seen.has(d.requestId)) continue;
    seen.add(d.requestId);
    merged.push({
      _id: d.requestId,
      _creationTime: d._creationTime,
      kind: d.kind,
      model: d.model,
      actionName: d.actionName,
      purpose: d.purpose,
      threadId: d.threadId,
      appId: d.appId,
      costNanos: d.costNanos,
      tokens: d.tokens,
      finishedAt: d.finishedAt,
    });
  }
  for (const req of live) {
    if (seen.has(req._id) || !isBilled(req)) continue;
    seen.add(req._id);
    merged.push(req);
  }
  return merged.sort(compareDesc).slice(0, clampUsageLimit(limit));
}

export function aggregateUsageBreakdown(
  requests: readonly UsageRequestRecord[],
  options: { maxEntries?: number; maxThreads?: number; presorted?: boolean } = {},
): UsageBreakdown {
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const maxThreads = Math.max(0, Math.floor(options.maxThreads ?? DEFAULT_MAX_THREADS));
  const billed = requests.filter(isBilled);
  if (!options.presorted) billed.sort(compareDesc);

  let aiNanos = 0;
  let aiCount = 0;
  let computeNanos = 0;
  let computeCount = 0;
  let totalTokens = 0;
  const entries: UsageEntry[] = [];
  const threads = new Map<
    string,
    {
      threadId: string;
      aiNanos: number;
      computeNanos: number;
      aiCount: number;
      computeCount: number;
      tokens: number;
      lastFinishedAt: number;
    }
  >();

  for (const req of billed) {
    const kind = classifyUsageKind(req);
    const tokens =
      req.tokens !== undefined
        ? safeTokens(req.tokens)
        : safeTokens(req.promptTokens) + safeTokens(req.completionTokens);
    const threadId = req.threadId?.trim() || findTag(req.tags, "thread");
    const appId = req.appId?.trim() || findTag(req.tags, "app");

    totalTokens += tokens;
    if (kind === "compute") {
      computeNanos += req.costNanos;
      computeCount += 1;
    } else {
      aiNanos += req.costNanos;
      aiCount += 1;
    }
    if (entries.length < maxEntries) {
      entries.push({
        id: req._id,
        kind,
        credits: roundCredits(req.costNanos),
        label: formatUsageLabel(req, kind),
        model: req.model,
        ...(threadId ? { threadId } : {}),
        ...(appId ? { appId } : {}),
        ...(tokens > 0 ? { tokens } : {}),
        finishedAt: req.finishedAt,
      });
    }
    if (threadId) {
      let t = threads.get(threadId);
      if (!t) {
        t = {
          threadId,
          aiNanos: 0,
          computeNanos: 0,
          aiCount: 0,
          computeCount: 0,
          tokens: 0,
          lastFinishedAt: req.finishedAt,
        };
        threads.set(threadId, t);
      }
      if (kind === "compute") {
        t.computeNanos += req.costNanos;
        t.computeCount += 1;
      } else {
        t.aiNanos += req.costNanos;
        t.aiCount += 1;
      }
      t.tokens += tokens;
      if (req.finishedAt > t.lastFinishedAt) t.lastFinishedAt = req.finishedAt;
    }
  }

  const totalNanos = aiNanos + computeNanos;
  const aiPct =
    totalNanos === 0 || aiNanos === 0
      ? 0
      : computeNanos === 0
        ? 100
        : Math.min(99, Math.max(1, Math.round((aiNanos / totalNanos) * 100)));
  const byThread: ThreadUsageSummary[] = [...threads.values()]
    .sort((a, b) => b.lastFinishedAt - a.lastFinishedAt || a.threadId.localeCompare(b.threadId))
    .slice(0, maxThreads)
    .map((t) => ({
      threadId: t.threadId,
      totalCredits: roundCredits(t.aiNanos + t.computeNanos),
      aiCredits: roundCredits(t.aiNanos),
      computeCredits: roundCredits(t.computeNanos),
      aiCount: t.aiCount,
      computeCount: t.computeCount,
      tokens: t.tokens,
      lastFinishedAt: t.lastFinishedAt,
    }));

  return {
    totalCredits: roundCredits(totalNanos),
    aiCredits: roundCredits(aiNanos),
    aiCount,
    aiPct,
    computeCredits: roundCredits(computeNanos),
    computeCount,
    computePct: totalNanos === 0 ? 0 : 100 - aiPct,
    totalTokens,
    sampledCount: billed.length,
    entries,
    byThread,
  };
}

export async function recordUsageEvent(ctx: MutationCtx, event: UsageEventInput): Promise<boolean> {
  const requestId = event.requestId.trim();
  if (
    !requestId ||
    !Number.isFinite(event.costNanos) ||
    event.costNanos <= 0 ||
    !Number.isFinite(event.finishedAt)
  )
    return false;
  if (!(await ctx.db.get("users", event.userId))) return false;
  if (
    await ctx.db
      .query("usageEvents")
      .withIndex("by_requestId", (q) => q.eq("requestId", requestId))
      .first()
  )
    return false;

  const actionName = event.actionName?.trim() || undefined;
  const purpose = event.purpose?.trim() || undefined;
  const threadId = event.threadId?.trim() || undefined;
  const appId = event.appId?.trim() || undefined;
  const tokens = safeTokens(event.tokens);
  await ctx.db.insert("usageEvents", {
    userId: event.userId,
    requestId,
    kind: event.kind,
    costNanos: event.costNanos,
    model: event.model,
    ...(actionName ? { actionName } : {}),
    ...(purpose ? { purpose } : {}),
    ...(threadId ? { threadId } : {}),
    ...(appId ? { appId } : {}),
    ...(tokens > 0 ? { tokens } : {}),
    finishedAt: event.finishedAt,
  });
  return true;
}

export const recordEvent = internalMutation({
  args: usageEventValidator.fields,
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => recordUsageEvent(ctx, args),
});

export const pruneOldEvents = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    const cutoff = Date.now() - USAGE_RETENTION_MS;
    const rows = await ctx.db
      .query("usageEvents")
      .withIndex("by_finishedAt", (q) => q.lt("finishedAt", cutoff))
      .take(PRUNE_BATCH_SIZE);
    await Promise.all(rows.map((r) => ctx.db.delete("usageEvents", r._id)));
    if (rows.length === PRUNE_BATCH_SIZE)
      await ctx.scheduler.runAfter(0, internal.usage.pruneOldEvents, {});
    return rows.length;
  },
});

export const breakdown = query({
  args: { limit: v.optional(v.number()) },
  returns: v.union(usageBreakdownValidator, v.null()),
  handler: async (ctx, args): Promise<UsageBreakdown | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const limit = clampUsageLimit(args.limit);
    const [persisted, live] = await Promise.all([
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", userId))
        .order("desc")
        .take(limit),
      budget.requests.list(ctx, { userId, limit }),
    ]);
    return aggregateUsageBreakdown(mergeUsageRecords(persisted, live, limit), { presorted: true });
  },
});
