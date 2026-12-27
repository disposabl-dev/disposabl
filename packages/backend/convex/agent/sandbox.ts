"use node";
import type { SandboxRef } from "@boatdev/convex";
import { ConvexError, v } from "convex/values";
import type { FxHostTool, FxToolResult } from "libfx";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../_generated/server";
import { budget, checkCredits, CREDIT, toCredits } from "../billing";
import { verifyConvexToken } from "../lib/convex";
import { detectImageMime, expandSecrets, redactSecrets, trimOutput } from "../lib/core";
import { resolveGithubToken } from "../lib/github";
import {
  cubicleBoxRef,
  cubicleError,
  cubicleTemplateBoxName,
  isIncompatibleMemoryError,
  type CubicleBox,
} from "./cubicleClient";
import {
  boat,
  BOAT_OPTS,
  BROKEN_STATES,
  createTickStarter,
  CUBICLE_RUNNING,
  DISPOSABL_CANVAS_URL,
  ensureBoat,
  ensureCubicle,
  getCubicle,
  getCubicleClient,
  getCubicleConfig,
  isBoatMissing,
  quote,
  READY_STATES,
  SANDBOX_IDLE_SECONDS,
  SANDBOX_SETUP_URL,
  sleep,
  SLOT_MS,
  stopCanvasSandbox,
  stopProvider,
} from "./sandboxCore";
import { getSandboxProvider, SANDBOX_SNAPSHOT, sandboxRefFor, type SandboxProvider } from "./sandboxProvider";
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
  TOOLCHAIN_SYNC_VERSION,
} from "./toolchainSync";

export { detectImageMime, getSandboxProvider, SANDBOX_IDLE_SECONDS, stopCanvasSandbox, type SandboxProvider };
export type SandboxExecResult = { exitCode: number; timedOut: boolean; stdout: string; stderr: string };
export type BashToolInput = { command: string; cwd?: string; timeoutSeconds?: number; pty?: boolean; transport?: "exec" | "ssh" };
export type ViewImageToolInput = { path: string };
export type SandboxFileBridge = {
  prepare: (signal: AbortSignal) => Promise<void>;
  readImage: (path: string, signal: AbortSignal) => Promise<{ resolvedPath: string; mimeType: string; bytes: Uint8Array }>;
  writeFile: (path: string, bytes: Uint8Array, signal: AbortSignal, opts?: { skipCreditCheck?: boolean }) => Promise<{ resolvedPath: string }>;
};
export type ShellOptions = {
  ctx: ActionCtx;
  userId: Id<"users">;
  login: () => Promise<Record<string, string>>;
  isHalted: () => Promise<boolean>;
};

const MAX_VIEW_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BOAT_WRITE_BYTES = 5 * 1024 * 1024;
const SETUP_SHA_FILE = "/var/lib/disposabl/setup.sha";
const GH_CRED_HELPER = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const clampTimeout = (s?: number) => Math.max(5, Math.min(600, Math.floor(s ?? 300)));

const buildEnvFile = (envMap: Record<string, string>) =>
  Object.entries(envMap)
    .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    .map(([k, val]) => `export ${k}=${quote(val)}`)
    .join("\n");

function resolveSandboxPath(rawPath: string, provider: SandboxProvider): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) throw new ConvexError("Invalid image path.");
  const home = provider === "cubicle" ? "/home/cubicle" : "/home/user";
  const expanded = trimmed === "~" ? home : trimmed.startsWith("~/") ? `${home}/${trimmed.slice(2)}` : trimmed;
  return expanded.startsWith("/") ? posix.normalize(expanded) : posix.normalize(`${home}/${expanded}`);
}

const collectSecrets = (session: Record<string, string>) =>
  expandSecrets([
    ...Object.entries(session).filter(([k]) => /(API_KEY|TOKEN)$/.test(k)).map(([, val]) => val),
    env.PARALLEL_API_KEY, env.OPENROUTER_API_KEY, env.PEACH_API_KEY, env.BOAT_API_KEY, env.CUBICLE_API_KEY, env.CUBICLE_SSH_PRIVATE_KEY,
  ]);

function createBoundedOutput(secrets: string[], headLimit = 32_768, tailLimit = 16_384) {
  const overlap = Math.max(0, ...secrets.map((s) => s.length - 1));
  let head = "", tail = "", pending = "", truncated = false;
  const emit = (text: string) => {
    if (!text) return;
    if (!truncated) {
      head += text;
      if (head.length <= headLimit) return;
      truncated = true;
      tail = head.slice(headLimit);
      head = head.slice(0, headLimit);
      if (tail.length > tailLimit) tail = tail.slice(-tailLimit);
    } else {
      tail = (tail + text).slice(-tailLimit);
    }
  };
  return {
    push(chunk: string) {
      pending += chunk;
      if (pending.length <= overlap) return;
      pending = redactSecrets(pending, secrets, true);
      const cut = Math.max(0, pending.length - overlap);
      emit(pending.slice(0, cut));
      pending = pending.slice(cut);
    },
    read() {
      emit(redactSecrets(pending, secrets, true));
      pending = "";
      return truncated ? `${head}\n…[truncated]…\n${tail}` : head;
    },
  };
}

function wrapShellCommand(command: string, opts: { cwd?: string; pty?: boolean }): string {
  const full = [
    `[ -x /opt/disposabl/bin/one ] && export ONE_CLI_PREFIX=/opt/disposabl`,
    `export PATH="/opt/disposabl/bin:$HOME/.revyl/bin:$HOME/.bun/bin:$HOME/.local/bin:$PATH"`,
    opts.cwd?.trim() ? `cd -- ${quote(opts.cwd.trim())} || exit $?` : "",
    command,
  ].filter(Boolean).join("\n");
  if (!opts.pty) return full;
  const b64 = Buffer.from(full, "utf8").toString("base64");
  return `T=$(mktemp /tmp/.dsp-pty.XXXXXX) && trap 'rm -f "$T"' EXIT && printf '%s' '${b64}' | base64 -d > "$T" && if command -v script >/dev/null 2>&1; then script -qefc "bash '$T'" /dev/null; else python3 -c 'import pty,sys; sys.exit(pty.spawn(["bash", sys.argv[1]]))' "$T"; fi`;
}

export async function prepareTurn(ctx: ActionCtx, userId: Id<"users">) {
  await checkCredits(ctx, userId);
  const saved = await ctx.runQuery(internal.connections.internal.getAccountRow, { userId });
  const github = saved?.github;
  if (!github) throw new ConvexError("Connect GitHub to continue.");
  const gh = await resolveGithubToken(userId, github, async (tokens) => {
    await ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: github.installationId, ...tokens });
  }).catch(() => null);
  if (!gh) throw new ConvexError("Reconnect GitHub to continue.");
  if (!saved.convex) throw new ConvexError("Connect Convex to continue.");
  const cxRes = await verifyConvexToken(userId, saved.convex).catch(() => null);
  if (!cxRes?.ok) throw new ConvexError("Reconnect Convex to continue.");
  const cx = cxRes.data;

  return async (): Promise<Record<string, string>> => {
    const key = await ctx.runAction(internal.platformKeys.issueSandboxKey, { userId });
    await ctx.scheduler.runAfter(3_600_000, internal.platformKeys.revokeSandboxKey, { userId, grantId: key.id });
    return {
      DISPOSABL_API_KEY: key.apiKey, DISPOSABL_API_ORIGIN: key.origin,
      GH_TOKEN: gh, GITHUB_TOKEN: gh, CONVEX_OVERRIDE_ACCESS_TOKEN: cx, CONVEX_ACCESS_TOKEN: cx,
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: GH_CRED_HELPER,
      PEACH_AGENT: "1",
    };
  };
}

async function runViaSsh(opts: {
  sshHost: string; sshUser: string; sshHostKey?: string; command: string; timeoutSeconds: number; signal: AbortSignal; secrets: string[];
}): Promise<SandboxExecResult> {
  const rawKey = env.CUBICLE_SSH_PRIVATE_KEY?.trim();
  if (!rawKey) throw new ConvexError("CUBICLE_SSH_PRIVATE_KEY is not configured.");
  if (!opts.sshHostKey?.trim()) throw new ConvexError("Missing Cubicle SSH host key.");
  const dir = mkdtempSync(join(tmpdir(), "dsp-ssh-"));
  const keyPath = join(dir, "id_ed25519");
  const knownHostsPath = join(dir, "known_hosts");
  try {
    writeFileSync(keyPath, `${rawKey.replace(/\r\n/g, "\n")}\n`, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    writeFileSync(knownHostsPath, `${opts.sshHost} ${opts.sshHostKey.trim()}\n`, { mode: 0o600 });
    const args = ["-T", "-i", keyPath, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${knownHostsPath}`, `${opts.sshUser}@${opts.sshHost}`, "bash", "-s"];
    return await new Promise<SandboxExecResult>((resolve) => {
      const stdout = createBoundedOutput(opts.secrets), stderr = createBoundedOutput(opts.secrets);
      let timedOut = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"] });
      child.stdin.on("error", () => child.kill());
      child.stdin.end(`${opts.command}\n`);
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, opts.timeoutSeconds * 1000);
      const onAbort = () => { child.kill("SIGTERM"); killTimer = setTimeout(() => child.kill("SIGKILL"), 2_000); };
      opts.signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (d: Buffer) => stdout.push(d.toString("utf8")));
      child.stderr.on("data", (d: Buffer) => stderr.push(d.toString("utf8")));
      const done = (exitCode: number, err?: string) => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        opts.signal.removeEventListener("abort", onAbort);
        resolve({ exitCode, timedOut, stdout: stdout.read(), stderr: err ?? stderr.read() });
      };
      child.on("close", (code) => done(code ?? (timedOut ? 124 : 1)));
      child.on("error", (err) => done(1, err.message));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createSessionManager({ ctx, userId, login, isHalted }: ShellOptions) {
  const ref = sandboxRefFor(userId);
  const provider = getSandboxProvider();
  async function prepare() {
    const tickStarter = createTickStarter(ctx, userId, provider);
    let box: CubicleBox | null = null;
    try {
      box = provider === "cubicle" ? await ensureCubicle(ref, isHalted, tickStarter.onStarting) : null;
      if (!box) {
        const b = await ensureBoat(ctx, ref, isHalted, tickStarter.onStarting);
        if (!b.ready) throw new ConvexError("Sandbox startup cancelled.");
        await b.peachReady;
      }
      if (await isHalted()) throw new ConvexError("Sandbox startup cancelled.");
      return { box, env: await login() };
    } catch (err) {
      session = undefined;
      if (tickStarter.hasStarted()) await stopProvider(ctx, ref, provider, box).catch(() => {});
      throw err;
    }
  }
  let session: ReturnType<typeof prepare> | undefined;
  const guardHalted = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (await isHalted()) throw new ConvexError("Stopped before tool started.");
  };
  const guard = async (signal: AbortSignal) => { await guardHalted(signal); await checkCredits(ctx, userId); };
  return { ref, provider, guardHalted, guard, ensure: () => (session ??= prepare()) };
}

async function execSessionCommand(
  ctx: ActionCtx, ref: SandboxRef, provider: SandboxProvider, box: CubicleBox | null,
  sessionEnv: Record<string, string>, input: BashToolInput, signal: AbortSignal,
) {
  const timeoutSeconds = clampTimeout(input.timeoutSeconds);
  const wrapped = wrapShellCommand(input.command, input);
  const secrets = collectSecrets(sessionEnv);
  let result: SandboxExecResult;
  if (box) {
    if (input.transport === "ssh") {
      if (!box.ssh.host) throw new ConvexError("SSH is not enabled for this box.");
      result = await runViaSsh({
        sshHost: box.ssh.host, sshUser: box.ssh.user, sshHostKey: box.ssh.hostKey ?? undefined,
        timeoutSeconds, signal, secrets, command: `${buildEnvFile(sessionEnv)}\n${wrapped}`,
      });
    } else {
      // Stage credentials in tmpfs via /files rather than execCommand's `env` payload (Cubicle retains command history).
      const client = getCubicleClient();
      const envFile = `/dev/shm/.dsp-env-${crypto.randomUUID().slice(0, 12)}.sh`;
      await client.writeFile(box.id, envFile, `${buildEnvFile(sessionEnv)}\n`, "utf8");
      const cmd = `chmod 0600 ${quote(envFile)} && trap 'rm -f ${quote(envFile)}' EXIT && source ${quote(envFile)} && rm -f ${quote(envFile)}\n${wrapped}`;
      try {
        result = await client.execCommand(box.id, { argv: ["bash", "-lc", cmd], timeoutSeconds, signal });
      } catch (err) {
        await client.execCommand(box.id, { argv: ["rm", "-f", envFile], timeoutSeconds: 10 }).catch(() => {});
        throw err;
      }
    }
  } else {
    await boat.update(ctx, { ...ref, ttlSeconds: BOAT_OPTS.ttlSeconds }).catch(() => {});
    const r = await boat.exec(ctx, { ...ref, env: sessionEnv, command: wrapped, timeoutSeconds });
    result = { exitCode: r.exitCode ?? (r.timedOut ? 124 : 1), timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr };
  }
  const clean = (text: string) => trimOutput(redactSecrets(text, secrets, true));
  return { provider, exitCode: result.exitCode, timedOut: result.timedOut, stdout: clean(result.stdout), stderr: clean(result.stderr) };
}

export const tick = internalAction({
  args: {
    userId: v.id("users"), provider: v.union(v.literal("boat"), v.literal("cubicle")),
    slot: v.number(), sinceMs: v.optional(v.number()), sessionId: v.optional(v.string()), retry: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<void> => {
    const { userId, provider, slot, sinceMs, sessionId, retry = false } = args;
    const ref = sandboxRefFor(userId);
    const reschedule = () => ctx.scheduler.runAfter(60_000, internal.agent.sandbox.tick, { ...args, retry: true });

    let running: boolean;
    let minutes: number;
    let nextSinceMs: number | undefined;
    try {
      if (provider === "cubicle") {
        const box = await getCubicle(ref);
        if (!box || box.state === "paused" || box.state === "failed") { await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }); return; }
        if (box.state !== "running") { await reschedule(); return; }
        if (!sessionId || box.labels.session !== sessionId) return;
        const startMs = sinceMs ?? (slot - 1) * SLOT_MS;
        const endMs = Math.max(startMs + 60_000, slot * SLOT_MS);
        running = true;
        minutes = Math.max(0, (endMs - startMs) / 60_000);
        nextSinceMs = endMs;
      } else {
        const existing = await ctx.runQuery(components.boat.sandboxes.get, ref);
        if (!existing) { await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }); return; }
        if (!existing.sandboxId) {
          if (existing.state === "creating") await reschedule();
          else await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
          return;
        }
        try {
          const usage = await boat.usage(ctx, { ...ref, since: new Date((slot - 1) * SLOT_MS).toISOString(), until: new Date(slot * SLOT_MS).toISOString() });
          running = usage.running;
          minutes = Math.max(0, usage.seconds) / 60;
        } catch (err) {
          if (isBoatMissing(err)) { await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }); return; }
          throw err;
        }
      }
    } catch { await reschedule(); return; }

    try {
      let outOfCredits = false;
      let checkedBalance = false;
      if (minutes > 0) {
        const costNanos = Math.max(1, Math.round(minutes * CREDIT));
        const key = sessionId ? `sandbox-${sessionId}-${slot}` : `sandbox-${slot}`;
        const admission = await budget.begin(ctx, {
          userId, model: `${provider}/sandbox-compute`, action: "agent.v2.sandbox",
          tags: [{ dimension: "kind", value: "compute" }], estimatedCostNanos: costNanos, idempotencyKey: `v2:${userId}:${key}`,
        });
        if (admission.allowed && admission.reused && !retry) return;
        if (!admission.allowed) {
          outOfCredits = true;
        } else {
          await budget.settle(ctx, { requestId: admission.requestId, costNanos });
          const deducted = await ctx.runAction(internal.payments.deductCredits, {
            userId, credits: toCredits(costNanos), idempotencyKey: `v2:${userId}:${key}`, properties: { kind: "compute" },
          });
          if (deducted.enabled && deducted.balance !== null) { checkedBalance = true; if (deducted.balance <= 0) outOfCredits = true; }
        }
      }
      if (!running) { await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }); return; }
      if (!outOfCredits && !checkedBalance) {
        const balance = await ctx.runAction(internal.payments.checkCredits, { userId, required: 1e-6 });
        if (balance.enabled && !balance.allowed && balance.balance <= 0) outOfCredits = true;
      }
      if (outOfCredits) {
        await ctx.scheduler.runAfter(0, internal.agent.sandbox.stop, { userId, provider, ...(sessionId ? { sessionId } : {}), reason: "out_of_credits" });
      } else {
        const nextSlot = slot + 1;
        await ctx.scheduler.runAfter(Math.max(60_000, nextSlot * SLOT_MS - Date.now()), internal.agent.sandbox.tick, {
          userId, provider, slot: nextSlot, ...(sessionId ? { sinceMs: nextSinceMs, sessionId } : {}),
        });
      }
    } catch { await reschedule(); }
  },
});

export const stop = internalAction({
  args: { userId: v.id("users"), provider: v.union(v.literal("boat"), v.literal("cubicle")), sessionId: v.optional(v.string()), reason: v.optional(v.literal("out_of_credits")) },
  handler: async (ctx, args): Promise<void> => {
    try {
      if (args.reason === "out_of_credits") {
        const balance = await ctx.runAction(internal.payments.checkCredits, { userId: args.userId, required: 1e-6 });
        if (!balance.enabled || balance.allowed || balance.balance > 0) {
          const now = Date.now();
          const nextSlot = Math.floor(now / SLOT_MS) + 1;
          await ctx.scheduler.runAfter(Math.max(60_000, nextSlot * SLOT_MS - now), internal.agent.sandbox.tick, {
            userId: args.userId, provider: args.provider, slot: nextSlot, ...(args.sessionId ? { sinceMs: now, sessionId: args.sessionId } : {}),
          });
          return;
        }
      }
      if (await stopProvider(ctx, sandboxRefFor(args.userId), args.provider, undefined, args.sessionId)) {
        await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId: args.userId });
      }
    } catch {
      await ctx.scheduler.runAfter(60_000, internal.agent.sandbox.stop, args);
    }
  },
});

// --- Sandbox Template Refresh (6h Cron, Gated on Active Provider) ---

export const TEMPLATE_PEACH_KEY_FILE = "/tmp/.peach-template.key";
const TEMPLATE_PROBE_CMD = [
  `echo "ONE=$(command -v one >/dev/null 2>&1 && one version 2>/dev/null || echo none)"`,
  `echo "PEACH=$(command -v peach >/dev/null 2>&1 && peach --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || echo none)"`,
  `PW_PATH="$(find /home/cubicle/.peach/playwright-core /home/user/.peach/playwright-core -maxdepth 4 -path '*/node_modules/playwright-core/package.json' 2>/dev/null | head -n 1 || true)"`,
  `echo "PW=\${PW_PATH:-none}"`,
  `echo "SYNC=$(grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null && echo ok || echo missing)"`,
  `echo "SETUP_SHA=$(cat '${SETUP_SHA_FILE}' 2>/dev/null || echo none)"`,
].join("\n");

export const TEMPLATE_SCRUB_CMD = [
  `sudo systemctl stop disposabl-canvas.service peach-canvas.service peach-bridge.service 2>/dev/null || true`,
  `sudo rm -f /tmp/setup-disposabl-sandbox.sh /tmp/disposabl-canvas.ts /tmp/peach-canvas.ts /tmp/disposabl-toolchain-sync '${TEMPLATE_PEACH_KEY_FILE}' '${TOOLCHAIN_SYNC_KEY_FILE}' /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh /dev/shm/.peach-init.key /dev/shm/.peach-template.key /tmp/disposabl-toolchain-sync.log /run/peachd/daemon.json`,
].join("\n");

function parseProbe(output: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

const extractTemplateVersions = (probe: Record<string, string>) => ({
  oneVersion: probe.ONE?.match(/v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/)?.[1] ?? "none",
  peachCli: probe.PEACH?.match(/peach\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i)?.[1] ?? "none",
  peachRuntime: probe.PEACH?.match(/runtime\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i)?.[1] ?? "none",
});

const probeNeedsFullSetup = (probe: Record<string, string>, setupSha: string) =>
  probe.SETUP_SHA !== setupSha || !probe.PW || probe.PW === "none" || probe.ONE === "none" || probe.PEACH === "none";

async function fetchSetupAssets() {
  const load = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
    return res.text();
  };
  const [setupScript, canvasScript] = await Promise.all([load(SANDBOX_SETUP_URL), load(DISPOSABL_CANVAS_URL)]);
  const setupSha = createHash("sha256").update(setupScript).update("\0").update(canvasScript).digest("hex").slice(0, 16);
  return { setupScript, canvasScript, setupSha };
}

export function buildTemplateSyncCommand(opts: { user: "user" | "cubicle"; needsFullSetup: boolean; setupSha: string; hasPeachKey: boolean }) {
  return [
    "set -euo pipefail",
    `cleanup() { ${TEMPLATE_SCRUB_CMD.replace(/\n/g, "; ")}; }`,
    "trap cleanup EXIT",
    "chmod 0755 /tmp/disposabl-toolchain-sync",
    ...(opts.hasPeachKey
      ? [
          `chmod 0600 '${TEMPLATE_PEACH_KEY_FILE}'`,
          `if [ -r '${TEMPLATE_PEACH_KEY_FILE}' ]; then sudo sh -c 'umask 077 && cat "$1" > "$2" && chmod 0600 "$2" && rm -f "$1"' _ '${TEMPLATE_PEACH_KEY_FILE}' '${TOOLCHAIN_SYNC_KEY_FILE}'; fi`,
        ]
      : []),
    ...(opts.needsFullSetup
      ? [
          "chmod 0755 /tmp/setup-disposabl-sandbox.sh",
          `sudo env SANDBOX_USER=${opts.user} DISPOSABL_CANVAS_SRC=/tmp/disposabl-canvas.ts bash /tmp/setup-disposabl-sandbox.sh`,
        ]
      : []),
    `sudo install -m 0755 -o root -g root /tmp/disposabl-toolchain-sync '${TOOLCHAIN_SYNC_PATH}'`,
    `sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`,
    `sudo mkdir -p /var/lib/disposabl && printf '%s\\n' '${opts.setupSha}' | sudo tee '${SETUP_SHA_FILE}' >/dev/null`,
  ].join("\n");
}

type BoatTemplateRow = { state: string; lastError?: string };
type TemplateRefreshResult<P extends SandboxProvider> = {
  provider: P; skipped?: boolean; reason?: string; updated?: boolean; firstSetup?: boolean;
  oneVersion?: string; peachCli?: string; peachRuntime?: string; setupSha?: string;
};

export async function waitForBoatTemplateReady<T extends BoatTemplateRow>(
  initial: T, poll: () => Promise<T | null>,
  opts?: { timeoutMs?: number; initialDelayMs?: number; maxDelayMs?: number; sleepFn?: (ms: number) => Promise<void> },
): Promise<T> {
  const wait = opts?.sleepFn ?? sleep;
  let row = initial;
  for (let delay = opts?.initialDelayMs ?? 250, deadline = Date.now() + (opts?.timeoutMs ?? 180_000); !READY_STATES.has(row.state); ) {
    if (BROKEN_STATES.has(row.state)) throw new Error(`Boat template sandbox entered ${row.state}: ${row.lastError ?? ""}`);
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat template sandbox");
    await wait(delay);
    delay = Math.min(opts?.maxDelayMs ?? 2_000, delay * 2);
    const next = await poll();
    if (!next) throw new Error("Boat template sandbox disappeared");
    row = next;
  }
  return row;
}

async function execBoatOrThrow(ctx: ActionCtx, ref: SandboxRef, command: string, timeoutSeconds: number) {
  const res = await boat.exec(ctx, { ...ref, command, timeoutSeconds });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(`Boat template command failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-800)}`);
  }
  return res.stdout.trim();
}

export const finishBoatTemplateSnapshot = internalAction({
  args: { refKey: v.string(), startedAt: v.number() },
  handler: async (ctx, { refKey, startedAt }): Promise<{ status: string }> => {
    const ref: SandboxRef = { ownerId: "system", key: refKey };
    let stillSaving = false;
    try {
      const sliceDeadline = Date.now() + 240_000;
      const maxDeadline = startedAt + 900_000;
      for (;;) {
        const snap = await boat.getSnapshot(ctx, { name: SANDBOX_SNAPSHOT });
        if (snap.status === "ready") return { status: "ready" };
        if (snap.status === "failed") throw new Error(`Boat snapshot ${SANDBOX_SNAPSHOT} failed: ${snap.error ?? "unknown error"}`);
        if (Date.now() >= maxDeadline) throw new Error(`Timed out waiting for Boat snapshot ${SANDBOX_SNAPSHOT}`);
        if (Date.now() >= sliceDeadline) {
          stillSaving = true;
          await ctx.scheduler.runAfter(5_000, internal.agent.sandbox.finishBoatTemplateSnapshot, { refKey, startedAt });
          return { status: "saving" };
        }
        await sleep(5_000);
      }
    } finally {
      if (!stillSaving) await boat.destroy(ctx, ref).catch(() => {});
    }
  },
});

export const refreshBoatTemplate = internalAction({
  args: { force: v.optional(v.boolean()) },
  handler: async (ctx, { force = false }): Promise<TemplateRefreshResult<"boat">> => {
    if (!force && getSandboxProvider() !== "boat") return { provider: "boat", skipped: true, reason: `active provider is ${getSandboxProvider()}` };
    if (!env.BOAT_API_KEY.trim()) return { provider: "boat", skipped: true, reason: "BOAT_API_KEY not configured" };
    let hasSnapshot = false;
    try {
      const snap = await boat.getSnapshot(ctx, { name: SANDBOX_SNAPSHOT });
      if (snap.status === "saving") return { provider: "boat", skipped: true, reason: "snapshot_already_saving" };
      hasSnapshot = snap.status === "ready";
    } catch (err) {
      if (!isBoatMissing(err)) throw err;
    }

    const { setupScript, canvasScript, setupSha } = await fetchSetupAssets();
    const ref: SandboxRef = { ownerId: "system", key: `template-sync:${SANDBOX_SNAPSHOT}:${crypto.randomUUID().slice(0, 8)}` };
    let handedOff = false;
    try {
      const initial = await boat.create(ctx, {
        ...ref,
        options: { type: "default", noEnv: true, ttlSeconds: 1800, ...(hasSnapshot ? { from: SANDBOX_SNAPSHOT } : {}) },
      });
      await waitForBoatTemplateReady(initial, () => ctx.runQuery(components.boat.sandboxes.get, ref));

      const beforeRaw = await execBoatOrThrow(ctx, ref, TEMPLATE_PROBE_CMD, 60);
      const needsFullSetup = !hasSnapshot || force || probeNeedsFullSetup(parseProbe(beforeRaw), setupSha);

      await boat.writeFile(ctx, { ...ref, path: "/tmp/disposabl-toolchain-sync", content: SANDBOX_TOOLCHAIN_SYNC_SCRIPT, encoding: "utf8" });
      if (needsFullSetup) {
        await Promise.all([
          boat.writeFile(ctx, { ...ref, path: "/tmp/setup-disposabl-sandbox.sh", content: setupScript, encoding: "utf8" }),
          boat.writeFile(ctx, { ...ref, path: "/tmp/disposabl-canvas.ts", content: canvasScript, encoding: "utf8" }),
        ]);
      }
      const peachKey = env.PEACH_API_KEY?.trim() || "";
      if (peachKey) await boat.writeFile(ctx, { ...ref, path: TEMPLATE_PEACH_KEY_FILE, content: peachKey, encoding: "utf8" });

      await execBoatOrThrow(ctx, ref, buildTemplateSyncCommand({ user: "user", needsFullSetup, setupSha, hasPeachKey: Boolean(peachKey) }), 300);
      const afterRaw = await execBoatOrThrow(ctx, ref, TEMPLATE_PROBE_CMD, 60);
      const versions = extractTemplateVersions(parseProbe(afterRaw));
      if (!force && hasSnapshot && beforeRaw === afterRaw) {
        return { provider: "boat", updated: false, firstSetup: false, ...versions, setupSha };
      }
      await boat.saveSnapshot(ctx, { ...ref, name: SANDBOX_SNAPSHOT });
      await ctx.scheduler.runAfter(5_000, internal.agent.sandbox.finishBoatTemplateSnapshot, { refKey: ref.key, startedAt: Date.now() });
      handedOff = true;
      return { provider: "boat", updated: true, firstSetup: !hasSnapshot, ...versions, setupSha };
    } finally {
      if (!handedOff) await boat.destroy(ctx, ref).catch(() => {});
    }
  },
});

export const cleanupCubicleTemplate = internalAction({
  args: { boxId: v.string(), deleteBox: v.boolean(), attempt: v.optional(v.number()) },
  handler: async (ctx, { boxId, deleteBox, attempt = 0 }): Promise<void> => {
    if (!env.CUBICLE_API_KEY?.trim()) return;
    const client = getCubicleClient();
    try {
      const box = await client.getBox(boxId);
      if (!box) return;
      if (deleteBox && !box.labels.setup_sha) { await client.deleteBox(box.id, { wait: true }); return; }
      if (box.state === "paused") return;
      const scrub = await client.execCommand(box.id, { argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD], timeoutSeconds: 30 });
      if (scrub.exitCode !== 0 || scrub.timedOut) throw new Error(`Cubicle template scrub failed (exit=${scrub.exitCode}, timedOut=${scrub.timedOut})`);
      await client.pauseBox(box.id, { includeMemory: false, wait: true });
    } catch {
      if (attempt < 10) {
        await ctx.scheduler.runAfter(Math.min(300_000, 30_000 * (attempt + 1)), internal.agent.sandbox.cleanupCubicleTemplate, {
          boxId, deleteBox, attempt: attempt + 1,
        });
      }
    }
  },
});

export const refreshCubicleTemplate = internalAction({
  args: { force: v.optional(v.boolean()) },
  handler: async (ctx, { force = false }): Promise<TemplateRefreshResult<"cubicle">> => {
    if (!force && getSandboxProvider() !== "cubicle") return { provider: "cubicle", skipped: true, reason: `active provider is ${getSandboxProvider()}` };
    if (!env.CUBICLE_API_KEY?.trim()) return { provider: "cubicle", skipped: true, reason: "CUBICLE_API_KEY not configured" };
    const { setupScript, canvasScript, setupSha } = await fetchSetupAssets();
    const client = getCubicleClient();
    const envName = SANDBOX_SNAPSHOT.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    const templateBoxName = cubicleTemplateBoxName(envName);
    let box = await client.getBox(cubicleBoxRef(templateBoxName, env.CUBICLE_ORG));
    const isNew = !box;
    let wasMemorySaved = false;
    if (!box) {
      box = await client.createBox({
        name: templateBoxName, ...getCubicleConfig(), pauseOnIdleSeconds: 1800,
        labels: { app: "disposabl", role: "template", template: envName }, wait: true,
      });
    } else {
      if (!force && box.state === "running") return { provider: "cubicle", skipped: true, reason: "already_running" };
      wasMemorySaved = Boolean(box.memorySaved);
      if (box.state === "paused" || box.state === "failed") {
        try { box = await client.startBox(box.id, { wait: true }); } catch (err) {
          if (!isIncompatibleMemoryError(err)) throw err;
          await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => {});
          wasMemorySaved = false;
          box = await client.startBox(box.id, { wait: true });
        }
      }
    }

    const boxId = box.id;
    const safetyJobId = await ctx.scheduler.runAfter(26 * 60_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: isNew });
    let safeForMemoryPause = false;
    let keyWritten = false;
    let pauseFailed = false;
    let outcome: TemplateRefreshResult<"cubicle"> | undefined;
    try {
      if (box.state !== "running") {
        const ready = await client.waitForBoxState(boxId, CUBICLE_RUNNING, { timeoutMs: 120_000 });
        if (!ready || ready.state !== "running") throw new Error(`Cubicle template ${templateBoxName} failed to start (${ready?.state ?? "missing"}).`);
        box = ready;
      }
      const snapshots = await client.listSnapshots({ limit: 100 }).catch(() => []);
      await Promise.all(
        snapshots
          .filter((s) => s.state !== "pending" && (s.name === envName || s.box?.name === templateBoxName || s.box?.id === boxId))
          .map((s) => client.deleteSnapshot(s.id).catch(() => {})),
      );
      const exec = async (cmd: string, timeoutSeconds: number) => {
        const res = await client.execCommand(boxId, { argv: ["bash", "-lc", cmd], timeoutSeconds });
        if (res.exitCode !== 0 || res.timedOut) throw new Error(`Cubicle template command failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-800)}`);
        return res.stdout.trim();
      };

      const beforeRaw = await exec(TEMPLATE_PROBE_CMD, 60);
      const needsFullSetup = isNew || force || box.labels.setup_sha !== setupSha || probeNeedsFullSetup(parseProbe(beforeRaw), setupSha);
      await client.writeFile(boxId, "/tmp/disposabl-toolchain-sync", SANDBOX_TOOLCHAIN_SYNC_SCRIPT, "utf8");
      if (needsFullSetup) {
        await Promise.all([
          client.writeFile(boxId, "/tmp/setup-disposabl-sandbox.sh", setupScript, "utf8"),
          client.writeFile(boxId, "/tmp/disposabl-canvas.ts", canvasScript, "utf8"),
        ]);
      }
      const peachKey = env.PEACH_API_KEY?.trim() || "";
      if (peachKey) { keyWritten = true; await client.writeFile(boxId, TEMPLATE_PEACH_KEY_FILE, peachKey, "utf8"); }
      await exec(buildTemplateSyncCommand({ user: "cubicle", needsFullSetup, setupSha, hasPeachKey: Boolean(peachKey) }), 300);
      safeForMemoryPause = true;

      const afterRaw = await exec(TEMPLATE_PROBE_CMD, 60);
      const versions = extractTemplateVersions(parseProbe(afterRaw));
      const unchanged =
        !force && !isNew && beforeRaw === afterRaw && wasMemorySaved &&
        box.labels.setup_sha === setupSha && box.labels.one_version === versions.oneVersion &&
        box.labels.peach_cli === versions.peachCli && box.labels.peach_runtime === versions.peachRuntime &&
        box.labels.sync_version === TOOLCHAIN_SYNC_VERSION;
      if (!unchanged) {
        await client.updateBox(boxId, {
          labels: {
            app: "disposabl", role: "template", template: envName, snapshot: null,
            one_version: versions.oneVersion, peach_cli: versions.peachCli, peach_runtime: versions.peachRuntime,
            sync_version: TOOLCHAIN_SYNC_VERSION, setup_sha: setupSha,
          },
        });
      }
      outcome = { provider: "cubicle", updated: !unchanged, firstSetup: isNew, ...versions, setupSha };
    } finally {
      if (isNew && !safeForMemoryPause) {
        const deleted = await client.deleteBox(boxId, { wait: true }).then(() => true, () => false);
        if (!deleted) await ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: true });
      } else {
        const scrubOk = safeForMemoryPause
          ? true
          : await client.execCommand(boxId, { argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD], timeoutSeconds: 30 }).then((r) => r.exitCode === 0 && !r.timedOut, () => false);
        if (keyWritten && !scrubOk) {
          await ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: false });
          pauseFailed = true;
        } else {
          let paused = await client.pauseBox(boxId, { includeMemory: safeForMemoryPause, wait: true }).catch(() => null);
          if (!paused && safeForMemoryPause) paused = await client.pauseBox(boxId, { includeMemory: false, wait: true }).catch(() => null);
          if (!paused) {
            await ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: false });
            pauseFailed = true;
          }
        }
      }
      await ctx.runMutation(internal.billing.cancelDelivery, { jobId: safetyJobId }).catch(() => {});
    }
    if (pauseFailed) throw new Error(`Failed to pause Cubicle template Box ${templateBoxName}; scheduled cleanup retry.`);
    return outcome;
  },
});

export const purgeUserSandboxes = internalAction({
  args: { userId: v.id("users"), attempt: v.optional(v.number()) },
  handler: async (ctx, { userId, attempt = 0 }): Promise<void> => {
    const refs: SandboxRef[] = [sandboxRefFor(userId), { ownerId: userId, key: `v2:${userId}:${SANDBOX_SNAPSHOT}` }];
    let failed = false;
    for (const ref of refs) {
      if (env.BOAT_API_KEY.trim()) {
        try { await boat.destroy(ctx, ref); } catch (err) { if (!isBoatMissing(err)) failed = true; }
      }
      if (env.CUBICLE_API_KEY?.trim()) {
        try {
          const box = await getCubicle(ref);
          if (box) await getCubicleClient().deleteBox(box.id, { wait: false });
        } catch (err) {
          const c = cubicleError(err);
          if (!c || (c.status !== 404 && c.status !== 410)) failed = true;
        }
      }
    }
    if (failed && attempt < 10) {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 30_000 * 2 ** attempt), internal.agent.sandbox.purgeUserSandboxes, { userId, attempt: attempt + 1 });
    }
  },
});

export const stopIfIdle = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<void> => {
    await stopCanvasSandbox(ctx, userId, { auto: true }).catch(() => {});
  },
});

export function createSandboxRuntime(options: ShellOptions): {
  tools: [FxHostTool<BashToolInput>, FxHostTool<ViewImageToolInput>];
  files: SandboxFileBridge;
} {
  const mgr = createSessionManager(options);

  const prepare: SandboxFileBridge["prepare"] = async (signal) => {
    await mgr.guard(signal);
    await mgr.ensure();
    await mgr.guardHalted(signal);
    signal.throwIfAborted();
  };

  const readImage: SandboxFileBridge["readImage"] = async (path, signal) => {
    await mgr.guard(signal);
    const resolvedPath = resolveSandboxPath(path, mgr.provider);
    const { box } = await mgr.ensure();
    await mgr.guard(signal);
    signal.throwIfAborted();
    let bytes: Uint8Array;
    if (box) {
      bytes = await getCubicleClient().readFileBytes(box.id, resolvedPath, MAX_VIEW_IMAGE_BYTES);
    } else {
      const info = await boat.fileInfo(options.ctx, { ...mgr.ref, path: resolvedPath }).catch(() => null);
      if (info?.isDir) throw new Error(`Path is a directory, not an image: ${resolvedPath}`);
      if (typeof info?.size === "number" && info.size > MAX_VIEW_IMAGE_BYTES) throw new Error(`Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(info.size / 1024)} KB).`);
      bytes = new Uint8Array(Buffer.from(await boat.readFile(options.ctx, { ...mgr.ref, path: resolvedPath, encoding: "base64" }), "base64"));
    }
    if (bytes.byteLength === 0) throw new Error(`Image file is empty: ${resolvedPath}`);
    if (bytes.byteLength > MAX_VIEW_IMAGE_BYTES) throw new Error(`Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(bytes.byteLength / 1024)} KB).`);
    const mimeType = detectImageMime(bytes);
    if (!mimeType) throw new Error(`Unsupported or corrupted image file at ${resolvedPath} (expected PNG, JPEG, WebP, or GIF).`);
    return { resolvedPath, mimeType, bytes };
  };

  const writeFile: SandboxFileBridge["writeFile"] = async (path, bytes, signal, opts) => {
    const check = opts?.skipCreditCheck ? mgr.guardHalted : mgr.guard;
    await check(signal);
    const trimmed = path.trim();
    if (!trimmed || trimmed.endsWith("/") || /(?:^|\/)\.\.?$/.test(trimmed) || trimmed === "~") throw new ConvexError("Invalid output file path.");
    const resolvedPath = resolveSandboxPath(trimmed, mgr.provider);
    const home = mgr.provider === "cubicle" ? "/home/cubicle" : "/home/user";
    if (resolvedPath === "/" || resolvedPath === home) throw new ConvexError("Invalid output file path.");
    const dir = posix.dirname(resolvedPath);
    const { box } = await mgr.ensure();
    await check(signal);
    signal.throwIfAborted();
    if (box) {
      const client = getCubicleClient();
      if (dir && dir !== "/") {
        const mk = await client.execCommand(box.id, { argv: ["mkdir", "-p", "--", dir], timeoutSeconds: 15, signal });
        if (mk.exitCode !== 0) throw new Error(`Failed creating directory ${dir}: ${(mk.stderr || mk.stdout).trim() || `exit ${mk.exitCode}`}`);
      }
      await client.writeFile(box.id, resolvedPath, bytes);
    } else {
      if (dir && dir !== "/") {
        const mk = await boat.exec(options.ctx, { ...mgr.ref, command: `mkdir -p -- ${quote(dir)}`, timeoutSeconds: 15 });
        if ((mk.exitCode ?? 1) !== 0) throw new Error(`Failed creating directory ${dir}: ${(mk.stderr || mk.stdout).trim() || `exit ${mk.exitCode}`}`);
      }
      if (bytes.byteLength > MAX_BOAT_WRITE_BYTES) {
        const signed = (await boat.uploadUrl(options.ctx, { ...mgr.ref, path: resolvedPath, ttlSeconds: 120 })) as { url?: unknown } | null;
        if (typeof signed?.url !== "string" || !signed.url) throw new Error(`Failed obtaining Boat upload URL for ${resolvedPath}.`);
        const putRes = await fetch(signed.url, {
          method: "PUT", headers: { "Content-Type": "application/octet-stream" },
          body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, redirect: "manual", signal,
        });
        if (!putRes.ok) throw new Error(`Boat file upload failed for ${resolvedPath} (HTTP ${putRes.status}).`);
      } else {
        await boat.writeFile(options.ctx, { ...mgr.ref, path: resolvedPath, content: Buffer.from(bytes).toString("base64"), encoding: "base64" });
      }
    }
    return { resolvedPath };
  };

  const bashTool: FxHostTool<BashToolInput> = {
    name: "bash",
    description:
      mgr.provider === "cubicle"
        ? 'Run a shell command in the user\'s persistent Linux Cubicle sandbox. Pass `cwd` to set the working directory, `pty: true` for interactive TTY commands, or `transport: "ssh"` when Cubicle SSH Gateway is enabled.'
        : "Run a shell command in the user's persistent Ubuntu Boat sandbox. Pass `cwd` to set the working directory or `pty: true` for commands that require a pseudo-TTY.",
    idempotent: false,
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute via bash." },
        cwd: { type: "string", description: "Optional working directory to cd into before running." },
        timeoutSeconds: { type: "integer", description: "Command timeout in seconds (clamped to 5–600, default 300)." },
        pty: { type: "boolean", description: "Allocate a pseudo-TTY when required by the command." },
        transport: { type: "string", enum: ["exec", "ssh"], description: 'Execution transport on Cubicle ("exec" default, or "ssh").' },
      },
      required: ["command"],
    },
    execute: async (input, { signal }) => {
      await mgr.guard(signal);
      const { box, env: sessionEnv } = await mgr.ensure();
      await mgr.guard(signal);
      signal.throwIfAborted();
      return execSessionCommand(options.ctx, mgr.ref, mgr.provider, box, sessionEnv, input, signal);
    },
  };

  const viewImageTool: FxHostTool<ViewImageToolInput> = {
    name: "view_image",
    description: "Inspect a PNG, JPEG, WebP, or GIF image file from the sandbox filesystem (e.g. screenshots, visual captures, or apps/app/public/app-icon.png).",
    idempotent: true,
    writes: false,
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Path to the image file in the sandbox (relative paths resolve from $HOME)." } },
      required: ["path"],
    },
    execute: async ({ path }, { signal }): Promise<FxToolResult> => {
      const { resolvedPath, mimeType, bytes } = await readImage(path, signal);
      return {
        type: "libfx.tool-result",
        text: `Viewed ${resolvedPath} (${mimeType}, ${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)`,
        images: [{ type: "image", mimeType, data: Buffer.from(bytes).toString("base64") }],
      };
    },
  };

  return { tools: [bashTool, viewImageTool], files: { prepare, readImage, writeFile } };
}
