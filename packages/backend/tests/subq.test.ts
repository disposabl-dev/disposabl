import { expect, test } from "bun:test";
import { SKILLS_V5 } from "../convex/agent/actions/skillsV5";
import {
  computeSubqCost,
  formatSubqTelemetry,
  normalizeSubqReasoningEffort,
  sanitizeSubqRequestBody,
} from "../convex/agent/actions/subq";

test("normalizeSubqReasoningEffort maps arbitrary efforts to SubQ Savant valid levels", () => {
  expect(normalizeSubqReasoningEffort("low")).toBe("low");
  expect(normalizeSubqReasoningEffort("none")).toBe("low");
  expect(normalizeSubqReasoningEffort("minimal")).toBe("low");
  expect(normalizeSubqReasoningEffort("medium")).toBe("high");
  expect(normalizeSubqReasoningEffort("high")).toBe("high");
  expect(normalizeSubqReasoningEffort("xhigh")).toBe("max");
  expect(normalizeSubqReasoningEffort("max")).toBe("max");
  expect(normalizeSubqReasoningEffort(undefined)).toBe("high");
});

test("sanitizeSubqRequestBody removes unsupported OpenAI fields and preserves valid SubQ params", () => {
  const responsesBody = sanitizeSubqRequestBody("/v1/responses", {
    model: "subq-savant-1.4",
    service_tier: "ultrafast",
    temperature: 0.2,
    reasoning: { effort: "medium" },
    input: "hi",
  });
  expect(responsesBody).toEqual({
    model: "subq-savant-1.4",
    reasoning: { effort: "high" },
    input: "hi",
  });

  const chatBody = sanitizeSubqRequestBody("/v1/chat/completions", {
    model: "subq-savant-1.4",
    temperature: 1,
    reasoning_effort: "none",
    stream: true,
    messages: [],
  });
  expect(chatBody).toEqual({
    model: "subq-savant-1.4",
    temperature: 1,
    reasoning_effort: "low",
    stream: true,
    stream_options: { include_usage: true },
    messages: [],
  });
});

test("computeSubqCost and formatSubqTelemetry compute exact Savant 1.4 and Boat VM pricing", () => {
  const totals = {
    requests: 12,
    failedRequests: 0,
    inputTokens: 1_000_000,
    cachedInputTokens: 800_000,
    outputTokens: 100_000,
    reasoningTokens: 40_000,
    wallMs: 360_000, // 0.1 hr
    apiMs: 100_000,
    ttftMsP50: 1_500,
    ttftMsAvg: 1_800,
  };
  const cost = computeSubqCost(totals);
  // 200k uncached * $0.10/1M = $0.02; 800k cached * $0.01/1M = $0.008; 100k out * $0.50/1M = $0.05 => $0.078 API
  expect(cost.apiTotalUsd).toBeCloseTo(0.078, 6);
  // 0.1 hr * $0.072/hr = $0.0072 Boat VM
  expect(cost.boatComputeUsd).toBeCloseTo(0.0072, 6);
  expect(cost.totalUsd).toBeCloseTo(0.0852, 6);
  expect(cost.cacheHitRate).toBeCloseTo(0.8, 6);
  expect(cost.outputTokensPerSecond).toBeCloseTo(1_000, 6);

  const summary = formatSubqTelemetry("subq-savant-1.4", "high", totals);
  expect(summary).toContain("subq-savant-1.4");
  expect(summary).toContain("$0.0780 SubQ API");
  expect(summary).toContain("$0.0852 total");
});

test("SKILLS_V5 bundles all 10 Skills v5 SKILL.md files", () => {
  const names = SKILLS_V5.map(([name]) => name);
  expect(names).toEqual([
    "disposabl-build-app",
    "disposabl-cicd",
    "disposabl-game-studio",
    "disposabl-gtm-growth",
    "disposabl-pricing-monetization",
    "disposabl-product-craft",
    "disposabl-studio",
    "disposabl-taste-brand",
    "disposabl-verify-preview",
    "disposabl-visual-qa",
  ]);
  for (const [, content] of SKILLS_V5) {
    expect(content.length).toBeGreaterThan(1000);
  }
});
