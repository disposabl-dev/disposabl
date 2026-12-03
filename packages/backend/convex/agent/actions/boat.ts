import { Boat, type SandboxRef } from "@boatdev/convex";
import { components } from "../../_generated/api";
import { env, type ActionCtx } from "../../_generated/server";
import { DEFAULT_DEVICE_SNAPSHOT, deviceImageCheck, deviceImageMissingExit, deviceSetupScript } from "../../../boat/devices";
import { DEFAULT_SUBQ_MODEL, DEFAULT_SUBQ_REASONING_EFFORT, normalizeSubqReasoningEffort } from "./subq";

export const boat = new Boat(components.boat);
export const sandboxRef = (userId: string, key = "workspace"): SandboxRef => ({ ownerId: userId, key });
export const getSandbox = (ctx: ActionCtx, ref: SandboxRef) => ctx.runQuery(components.boat.sandboxes.get, ref);

type Prompt = { promptId: string; conversationId: string };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class BoatError extends Error {
  constructor(readonly code?: string) {
    super("Boat request failed.");
  }
}

function required(value: string | undefined) {
  if (!value?.trim()) throw new Error("Coding agent configuration is incomplete.");
  return value.trim();
}

// The published component does not expose environment inspection, prompt speed, or interrupt.
async function request<T>(path: string, body?: object, timeout = 75_000) {
  const response = await fetch(`https://boat.dev/api/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${required(env.BOAT_API_KEY)}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  const result = await response.json().catch(() => null) as (T & { ok?: boolean; code?: string; error?: { code?: string } }) | null;
  if (!result || !response.ok || result.ok === false) throw new BoatError(result?.code ?? result?.error?.code);
  return result;
}

export async function readySandbox(ctx: ActionCtx, ref: SandboxRef, origin: string, extraEnv: Record<string, string> = {}) {
  const environment = env.BOAT_AGENT_ENVIRONMENT?.trim();
  const hasSubqKey = Boolean(env.SUBQ_API_KEY?.trim());

  let options: {
    environment?: string;
    noEnv?: boolean;
    type: "large";
    ttlSeconds: number;
    env: Record<string, string>;
  };

  if (environment) {
    const { environments } = await request<{
      environments: Array<{
        name: string; safeForThirdParties: boolean; proxyAiCredentials?: boolean;
        passAgentsCredentials?: boolean; passGithub?: boolean; passSecrets?: boolean; passSandboxCredentials?: boolean;
      }>;
    }>("/environments");
    const profile = environments.find(item => item.name === environment);
    const proxied = profile?.safeForThirdParties && profile.proxyAiCredentials;
    const unproxied = env.BOAT_AGENT_ALLOW_UNPROXIED === "true" &&
      profile?.safeForThirdParties === false && profile.passAgentsCredentials === true &&
      profile.passGithub === false && profile.passSecrets === false && profile.passSandboxCredentials === false;
    const subqIsolated = hasSubqKey && profile?.safeForThirdParties === true &&
      profile.passGithub === false && profile.passSecrets === false && profile.passSandboxCredentials === false;
    if (!proxied && !unproxied && !subqIsolated) throw new BoatError("unsafe_environment");
    options = {
      environment,
      type: "large" as const,
      ttlSeconds: 1800,
      env: { DISPOSABL_SANDBOX_ORIGIN: origin, ...extraEnv },
    };
  } else if (hasSubqKey) {
    // SubQ uses its own API key written securely to /dev/shm/disposabl/subq.json; no Boat AI env needed.
    options = {
      noEnv: true,
      type: "large" as const,
      ttlSeconds: 1800,
      env: { DISPOSABL_SANDBOX_ORIGIN: origin, ...extraEnv },
    };
  } else {
    throw new Error("Coding agent configuration is incomplete.");
  }

  let sandbox = await getSandbox(ctx, ref);
  const reused = Boolean(sandbox?.sandboxId);
  if (reused) {
    sandbox = await boat.refresh(ctx, ref);
  } else {
    try {
      sandbox = await boat.create(ctx, {
        ...ref,
        options: { ...options, from: DEFAULT_DEVICE_SNAPSHOT, setupScript: deviceSetupScript },
      });
    } catch (error) {
      if (error instanceof Error && /\bBoat API 404 (?:snapshot_not_found|not_found)\b/.test(error.message)) {
        throw new BoatError("device_snapshot_unavailable");
      }
      throw error;
    }
  }
  let resumed = false;
  const deadline = Date.now() + 3 * 60_000;
  while (sandbox && Date.now() < deadline) {
    if (sandbox.sandboxId && ["ready", "idle", "running"].includes(sandbox.state)) {
      const setup = deviceImageCheck(!reused) + (reused || resumed ? deviceSetupScript : "");
      const result = await whenReady(() => boat.exec(ctx, { ...ref, command: setup, timeoutSeconds: 30 }));
      if (result.exitCode === deviceImageMissingExit) throw new BoatError("device_snapshot_unavailable");
      if (result.exitCode !== 0 || result.timedOut || (!reused && sandbox.sandbox?.setupStatus === "failed")) {
        throw new BoatError("device_setup_failed");
      }
      return sandbox.sandboxId;
    }
    if (!resumed && ["stopped", "archived", "error"].includes(sandbox.state)) {
      resumed = true;
      sandbox = await boat.resume(ctx, { ...ref, options });
      continue;
    }
    if (sandbox.state === "cancelled" || sandbox.state === "error") break;
    // Poll Boat directly because the component does not track every transitional state.
    await delay(1_500);
    sandbox = sandbox.sandboxId ? await boat.refresh(ctx, ref) : await getSandbox(ctx, ref);
  }
  throw new Error("Sandbox did not become ready.");
}

async function whenReady<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 5 || !(error instanceof Error) ||
          !/\bBoat API \d+ (sandbox_starting|sandbox_not_ready|sandbox_direct_failed)\b/.test(error.message)) throw error;
      await delay(attempt * 1_000);
    }
  }
}

export function writeFile(ctx: ActionCtx, ref: SandboxRef, path: string, content: string) {
  return whenReady(() => boat.writeFile(ctx, { ...ref, path, content }));
}

export async function command(ctx: ActionCtx, ref: SandboxRef, command: string, timeoutSeconds = 30) {
  const result = await whenReady(() => boat.exec(ctx, { ...ref, command, timeoutSeconds }));
  if (result.exitCode !== 0 || result.timedOut) throw new Error("Sandbox setup command failed.");
}

const path = (id: string) => `/sandboxes/${encodeURIComponent(id)}`;

export async function sandboxHydrating(id: string) {
  const status = await request<{ sandbox?: { hydrated?: boolean } }>(path(id), undefined, 2_000).catch(() => null);
  return status?.sandbox?.hydrated === false;
}

export function runPrompt(id: string, prompt: string, conversationId?: string) {
  return request<Prompt>(path(id) + "/prompt", {
    provider: "codex",
    model: env.BOAT_AGENT_MODEL || "gpt-6.2-sol",
    speed: "ultrafast",
    prompt,
    ...(conversationId ? { conversationId } : { new: true }),
  });
}

export async function interrupt(id: string, conversationId: string) {
  const query = new URLSearchParams({ conversation: conversationId });
  await request(`${path(id)}/interrupt?${query.toString()}`, {});
}

export type SubqPollEvent = {
  id: string;
  timestamp: number;
  type: string;
  data?: { content?: unknown; tools?: Array<{ name?: string; type?: string; result?: { content?: unknown } }> };
};

export type SubqPollResult = {
  done: boolean;
  status: string;
  codexThreadId?: string;
  events: SubqPollEvent[];
  nextCursor: string | null;
};

export async function runSubqPrompt(
  ctx: ActionCtx,
  ref: SandboxRef,
  opts: { runId: string; cwd: string; prompt: string; codexThreadId?: string; useSkills?: boolean },
): Promise<Prompt> {
  if (!/^[a-zA-Z0-9_-]+$/.test(opts.runId)) throw new Error("Malformed SubQ run identifier.");
  const model = env.SUBQ_MODEL?.trim() || DEFAULT_SUBQ_MODEL;
  const reasoningEffort = normalizeSubqReasoningEffort(env.SUBQ_REASONING_EFFORT || DEFAULT_SUBQ_REASONING_EFFORT);
  const inputPath = `/dev/shm/disposabl/runs/${opts.runId}.input.json`;
  // Boat's file API only accepts paths under /tmp and the sandbox home.
  const stagingPath = `/tmp/disposabl-${opts.runId}.input.json`;
  await writeFile(ctx, ref, stagingPath, JSON.stringify({
    runId: opts.runId,
    cwd: opts.cwd,
    prompt: opts.prompt,
    model,
    reasoningEffort,
    useSkills: opts.useSkills,
    ...(opts.codexThreadId ? { codexThreadId: opts.codexThreadId } : {}),
  }));
  await command(ctx, ref, `install -m 600 '${stagingPath}' '${inputPath}' && rm -f '${stagingPath}'`);
  await whenReady(() => boat.spawn(ctx, {
    ...ref,
    cwd: opts.cwd,
    command: `export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/.local/lib/disposabl/subq-runner.mjs" "${inputPath}"`,
  }));
  return { promptId: opts.runId, conversationId: opts.codexThreadId || opts.runId };
}

export async function pollSubqRun(
  ctx: ActionCtx,
  ref: SandboxRef,
  runId: string,
  cursor?: string,
): Promise<SubqPollResult> {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error("Malformed SubQ run identifier.");
  const after = cursor ? Buffer.from(cursor, "base64url").toString() : "";
  const script = `export PATH="$HOME/.local/bin:$PATH"; bun -e '
    import { existsSync, readFileSync } from "node:fs";
    const runId = ${JSON.stringify(runId)};
    const after = ${JSON.stringify(after)};
    const dir = "/dev/shm/disposabl/runs";
    const statePath = dir + "/" + runId + ".state.json";
    const eventsPath = dir + "/" + runId + ".events.jsonl";
    let state = { done: false, status: "starting" };
    if (existsSync(statePath)) {
      try { state = JSON.parse(readFileSync(statePath, "utf8")); } catch {}
    }
    if (!state.done && typeof state.pid === "number") {
      try { process.kill(state.pid, 0); } catch { state.done = true; state.status = state.status === "interrupted" ? "interrupted" : "failed"; }
    }
    let all = [];
    if (existsSync(eventsPath)) {
      const lines = readFileSync(eventsPath, "utf8").split("\\n").filter(Boolean);
      for (const line of lines) {
        try {
          const evt = JSON.parse(line);
          if (evt.timestamp + ":" + evt.id > after) all.push(evt);
        } catch {}
      }
    }
    const page = all.slice(0, 80);
    const hasMore = all.length > page.length;
    const last = page.at(-1);
    const nextCursor = hasMore && last ? Buffer.from(last.timestamp + ":" + last.id).toString("base64url") : null;
    console.log(JSON.stringify({
      done: Boolean(state.done),
      status: String(state.status || "running"),
      codexThreadId: typeof state.codexThreadId === "string" ? state.codexThreadId : undefined,
      events: page,
      nextCursor,
    }));
  '`;
  const res = await whenReady(() => boat.exec(ctx, { ...ref, command: script, timeoutSeconds: 15 }));
  if (res.exitCode !== 0 || !res.stdout.trim()) {
    throw new BoatError("subq_poll_failed");
  }
  return JSON.parse(res.stdout.trim()) as SubqPollResult;
}

export async function interruptSubqRun(ctx: ActionCtx, ref: SandboxRef, runId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) return;
  const script = `export PATH="$HOME/.local/bin:$PATH"; bun -e '
    import { existsSync, readFileSync } from "node:fs";
    const p = "/dev/shm/disposabl/runs/" + ${JSON.stringify(runId)} + ".state.json";
    if (!existsSync(p)) process.exit(0);
    const s = JSON.parse(readFileSync(p, "utf8"));
    if (typeof s.pid === "number") {
      try { process.kill(s.pid, "SIGTERM"); } catch {}
    }
  '`;
  await whenReady(() => boat.exec(ctx, { ...ref, command: script, timeoutSeconds: 10 })).catch(() => {});
}
