export const DEFAULT_SUBQ_MODEL = "subq-savant-1.4";
export const DEFAULT_SUBQ_REASONING_EFFORT = "high";
export const DEFAULT_SUBQ_BASE_URL = "https://api.subq.ai/v1";

// Official SubQ Savant 1.4 pricing (USD per 1M tokens) and Boat large VM rate (USD per hour).
export const SUBQ_SAVANT_PRICING = {
  inputPerMillionUsd: 0.10,
  cachedInputPerMillionUsd: 0.01,
  outputPerMillionUsd: 0.50,
  boatLargePerHourUsd: 0.072,
} as const;

export type SubqReasoningEffort = "low" | "high" | "max";

export type SubqUsageTotals = {
  requests: number;
  failedRequests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  wallMs: number;
  apiMs: number;
  ttftMsP50?: number;
  ttftMsAvg?: number;
};

export type SubqCostBreakdown = {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cacheHitRate: number;
  uncachedInputUsd: number;
  cachedInputUsd: number;
  outputUsd: number;
  apiTotalUsd: number;
  boatComputeUsd: number;
  totalUsd: number;
  outputTokensPerSecond: number;
};

export function normalizeSubqReasoningEffort(value?: string | null): SubqReasoningEffort {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "low" || normalized === "none" || normalized === "minimal") return "low";
  if (normalized === "max" || normalized === "xhigh") return "max";
  return "high";
}

export function sanitizeSubqRequestBody(pathname: string, payload: Record<string, unknown>, defaultEffort: SubqReasoningEffort = "high"): Record<string, unknown> {
  const next: Record<string, unknown> = { ...payload };
  delete next.service_tier;

  if (pathname.endsWith("/chat/completions")) {
    if ("temperature" in next && next.temperature !== 1) delete next.temperature;
    if ("reasoning_effort" in next && typeof next.reasoning_effort === "string") {
      next.reasoning_effort = normalizeSubqReasoningEffort(next.reasoning_effort);
    }
    if (next.stream === true) {
      const existing = typeof next.stream_options === "object" && next.stream_options !== null
        ? (next.stream_options as Record<string, unknown>) : {};
      next.stream_options = { ...existing, include_usage: true };
    }
  } else if (pathname.endsWith("/responses")) {
    if ("temperature" in next && next.temperature !== 1) delete next.temperature;
    if (typeof next.reasoning === "object" && next.reasoning !== null) {
      const reasoning = { ...(next.reasoning as Record<string, unknown>) };
      if (typeof reasoning.effort === "string") {
        reasoning.effort = normalizeSubqReasoningEffort(reasoning.effort);
      } else {
        reasoning.effort = defaultEffort;
      }
      next.reasoning = reasoning;
    }
  }

  return next;
}

export function computeSubqCost(totals: SubqUsageTotals): SubqCostBreakdown {
  const cachedInputTokens = Math.min(totals.cachedInputTokens, totals.inputTokens);
  const uncachedInputTokens = Math.max(0, totals.inputTokens - cachedInputTokens);
  const cacheHitRate = totals.inputTokens > 0 ? cachedInputTokens / totals.inputTokens : 0;
  const uncachedInputUsd = (uncachedInputTokens / 1_000_000) * SUBQ_SAVANT_PRICING.inputPerMillionUsd;
  const cachedInputUsd = (cachedInputTokens / 1_000_000) * SUBQ_SAVANT_PRICING.cachedInputPerMillionUsd;
  const outputUsd = (totals.outputTokens / 1_000_000) * SUBQ_SAVANT_PRICING.outputPerMillionUsd;
  const apiTotalUsd = uncachedInputUsd + cachedInputUsd + outputUsd;
  const boatComputeUsd = (Math.max(0, totals.wallMs) / 3_600_000) * SUBQ_SAVANT_PRICING.boatLargePerHourUsd;
  const totalUsd = apiTotalUsd + boatComputeUsd;
  const outputTokensPerSecond = totals.apiMs > 0 ? totals.outputTokens / (totals.apiMs / 1_000) : 0;

  return {
    uncachedInputTokens,
    cachedInputTokens,
    outputTokens: totals.outputTokens,
    cacheHitRate,
    uncachedInputUsd,
    cachedInputUsd,
    outputUsd,
    apiTotalUsd,
    boatComputeUsd,
    totalUsd,
    outputTokensPerSecond,
  };
}

export function formatSubqTelemetry(model: string, effort: string, totals: SubqUsageTotals): string {
  const cost = computeSubqCost(totals);
  const wallSec = (totals.wallMs / 1_000).toFixed(1);
  const apiSec = (totals.apiMs / 1_000).toFixed(1);
  const ttft = totals.ttftMsP50 !== undefined ? ` · TTFT p50 ${(totals.ttftMsP50 / 1_000).toFixed(2)}s` : "";
  const cachePct = (cost.cacheHitRate * 100).toFixed(1);
  const tokPerSec = cost.outputTokensPerSecond.toFixed(1);
  return [
    "---",
    `**SubQ Telemetry** (\`${model}\`, reasoning \`${effort}\`)`,
    `- **Speed:** ${wallSec}s wall (${apiSec}s API across ${totals.requests} reqs${totals.failedRequests ? `, ${totals.failedRequests} err` : ""}${ttft}) · ${tokPerSec} out tok/s`,
    `- **Tokens:** ${totals.inputTokens.toLocaleString("en-US")} in (${totals.cachedInputTokens.toLocaleString("en-US")} cached, ${cachePct}%) · ${totals.outputTokens.toLocaleString("en-US")} out (${totals.reasoningTokens.toLocaleString("en-US")} reasoning)`,
    `- **Cost:** $${cost.apiTotalUsd.toFixed(4)} SubQ API + $${cost.boatComputeUsd.toFixed(4)} Boat VM = **$${cost.totalUsd.toFixed(4)} total**`,
  ].join("\n");
}

// Self-contained Bun runner installed inside Boat sandboxes at ~/.local/lib/disposabl/subq-runner.mjs.
// Runs Codex CLI against a localhost telemetry/compat proxy targeting https://api.subq.ai/v1.
export const subqRunnerScript = `#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const RUNTIME = "/dev/shm/disposabl";
const RUNS_DIR = RUNTIME + "/runs";
const inputPath = process.argv[2];
if (!inputPath) {
  console.error("Usage: subq-runner.mjs <input.json>");
  process.exit(2);
}

mkdirSync(RUNS_DIR, { recursive: true });
const input = JSON.parse(readFileSync(inputPath, "utf8"));
unlinkSync(inputPath);
const {
  runId,
  cwd,
  prompt,
  model = ${JSON.stringify(DEFAULT_SUBQ_MODEL)},
  reasoningEffort = ${JSON.stringify(DEFAULT_SUBQ_REASONING_EFFORT)},
  useSkills = true,
  codexThreadId: initialThreadId,
} = input;

const eventsPath = RUNS_DIR + "/" + runId + ".events.jsonl";
const statePath = RUNS_DIR + "/" + runId + ".state.json";
const metricsPath = RUNS_DIR + "/" + runId + ".metrics.jsonl";
const stderrPath = RUNS_DIR + "/" + runId + ".stderr.log";

const subqCreds = JSON.parse(readFileSync(RUNTIME + "/subq.json", "utf8"));
const apiKey = String(subqCreds.apiKey || "").trim();
const upstreamBase = String(subqCreds.baseUrl || ${JSON.stringify(DEFAULT_SUBQ_BASE_URL)}).replace(/\\/+$/, "");

if (!apiKey) {
  writeFileSync(statePath, JSON.stringify({
    runId, status: "failed", done: true, error: "SUBQ_API_KEY is not configured.",
    startedAt: Date.now(), finishedAt: Date.now(),
  }));
  process.exit(1);
}

let eventSeq = 0;
function emit(type, data) {
  const evt = {
    id: String(++eventSeq).padStart(8, "0"),
    timestamp: Date.now(),
    type,
    data,
  };
  appendFileSync(eventsPath, JSON.stringify(evt) + "\\n");
}

function normalizeEffort(value) {
  const n = String(value || "").trim().toLowerCase();
  if (n === "low" || n === "none" || n === "minimal") return "low";
  if (n === "max" || n === "xhigh") return "max";
  return "high";
}

function sanitizeBody(pathname, body) {
  const next = { ...body };
  delete next.service_tier;
  if (pathname.endsWith("/chat/completions")) {
    if ("temperature" in next && next.temperature !== 1) delete next.temperature;
    if (typeof next.reasoning_effort === "string") next.reasoning_effort = normalizeEffort(next.reasoning_effort);
    if (next.stream === true) {
      next.stream_options = { ...(typeof next.stream_options === "object" && next.stream_options ? next.stream_options : {}), include_usage: true };
    }
  } else if (pathname.endsWith("/responses")) {
    if ("temperature" in next && next.temperature !== 1) delete next.temperature;
    if (typeof next.reasoning === "object" && next.reasoning) {
      next.reasoning = { ...next.reasoning, effort: normalizeEffort(next.reasoning.effort || reasoningEffort) };
    }
  }
  return next;
}

const requestMetrics = [];
let codexUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
let codexThreadId = initialThreadId || "";
const startedAt = Date.now();

function saveState(patch) {
  const payload = {
    runId,
    pid: process.pid,
    codexThreadId: codexThreadId || undefined,
    model,
    reasoningEffort: normalizeEffort(reasoningEffort),
    startedAt,
    ...patch,
  };
  writeFileSync(statePath, JSON.stringify(payload));
}

function extractUsageFromObject(obj) {
  if (!obj || typeof obj !== "object") return null;
  const u = obj.usage || (obj.response && obj.response.usage);
  if (!u || typeof u !== "object") return null;
  const inputTokens = Number(u.input_tokens ?? u.prompt_tokens ?? 0);
  const cachedInputTokens = Number(
    u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0
  );
  const outputTokens = Number(u.output_tokens ?? u.completion_tokens ?? 0);
  const reasoningTokens = Number(
    u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? 0
  );
  if (inputTokens === 0 && outputTokens === 0) return null;
  return { inputTokens, cachedInputTokens, outputTokens, reasoningTokens };
}

async function inspectResponseStream(stream, meta) {
  const decoder = new TextDecoder();
  let buf = "";
  let firstChunkAt = null;
  let usage = null;
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (firstChunkAt === null && value && value.byteLength > 0) firstChunkAt = Date.now();
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const raw = line.startsWith("data:") ? line.slice(5).trim() : line;
        if (!raw || raw === "[DONE]") continue;
        try {
          const parsed = JSON.parse(raw);
          const found = extractUsageFromObject(parsed);
          if (found) usage = found;
        } catch {}
      }
    }
    const tail = buf.trim();
    if (tail) {
      const raw = tail.startsWith("data:") ? tail.slice(5).trim() : tail;
      if (raw && raw !== "[DONE]") {
        try {
          const parsed = JSON.parse(raw);
          const found = extractUsageFromObject(parsed);
          if (found) usage = found;
        } catch {}
      }
    }
  } catch {}
  const finishedAt = Date.now();
  const record = {
    ...meta,
    firstByteMs: (firstChunkAt ?? finishedAt) - meta.startedAt,
    durationMs: finishedAt - meta.startedAt,
    usage,
  };
  requestMetrics.push(record);
  appendFileSync(metricsPath, JSON.stringify(record) + "\\n");
}

const proxyToken = "subq-local-" + crypto.randomUUID();
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 255,
  maxRequestBodySize: 64 * 1024 * 1024,
  async fetch(req) {
    const reqUrl = new URL(req.url);
    const relPath = reqUrl.pathname.startsWith("/v1/") ? reqUrl.pathname.slice(3) : reqUrl.pathname;
    const targetUrl = upstreamBase + relPath + reqUrl.search;
    const reqStartedAt = Date.now();
    const headers = new Headers();
    for (const [k, v] of req.headers.entries()) {
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "authorization" || lower === "content-length" || lower === "accept-encoding" || lower === "connection") continue;
      headers.set(k, v);
    }
    headers.set("Authorization", "Bearer " + apiKey);

    let bodyToSend = undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const rawText = await req.text();
      if (rawText && (req.headers.get("content-type") || "").includes("application/json")) {
        try {
          const parsed = JSON.parse(rawText);
          bodyToSend = JSON.stringify(sanitizeBody(reqUrl.pathname, parsed));
        } catch {
          bodyToSend = rawText;
        }
      } else {
        bodyToSend = rawText;
      }
    }

    let upstream;
    try {
      upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: bodyToSend,
        redirect: "error",
        signal: AbortSignal.timeout(10 * 60_000),
      });
    } catch (err) {
      const finishedAt = Date.now();
      const record = {
        startedAt: reqStartedAt,
        endpoint: reqUrl.pathname,
        status: 0,
        error: String(err && err.message || err),
        firstByteMs: finishedAt - reqStartedAt,
        durationMs: finishedAt - reqStartedAt,
        usage: null,
      };
      requestMetrics.push(record);
      appendFileSync(metricsPath, JSON.stringify(record) + "\\n");
      return new Response(JSON.stringify({ error: { message: String(err && err.message || err) } }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }

    const respHeaders = new Headers();
    for (const [k, v] of upstream.headers.entries()) {
      const lower = k.toLowerCase();
      if (lower === "content-encoding" || lower === "content-length" || lower === "transfer-encoding") continue;
      respHeaders.set(k, v);
    }

    const meta = { startedAt: reqStartedAt, endpoint: reqUrl.pathname, status: upstream.status };
    if (upstream.body) {
      const [forClient, forMetrics] = upstream.body.tee();
      inspectResponseStream(forMetrics, meta);
      return new Response(forClient, { status: upstream.status, headers: respHeaders });
    }
    const finishedAt = Date.now();
    const record = { ...meta, firstByteMs: finishedAt - reqStartedAt, durationMs: finishedAt - reqStartedAt, usage: null };
    requestMetrics.push(record);
    appendFileSync(metricsPath, JSON.stringify(record) + "\\n");
    return new Response(null, { status: upstream.status, headers: respHeaders });
  },
});

const effort = normalizeEffort(reasoningEffort);
const proxyBaseUrl = "http://127.0.0.1:" + proxy.port + "/v1";
const commonConfig = [
  "-c", 'model_provider="subq"',
  "-c", "model=" + JSON.stringify(model),
  "-c", "model_reasoning_effort=" + JSON.stringify(effort),
  "-c", "model_context_window=4000000",
  "-c", 'model_providers.subq.name="SubQ"',
  "-c", "model_providers.subq.base_url=" + JSON.stringify(proxyBaseUrl),
  "-c", 'model_providers.subq.env_key="SUBQ_PROXY_TOKEN"',
  "-c", 'model_providers.subq.wire_api="responses"',
  "-c", "suppress_unstable_features_warning=true",
  ...(!useSkills ? ["--ignore-user-config", "--disable", "plugins", "--disable", "skill_search", "--enable", "skip_host_skill_discovery", "--enable", "omit_skill_descriptions"] : []),
];

const homeDir = process.env.HOME || "/home/user";
const extraPaths = [
  homeDir + "/.local/bin",
  homeDir + "/.npm-global/bin",
  homeDir + "/.bun/bin",
  "/usr/local/bin",
  "/usr/bin",
];
const searchPath = [...extraPaths, ...(process.env.PATH || "").split(":")].filter(Boolean).join(":");
const codexBin = Bun.which("codex", { PATH: searchPath }) || "/usr/local/bin/codex";
if (!existsSync(codexBin)) {
  const errMsg = "codex binary not found in sandbox PATH (" + searchPath + ")";
  emit("error", { content: errMsg });
  saveState({ status: "failed", done: true, error: errMsg, finishedAt: Date.now() });
  proxy.stop(true);
  process.exit(1);
}
const isolatedCodexHome = RUNTIME + "/codex-without-skills";
if (!useSkills) mkdirSync(isolatedCodexHome, { recursive: true, mode: 0o700 });
const args = initialThreadId
  ? [codexBin, "exec", "resume", ...commonConfig, "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "--json", initialThreadId, "-"]
  : [codexBin, "exec", ...commonConfig, "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "--json", "-"];

saveState({ status: "running", done: false });

const child = Bun.spawn(args, {
  cwd: existsSync(cwd) ? cwd : homeDir,
  stdin: new Blob([prompt]),
  stdout: "pipe",
  stderr: "pipe",
  env: {
    ...process.env,
    SUBQ_PROXY_TOKEN: proxyToken,
    ...(!useSkills ? { CODEX_HOME: isolatedCodexHome } : {}),
    PATH: searchPath,
  },
});

let interrupted = false;
function handleSignal() {
  interrupted = true;
  try { child.kill("SIGINT"); } catch {}
}
process.on("SIGINT", handleSignal);
process.on("SIGTERM", handleSignal);

const stderrPromise = (async () => {
  const text = await new Response(child.stderr).text();
  if (text) writeFileSync(stderrPath, text);
  return text;
})();

const ignoredErrors = /Under-development features enabled|Model metadata for|Configured service tier/i;

const stdoutPromise = (async () => {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === "thread.started" && typeof msg.thread_id === "string") {
        codexThreadId = msg.thread_id;
        saveState({ status: "running", done: false });
      } else if ((msg.type === "item.started" || msg.type === "item.completed") && msg.item) {
        const item = msg.item;
        if (item.type === "command_execution" && typeof item.command === "string") {
          emit("tool", { tools: [{ name: "shell", result: { content: JSON.stringify({ command: item.command }) } }] });
        } else if (item.type === "file_change") {
          emit("tool", { tools: [{ name: "edit", result: { content: "{}" } }] });
        } else if (msg.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
          emit("response", { content: item.text });
        } else if (item.type === "error" && typeof item.message === "string" && !ignoredErrors.test(item.message)) {
          emit("error", { content: item.message });
        }
      } else if (msg.type === "turn.completed" && msg.usage) {
        codexUsage.inputTokens += Number(msg.usage.input_tokens || 0);
        codexUsage.cachedInputTokens += Number(msg.usage.cached_input_tokens || 0);
        codexUsage.outputTokens += Number(msg.usage.output_tokens || 0);
        codexUsage.reasoningTokens += Number(msg.usage.reasoning_output_tokens || 0);
      } else if (msg.type === "error" && typeof msg.message === "string" && !ignoredErrors.test(msg.message)) {
        emit("error", { content: msg.message });
      }
    }
  }
})();

const exitCode = await child.exited;
const [, stderrText] = await Promise.all([stdoutPromise, stderrPromise]);
// Allow final proxy tee readers to flush.
await Bun.sleep(250);
proxy.stop(true);

if (exitCode !== 0 && !interrupted && stderrText && stderrText.trim()) {
  emit("error", { content: stderrText.trim().slice(-1500) });
}

const finishedAt = Date.now();
const wallMs = finishedAt - startedAt;
const apiMs = requestMetrics.reduce((sum, r) => sum + (r.durationMs || 0), 0);
const failedRequests = requestMetrics.filter(r => !r.status || r.status >= 400).length;
const ttfts = requestMetrics.filter(r => r.status >= 200 && r.status < 300).map(r => r.firstByteMs).sort((a, b) => a - b);
const ttftMsP50 = ttfts.length ? ttfts[Math.floor(ttfts.length / 2)] : undefined;
const ttftMsAvg = ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : undefined;

const proxyTotals = requestMetrics.reduce((acc, r) => {
  if (r.usage) {
    acc.inputTokens += r.usage.inputTokens || 0;
    acc.cachedInputTokens += r.usage.cachedInputTokens || 0;
    acc.outputTokens += r.usage.outputTokens || 0;
    acc.reasoningTokens += r.usage.reasoningTokens || 0;
  }
  return acc;
}, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 });

const useProxy = proxyTotals.inputTokens > 0 || proxyTotals.outputTokens > 0;
const totals = {
  requests: requestMetrics.length,
  failedRequests,
  inputTokens: useProxy ? proxyTotals.inputTokens : codexUsage.inputTokens,
  cachedInputTokens: useProxy ? proxyTotals.cachedInputTokens : codexUsage.cachedInputTokens,
  outputTokens: useProxy ? proxyTotals.outputTokens : codexUsage.outputTokens,
  reasoningTokens: useProxy ? proxyTotals.reasoningTokens : codexUsage.reasoningTokens,
  wallMs,
  apiMs,
  ttftMsP50,
  ttftMsAvg,
};

const cached = Math.min(totals.cachedInputTokens, totals.inputTokens);
const uncached = Math.max(0, totals.inputTokens - cached);
const apiUsd = (uncached / 1e6) * 0.10 + (cached / 1e6) * 0.01 + (totals.outputTokens / 1e6) * 0.50;
const boatUsd = (wallMs / 3_600_000) * 0.072;
const totalUsd = apiUsd + boatUsd;
const cachePct = totals.inputTokens > 0 ? ((cached / totals.inputTokens) * 100).toFixed(1) : "0.0";
const tokPerSec = apiMs > 0 ? (totals.outputTokens / (apiMs / 1000)).toFixed(1) : "0.0";
const ttftStr = ttftMsP50 !== undefined ? " · TTFT p50 " + (ttftMsP50 / 1000).toFixed(2) + "s" : "";

const telemetryBlock = [
  "---",
  "**SubQ Telemetry** (\`" + model + "\`, reasoning \`" + effort + "\`)",
  "- **Speed:** " + (wallMs / 1000).toFixed(1) + "s wall (" + (apiMs / 1000).toFixed(1) + "s API across " + totals.requests + " reqs" + (failedRequests ? ", " + failedRequests + " err" : "") + ttftStr + ") · " + tokPerSec + " out tok/s",
  "- **Tokens:** " + totals.inputTokens.toLocaleString("en-US") + " in (" + cached.toLocaleString("en-US") + " cached, " + cachePct + "%) · " + totals.outputTokens.toLocaleString("en-US") + " out (" + totals.reasoningTokens.toLocaleString("en-US") + " reasoning)",
  "- **Cost:** $" + apiUsd.toFixed(4) + " SubQ API + $" + boatUsd.toFixed(4) + " Boat VM = **$" + totalUsd.toFixed(4) + " total**",
].join("\\n");

if (totals.requests > 0 || totals.inputTokens > 0) {
  emit("response", { content: telemetryBlock });
}

saveState({
  status: interrupted ? "interrupted" : exitCode === 0 ? "finished" : "failed",
  done: true,
  exitCode,
  finishedAt,
  metrics: { ...totals, apiUsd, boatUsd, totalUsd },
});
process.exit(exitCode);
`;
