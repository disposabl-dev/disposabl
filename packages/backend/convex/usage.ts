import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { query } from "./_generated/server";
import { budget, toCredits } from "./billing";

export type UsageKind = "ai" | "compute";

export type UsageTag = {
  dimension: string;
  value: string;
};

export type UsageRequestRecord = {
  _id: string;
  _creationTime?: number;
  model: string;
  actionName?: string;
  tags?: readonly UsageTag[];
  costNanos?: number;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  finishedAt?: number;
  status?: string;
};

export type UsageEntry = {
  id: string;
  kind: UsageKind;
  credits: number;
  label: string;
  model: string;
  threadId?: string;
  appId?: string;
  tokens?: number;
  finishedAt: number;
};

export type ThreadUsageSummary = {
  threadId: string;
  totalCredits: number;
  aiCredits: number;
  computeCredits: number;
  aiCount: number;
  computeCount: number;
  tokens: number;
  lastFinishedAt: number;
};

export type UsageBreakdown = {
  totalCredits: number;
  aiCredits: number;
  aiCount: number;
  aiPct: number;
  computeCredits: number;
  computeCount: number;
  computePct: number;
  totalTokens: number;
  sampledCount: number;
  entries: UsageEntry[];
  byThread: ThreadUsageSummary[];
};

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

export function clampUsageLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(limit)));
}

export function roundCredits(nanos: number): number {
  if (!Number.isFinite(nanos) || nanos <= 0) return 0;
  const raw = toCredits(nanos);
  if (raw < 0.01) {
    const rounded = Math.round(raw * 10_000) / 10_000;
    return rounded > 0 ? rounded : raw;
  }
  return Math.round(raw * 100) / 100;
}

function findTagValue(tags: readonly UsageTag[] | undefined, dimension: string): string | undefined {
  const match = tags?.find((t) => t.dimension === dimension && t.value.trim().length > 0);
  return match?.value.trim();
}

export function classifyUsageKind(req: Pick<UsageRequestRecord, "model" | "tags">): UsageKind {
  if (req.tags?.some((t) => t.dimension === "kind" && t.value === "compute")) {
    return "compute";
  }
  if (req.model.endsWith("/sandbox-compute")) {
    return "compute";
  }
  return "ai";
}

function humanizePurpose(raw: string): string {
  const key = raw.trim().toLowerCase();
  const mapped = PURPOSE_LABELS[key];
  if (mapped) return mapped;
  const cleaned = key.replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "AI inference";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatUsageLabel(
  req: Pick<UsageRequestRecord, "model" | "actionName" | "tags">,
  kind: UsageKind = classifyUsageKind(req),
): string {
  if (kind === "compute") return "Cloud sandbox";

  const purpose = findTagValue(req.tags, "purpose");
  if (purpose) return humanizePurpose(purpose);

  const action = req.actionName?.trim().toLowerCase();
  if (action) {
    const suffix = action.split(".").at(-1);
    if (suffix && PURPOSE_LABELS[suffix]) return PURPOSE_LABELS[suffix];
  }

  const trimmedModel = req.model.trim();
  if (trimmedModel) {
    const shortModel = trimmedModel.includes("/") ? trimmedModel.split("/").at(-1)?.trim() : trimmedModel;
    if (shortModel) return shortModel;
  }

  return "AI inference";
}

function safeTokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function aggregateUsageBreakdown(
  requests: readonly UsageRequestRecord[],
  options: { maxEntries?: number; maxThreads?: number } = {},
): UsageBreakdown {
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const maxThreads = Math.max(0, Math.floor(options.maxThreads ?? DEFAULT_MAX_THREADS));

  const billed = requests
    .filter(
      (r): r is UsageRequestRecord & { finishedAt: number; costNanos: number } =>
        typeof r.finishedAt === "number" &&
        Number.isFinite(r.finishedAt) &&
        typeof r.costNanos === "number" &&
        Number.isFinite(r.costNanos) &&
        r.costNanos > 0,
    )
    .sort((a, b) => {
      if (b.finishedAt !== a.finishedAt) return b.finishedAt - a.finishedAt;
      const aCreated = a._creationTime ?? 0;
      const bCreated = b._creationTime ?? 0;
      if (bCreated !== aCreated) return bCreated - aCreated;
      return b._id.localeCompare(a._id);
    });

  let aiNanos = 0;
  let aiCount = 0;
  let computeNanos = 0;
  let computeCount = 0;
  let totalTokens = 0;

  const entries: UsageEntry[] = [];
  const threadMap = new Map<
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
    const tokens = safeTokenCount(req.promptTokens) + safeTokenCount(req.completionTokens);
    const threadId = findTagValue(req.tags, "thread");
    const appId = findTagValue(req.tags, "app");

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
      let thread = threadMap.get(threadId);
      if (!thread) {
        thread = {
          threadId,
          aiNanos: 0,
          computeNanos: 0,
          aiCount: 0,
          computeCount: 0,
          tokens: 0,
          lastFinishedAt: req.finishedAt,
        };
        threadMap.set(threadId, thread);
      }
      if (kind === "compute") {
        thread.computeNanos += req.costNanos;
        thread.computeCount += 1;
      } else {
        thread.aiNanos += req.costNanos;
        thread.aiCount += 1;
      }
      thread.tokens += tokens;
      if (req.finishedAt > thread.lastFinishedAt) {
        thread.lastFinishedAt = req.finishedAt;
      }
    }
  }

  const totalNanos = aiNanos + computeNanos;
  let aiPct = 0;
  let computePct = 0;
  if (totalNanos > 0) {
    if (aiNanos === 0) {
      aiPct = 0;
      computePct = 100;
    } else if (computeNanos === 0) {
      aiPct = 100;
      computePct = 0;
    } else {
      aiPct = Math.min(99, Math.max(1, Math.round((aiNanos / totalNanos) * 100)));
      computePct = 100 - aiPct;
    }
  }

  const byThread: ThreadUsageSummary[] = [...threadMap.values()]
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
    computePct,
    totalTokens,
    sampledCount: billed.length,
    entries,
    byThread,
  };
}

export const breakdown = query({
  args: {
    limit: v.optional(v.number()),
  },
  returns: v.union(usageBreakdownValidator, v.null()),
  handler: async (ctx, args): Promise<UsageBreakdown | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const limit = clampUsageLimit(args.limit);
    const recent = await budget.requests.list(ctx, { userId, limit });
    return aggregateUsageBreakdown(recent);
  },
});
