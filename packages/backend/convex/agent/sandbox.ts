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
  type CubicleBox,
} from "./cubicleClient";
import {
  boat,
  BOAT_OPTS,
  BROKEN_STATES,
  createSandboxAdapter,
  createTickStarter,
  CUBICLE_RUNNING,
  DISPOSABL_CANVAS_URL,
  ensureBoat,
  ensureCubicle,
  getCubicle,
  getCubicleClient,
  getCubicleConfig,
  isBoatMissing,
  isBoatSnapshotMissing,
  quote,
  READY_STATES,
  SANDBOX_IDLE_SECONDS,
  SANDBOX_SETUP_URL,
  scheduleNextTick,
  sleep,
  SLOT_MS,
  startCubicleSafe,
  stopCanvasSandbox,
  stopProvider,
} from "./sandboxCore";
import {
  getActiveSnapshot,
  getSandboxProvider,
  isProductionConvexDeployment,
  SANDBOX_SNAPSHOT,
  sandboxRefFor,
  shouldAutoRefreshTemplates,
  type SandboxProvider,
} from "./sandboxProvider";
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
  TOOLCHAIN_SYNC_VERSION,
} from "./toolchainSync";

export {
  detectImageMime,
  getSandboxProvider,
  SANDBOX_IDLE_SECONDS,
  stopCanvasSandbox,
  type SandboxProvider,
};
export type SandboxExecResult = {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
};
export type BashToolInput = {
  command: string;
  cwd?: string;
  timeoutSeconds?: number;
  pty?: boolean;
  transport?: "exec" | "ssh";
};
export type ViewImageToolInput = { path: string };
export type SandboxFileBridge = {
  prepare: (signal: AbortSignal) => Promise<void>;
  readImage: (
    path: string,
    signal: AbortSignal,
  ) => Promise<{ resolvedPath: string; mimeType: string; bytes: Uint8Array }>;
  writeFile: (
    path: string,
    bytes: Uint8Array,
    signal: AbortSignal,
    opts?: { skipCreditCheck?: boolean },
  ) => Promise<{ resolvedPath: string }>;
};
export type ShellOptions = {
  ctx: ActionCtx;
  userId: Id<"users">;
  login: () => Promise<Record<string, string>>;
  isHalted: () => Promise<boolean>;
};

const MAX_VIEW_IMAGE_BYTES = 10 * 1024 * 1024,
  MAX_BOAT_WRITE_BYTES = 5 * 1024 * 1024,
  SETUP_SHA_FILE = "/var/lib/disposabl/setup.sha";
const GH_CRED_HELPER =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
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
  const expanded =
    trimmed === "~" ? home : trimmed.startsWith("~/") ? `${home}/${trimmed.slice(2)}` : trimmed;
  return expanded.startsWith("/")
    ? posix.normalize(expanded)
    : posix.normalize(`${home}/${expanded}`);
}

const collectSecrets = (session: Record<string, string>) =>
  expandSecrets([
    ...Object.entries(session)
      .filter(([k]) => /(API_KEY|TOKEN)$/.test(k))
      .map(([, val]) => val),
    env.PARALLEL_API_KEY,
    env.OPENROUTER_API_KEY,
    env.PEACH_API_KEY,
    env.BOAT_API_KEY,
    env.CUBICLE_API_KEY,
    env.CUBICLE_SSH_PRIVATE_KEY,
  ]);

function createBoundedOutput(secrets: string[], headLimit = 32_768, tailLimit = 16_384) {
  const overlap = Math.max(0, ...secrets.map((s) => s.length - 1));
  let head = "",
    tail = "",
    pending = "",
    truncated = false;
  const emit = (text: string) => {
    if (!text) return;
    if (!truncated) {
      head += text;
      if (head.length <= headLimit) return;
      truncated = true;
      tail = head.slice(headLimit).slice(-tailLimit);
      head = head.slice(0, headLimit);
    } else tail = (tail + text).slice(-tailLimit);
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
  ]
    .filter(Boolean)
    .join("\n");
  if (!opts.pty) return full;
  return `T=$(mktemp /tmp/.dsp-pty.XXXXXX) && trap 'rm -f "$T"' EXIT && printf '%s' '${Buffer.from(full, "utf8").toString("base64")}' | base64 -d > "$T" && if command -v script >/dev/null 2>&1; then script -qefc "bash '$T'" /dev/null; else python3 -c 'import pty,sys; sys.exit(pty.spawn(["bash", sys.argv[1]]))' "$T"; fi`;
}

export const CONNECTIONS_GATE_MARKER = "[[disposabl:connections]]";

export async function prepareTurn(ctx: ActionCtx, userId: Id<"users">) {
  await checkCredits(ctx, userId);
  const saved = await ctx.runQuery(internal.connections.internal.getAccountRow, { userId }),
    github = saved?.github;
  if (!github) throw new ConvexError(`${CONNECTIONS_GATE_MARKER}\n\nConnect GitHub to continue.`);
  const gh = await resolveGithubToken(userId, github, async (tokens) => {
    await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
      userId,
      installationId: github.installationId,
      ...tokens,
    });
  }).catch(() => null);
  // Omit [[disposabl:connections]] on reconnect errors: older clients check Boolean(connections.github && connections.convex)
  // and would show a green "connected" badge while hiding the reconnect prompt, whereas current clients match "Reconnect ... to continue." directly.
  if (!gh) throw new ConvexError("Reconnect GitHub to continue.");
  if (!saved.convex)
    throw new ConvexError(`${CONNECTIONS_GATE_MARKER}\n\nConnect Convex to continue.`);
  const cxRes = await verifyConvexToken(userId, saved.convex).catch(() => null);
  if (!cxRes?.ok) throw new ConvexError("Reconnect Convex to continue.");
  const cx = cxRes.data;
  return async (): Promise<Record<string, string>> => {
    const key = await ctx.runAction(internal.platformKeys.issueSandboxKey, { userId });
    await ctx.scheduler.runAfter(3_600_000, internal.platformKeys.revokeSandboxKey, {
      userId,
      grantId: key.id,
    });
    return {
      DISPOSABL_API_KEY: key.apiKey,
      DISPOSABL_API_ORIGIN: key.origin,
      GH_TOKEN: gh,
      GITHUB_TOKEN: gh,
      CONVEX_OVERRIDE_ACCESS_TOKEN: cx,
      CONVEX_ACCESS_TOKEN: cx,
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_1: GH_CRED_HELPER,
      PEACH_AGENT: "1",
    };
  };
}

async function runViaSsh(opts: {
  sshHost: string;
  sshUser: string;
  sshHostKey?: string;
  command: string;
  timeoutSeconds: number;
  signal: AbortSignal;
  secrets: string[];
}): Promise<SandboxExecResult> {
  const rawKey = env.CUBICLE_SSH_PRIVATE_KEY?.trim();
  if (!rawKey) throw new ConvexError("CUBICLE_SSH_PRIVATE_KEY is not configured.");
  if (!opts.sshHostKey?.trim()) throw new ConvexError("Missing Cubicle SSH host key.");
  const dir = mkdtempSync(join(tmpdir(), "dsp-ssh-")),
    keyPath = join(dir, "id_ed25519"),
    knownHostsPath = join(dir, "known_hosts");
  try {
    writeFileSync(keyPath, `${rawKey.replace(/\r\n/g, "\n")}\n`, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    writeFileSync(knownHostsPath, `${opts.sshHost} ${opts.sshHostKey.trim()}\n`, { mode: 0o600 });
    const args = [
      "-T",
      "-i",
      keyPath,
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      `UserKnownHostsFile=${knownHostsPath}`,
      `${opts.sshUser}@${opts.sshHost}`,
      "bash",
      "-s",
    ];
    return await new Promise<SandboxExecResult>((resolve) => {
      const stdout = createBoundedOutput(opts.secrets),
        stderr = createBoundedOutput(opts.secrets),
        child = spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"] });
      let timedOut = false,
        killTimer: ReturnType<typeof setTimeout> | undefined;
      child.stdin.on("error", () => child.kill());
      child.stdin.end(`${opts.command}\n`);
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, opts.timeoutSeconds * 1000);
      const onAbort = () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      };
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
  const ref = sandboxRefFor(userId),
    provider = getSandboxProvider();
  async function prepare() {
    const tickStarter = createTickStarter(ctx, userId, provider);
    let box: CubicleBox | null = null;
    try {
      box =
        provider === "cubicle" ? await ensureCubicle(ref, isHalted, tickStarter.onStarting) : null;
      if (!box) {
        const b = await ensureBoat(ctx, ref, isHalted, tickStarter.onStarting);
        if (!b.ready) throw new ConvexError("Sandbox startup cancelled.");
        await b.peachReady;
      }
      if (await isHalted()) throw new ConvexError("Sandbox startup cancelled.");
      return { box, adapter: createSandboxAdapter(ctx, ref, box), env: await login() };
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
  const guard = async (signal: AbortSignal) => {
    await guardHalted(signal);
    await checkCredits(ctx, userId);
  };
  return { ref, provider, guardHalted, guard, ensure: () => (session ??= prepare()) };
}

async function execSessionCommand(
  ctx: ActionCtx,
  ref: SandboxRef,
  provider: SandboxProvider,
  box: CubicleBox | null,
  sessionEnv: Record<string, string>,
  input: BashToolInput,
  signal: AbortSignal,
) {
  const timeoutSeconds = clampTimeout(input.timeoutSeconds),
    wrapped = wrapShellCommand(input.command, input),
    secrets = collectSecrets(sessionEnv);
  let result: SandboxExecResult;
  if (box) {
    if (input.transport === "ssh") {
      if (!box.ssh.host) throw new ConvexError("SSH is not enabled for this box.");
      result = await runViaSsh({
        sshHost: box.ssh.host,
        sshUser: box.ssh.user,
        sshHostKey: box.ssh.hostKey ?? undefined,
        timeoutSeconds,
        signal,
        secrets,
        command: `${buildEnvFile(sessionEnv)}\n${wrapped}`,
      });
    } else {
      const client = getCubicleClient(),
        envFile = `/dev/shm/.dsp-env-${crypto.randomUUID().slice(0, 12)}.sh`;
      await client.writeFile(box.id, envFile, `${buildEnvFile(sessionEnv)}\n`, "utf8");
      const cmd = `chmod 0600 ${quote(envFile)} && trap 'rm -f ${quote(envFile)}' EXIT && source ${quote(envFile)} && rm -f ${quote(envFile)}\n${wrapped}`;
      try {
        result = await client.execCommand(box.id, {
          argv: ["bash", "-lc", cmd],
          timeoutSeconds,
          signal,
        });
      } catch (err) {
        await client
          .execCommand(box.id, { argv: ["rm", "-f", envFile], timeoutSeconds: 10 })
          .catch(() => {});
        throw err;
      }
    }
  } else {
    await boat.update(ctx, { ...ref, ttlSeconds: BOAT_OPTS.ttlSeconds }).catch(() => {});
    const r = await boat.exec(ctx, { ...ref, env: sessionEnv, command: wrapped, timeoutSeconds });
    result = {
      exitCode: r.exitCode ?? (r.timedOut ? 124 : 1),
      timedOut: r.timedOut,
      stdout: r.stdout,
      stderr: r.stderr,
    };
  }
  const clean = (text: string) => trimOutput(redactSecrets(text, secrets, true));
  return {
    provider,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    stdout: clean(result.stdout),
    stderr: clean(result.stderr),
  };
}

export const tick = internalAction({
  args: {
    userId: v.id("users"),
    provider: v.union(v.literal("boat"), v.literal("cubicle")),
    slot: v.number(),
    sinceMs: v.optional(v.number()),
    sessionId: v.optional(v.string()),
    retry: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<void> => {
    const { userId, provider, slot, sinceMs, sessionId, retry = false } = args,
      ref = sandboxRefFor(userId);
    const reschedule = () =>
      ctx.scheduler.runAfter(60_000, internal.agent.sandbox.tick, { ...args, retry: true });
    const revoke = () => ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
    let running: boolean, minutes: number, nextSinceMs: number | undefined;
    try {
      if (provider === "cubicle") {
        const box = await getCubicle(ref);
        if (!box || box.state === "paused" || box.state === "failed") {
          await revoke();
          return;
        }
        if (box.state !== "running") {
          await reschedule();
          return;
        }
        if (!sessionId || box.labels.session !== sessionId) return;
        const startMs = sinceMs ?? (slot - 1) * SLOT_MS,
          endMs = Math.max(startMs + 60_000, slot * SLOT_MS);
        running = true;
        minutes = Math.max(0, (endMs - startMs) / 60_000);
        nextSinceMs = endMs;
      } else {
        const existing = await ctx.runQuery(components.boat.sandboxes.get, ref);
        if (!existing || (!existing.sandboxId && existing.state !== "creating")) {
          await revoke();
          return;
        }
        if (!existing.sandboxId) {
          await reschedule();
          return;
        }
        try {
          const u = await boat.usage(ctx, {
            ...ref,
            since: new Date((slot - 1) * SLOT_MS).toISOString(),
            until: new Date(slot * SLOT_MS).toISOString(),
          });
          running = u.running;
          minutes = Math.max(0, u.seconds) / 60;
        } catch (err) {
          if (isBoatMissing(err)) {
            await revoke();
            return;
          }
          throw err;
        }
      }
    } catch {
      await reschedule();
      return;
    }

    try {
      let outOfCredits = false,
        checkedBalance = false;
      if (minutes > 0) {
        const costNanos = Math.max(1, Math.round(minutes * CREDIT)),
          key = sessionId ? `sandbox-${sessionId}-${slot}` : `sandbox-${slot}`;
        const admission = await budget.begin(ctx, {
          userId,
          model: `${provider}/sandbox-compute`,
          action: "agent.v2.sandbox",
          tags: [{ dimension: "kind", value: "compute" }],
          estimatedCostNanos: costNanos,
          idempotencyKey: `v2:${userId}:${key}`,
        });
        if (admission.allowed && admission.reused && !retry) return;
        if (!admission.allowed) outOfCredits = true;
        else {
          await budget.settle(ctx, { requestId: admission.requestId, costNanos });
          await ctx
            .runMutation(internal.usage.recordEvent, {
              userId,
              requestId: admission.requestId,
              kind: "compute",
              costNanos,
              model: `${provider}/sandbox-compute`,
              actionName: "agent.v2.sandbox",
              finishedAt: Date.now(),
            })
            .catch((err) => {
              console.error("[usage] Failed to record sandbox compute event:", err);
            });
          const deducted = await ctx.runAction(internal.payments.deductCredits, {
            userId,
            credits: toCredits(costNanos),
            idempotencyKey: `v2:${userId}:${key}`,
            properties: { kind: "compute" },
          });
          if (deducted.enabled && deducted.balance !== null) {
            checkedBalance = true;
            if (deducted.balance <= 0) outOfCredits = true;
          }
        }
      }
      if (!running) {
        await revoke();
        return;
      }
      if (!outOfCredits && !checkedBalance) {
        const bal = await ctx.runAction(internal.payments.checkCredits, { userId, required: 1e-6 });
        if (bal.enabled && !bal.allowed && bal.balance <= 0) outOfCredits = true;
      }
      if (outOfCredits)
        await ctx.scheduler.runAfter(0, internal.agent.sandbox.stop, {
          userId,
          provider,
          ...(sessionId && { sessionId }),
          reason: "out_of_credits",
        });
      else
        await scheduleNextTick(ctx, userId, provider, slot + 1, {
          sinceMs: nextSinceMs,
          sessionId,
        });
    } catch {
      await reschedule();
    }
  },
});

export const stop = internalAction({
  args: {
    userId: v.id("users"),
    provider: v.union(v.literal("boat"), v.literal("cubicle")),
    sessionId: v.optional(v.string()),
    reason: v.optional(v.literal("out_of_credits")),
  },
  handler: async (ctx, args): Promise<void> => {
    try {
      if (args.reason === "out_of_credits") {
        const bal = await ctx.runAction(internal.payments.checkCredits, {
          userId: args.userId,
          required: 1e-6,
        });
        if (!bal.enabled || bal.allowed || bal.balance > 0) {
          const now = Date.now();
          await scheduleNextTick(ctx, args.userId, args.provider, Math.floor(now / SLOT_MS) + 1, {
            sinceMs: now,
            sessionId: args.sessionId,
          });
          return;
        }
      }
      if (
        await stopProvider(
          ctx,
          sandboxRefFor(args.userId),
          args.provider,
          undefined,
          args.sessionId,
        )
      )
        await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId: args.userId });
    } catch {
      await ctx.scheduler.runAfter(60_000, internal.agent.sandbox.stop, args);
    }
  },
});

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

const parseProbe = (output: string) =>
  Object.fromEntries(
    output
      .split("\n")
      .map((l) => {
        const i = l.indexOf("=");
        return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : null;
      })
      .filter((x): x is [string, string] => x !== null),
  );
const extractTemplateVersions = (p: Record<string, string>) => ({
  oneVersion: p.ONE?.match(/v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/)?.[1] ?? "none",
  peachCli:
    p.PEACH?.match(/peach\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i)?.[1] ?? "none",
  peachRuntime:
    p.PEACH?.match(/runtime\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i)?.[1] ?? "none",
});
const probeNeedsFullSetup = (p: Record<string, string>, setupSha: string) =>
  p.SETUP_SHA !== setupSha || !p.PW || p.PW === "none" || p.ONE === "none" || p.PEACH === "none";

async function fetchSetupAssets() {
  const load = async (url: string) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`Failed to fetch ${url} (${r.status})`);
    return r.text();
  };
  const [setupScript, canvasScript] = await Promise.all([
    load(SANDBOX_SETUP_URL),
    load(DISPOSABL_CANVAS_URL),
  ]);
  return {
    setupScript,
    canvasScript,
    setupSha: createHash("sha256")
      .update(setupScript)
      .update("\0")
      .update(canvasScript)
      .digest("hex")
      .slice(0, 16),
  };
}

export function buildTemplateSyncCommand(opts: {
  user: "user" | "cubicle";
  needsFullSetup: boolean;
  setupSha: string;
  hasPeachKey: boolean;
}) {
  return [
    "set -euo pipefail",
    `cleanup() { ${TEMPLATE_SCRUB_CMD.replace(/\n/g, "; ")}; }`,
    "trap cleanup EXIT",
    `sudo install -m 0755 -o root -g root /tmp/disposabl-toolchain-sync '${TOOLCHAIN_SYNC_PATH}'`,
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
    `sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`,
    `sudo mkdir -p /var/lib/disposabl && printf '%s\\n' '${opts.setupSha}' | sudo tee '${SETUP_SHA_FILE}' >/dev/null`,
  ].join("\n");
}

async function runTemplateSync(opts: {
  providerLabel: string;
  user: "user" | "cubicle";
  forceFullSetup: boolean;
  setupAssets: Awaited<ReturnType<typeof fetchSetupAssets>>;
  rawExec: (
    cmd: string,
    timeoutSeconds: number,
  ) => Promise<{ exitCode?: number | null; timedOut: boolean; stdout: string; stderr: string }>;
  writeFile: (path: string, content: string) => Promise<void>;
  onPeachKeyWrite?: () => void;
}) {
  const exec = async (cmd: string, timeoutSeconds: number) => {
    const r = await opts.rawExec(cmd, timeoutSeconds);
    if (r.exitCode !== 0 || r.timedOut)
      throw new Error(
        `${opts.providerLabel} template command failed (exit=${r.exitCode}, timedOut=${r.timedOut}): ${(r.stderr || r.stdout).slice(-800)}`,
      );
    return r.stdout.trim();
  };
  const { setupScript, canvasScript, setupSha } = opts.setupAssets,
    beforeRaw = await exec(TEMPLATE_PROBE_CMD, 60);
  const needsFullSetup =
    opts.forceFullSetup || probeNeedsFullSetup(parseProbe(beforeRaw), setupSha);
  await opts.writeFile("/tmp/disposabl-toolchain-sync", SANDBOX_TOOLCHAIN_SYNC_SCRIPT);
  if (needsFullSetup)
    await Promise.all([
      opts.writeFile("/tmp/setup-disposabl-sandbox.sh", setupScript),
      opts.writeFile("/tmp/disposabl-canvas.ts", canvasScript),
    ]);
  const peachKey = env.PEACH_API_KEY?.trim() || "";
  if (peachKey) {
    opts.onPeachKeyWrite?.();
    await opts.writeFile(TEMPLATE_PEACH_KEY_FILE, peachKey);
  }
  await exec(
    buildTemplateSyncCommand({
      user: opts.user,
      needsFullSetup,
      setupSha,
      hasPeachKey: Boolean(peachKey),
    }),
    300,
  );
  const afterRaw = await exec(TEMPLATE_PROBE_CMD, 60);
  return { beforeRaw, afterRaw, versions: extractTemplateVersions(parseProbe(afterRaw)) };
}

type BoatTemplateRow = { state: string; lastError?: string };
type TemplateRefreshResult<P extends SandboxProvider> = {
  provider: P;
  skipped?: boolean;
  reason?: string;
  updated?: boolean;
  firstSetup?: boolean;
  oneVersion?: string;
  peachCli?: string;
  peachRuntime?: string;
  setupSha?: string;
};
const skipTemplate = <P extends SandboxProvider>(
  provider: P,
  force: boolean,
  apiKey: string | undefined,
  keyName: string,
): TemplateRefreshResult<P> | null =>
  !force && !shouldAutoRefreshTemplates()
    ? { provider, skipped: true, reason: "non_production_deployment" }
    : !force && getSandboxProvider() !== provider
      ? { provider, skipped: true, reason: `active provider is ${getSandboxProvider()}` }
      : !apiKey?.trim()
        ? { provider, skipped: true, reason: `${keyName} not configured` }
        : null;

export async function waitForBoatTemplateReady<T extends BoatTemplateRow>(
  initial: T,
  poll: () => Promise<T | null>,
  opts?: {
    timeoutMs?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  },
): Promise<T> {
  const wait = opts?.sleepFn ?? sleep;
  let row = initial;
  for (
    let delay = opts?.initialDelayMs ?? 250, deadline = Date.now() + (opts?.timeoutMs ?? 180_000);
    !READY_STATES.has(row.state);
  ) {
    if (BROKEN_STATES.has(row.state))
      throw new Error(`Boat template sandbox entered ${row.state}: ${row.lastError ?? ""}`);
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat template sandbox");
    await wait(delay);
    delay = Math.min(opts?.maxDelayMs ?? 2_000, delay * 2);
    const next = await poll();
    if (!next) throw new Error("Boat template sandbox disappeared");
    row = next;
  }
  return row;
}

export const finishBoatTemplateSnapshot = internalAction({
  args: { refKey: v.string(), startedAt: v.number(), snapshot: v.optional(v.string()) },
  handler: async (ctx, { refKey, startedAt, snapshot }): Promise<{ status: string }> => {
    const snapshotName = snapshot ?? getActiveSnapshot();
    const ref: SandboxRef = { ownerId: "system", key: refKey };
    let stillSaving = false;
    try {
      for (const sliceDeadline = Date.now() + 240_000, maxDeadline = startedAt + 900_000; ;) {
        const snap = await boat.getSnapshot(ctx, { name: snapshotName });
        if (snap.status === "ready") return { status: "ready" };
        if (snap.status === "failed")
          throw new Error(`Boat snapshot ${snapshotName} failed: ${snap.error ?? "unknown error"}`);
        if (Date.now() >= maxDeadline)
          throw new Error(`Timed out waiting for Boat snapshot ${snapshotName}`);
        if (Date.now() >= sliceDeadline) {
          stillSaving = true;
          await ctx.scheduler.runAfter(5_000, internal.agent.sandbox.finishBoatTemplateSnapshot, {
            refKey,
            startedAt,
            snapshot: snapshotName,
          });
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
    const skipped = skipTemplate("boat", force, env.BOAT_API_KEY, "BOAT_API_KEY");
    if (skipped) return skipped;
    const snapshot = getActiveSnapshot();
    let hasSnapshot = false;
    try {
      const snap = await boat.getSnapshot(ctx, { name: snapshot });
      if (snap.status === "saving")
        return { provider: "boat", skipped: true, reason: "snapshot_already_saving" };
      hasSnapshot = snap.status === "ready";
    } catch (err) {
      if (!isBoatSnapshotMissing(err)) throw err;
    }
    const setupAssets = await fetchSetupAssets(),
      ref: SandboxRef = {
        ownerId: "system",
        key: `template-sync:${snapshot}:${crypto.randomUUID().slice(0, 8)}`,
      };
    let handedOff = false;
    try {
      const initial = await boat.create(ctx, {
        ...ref,
        options: {
          type: "default",
          noEnv: true,
          ttlSeconds: 1800,
          ...(hasSnapshot && { from: snapshot }),
        },
      });
      await waitForBoatTemplateReady(initial, () =>
        ctx.runQuery(components.boat.sandboxes.get, ref),
      );
      const { beforeRaw, afterRaw, versions } = await runTemplateSync({
        providerLabel: "Boat",
        user: "user",
        forceFullSetup: !hasSnapshot || force,
        setupAssets,
        rawExec: (command, timeoutSeconds) => boat.exec(ctx, { ...ref, command, timeoutSeconds }),
        writeFile: async (path, content) => {
          await boat.writeFile(ctx, { ...ref, path, content, encoding: "utf8" });
        },
      });
      if (!force && hasSnapshot && beforeRaw === afterRaw)
        return {
          provider: "boat",
          updated: false,
          firstSetup: false,
          ...versions,
          setupSha: setupAssets.setupSha,
        };
      await boat.saveSnapshot(ctx, { ...ref, name: snapshot });
      await ctx.scheduler.runAfter(5_000, internal.agent.sandbox.finishBoatTemplateSnapshot, {
        refKey: ref.key,
        startedAt: Date.now(),
        snapshot,
      });
      handedOff = true;
      return {
        provider: "boat",
        updated: true,
        firstSetup: !hasSnapshot,
        ...versions,
        setupSha: setupAssets.setupSha,
      };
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
      if (deleteBox && !box.labels.setup_sha) {
        await client.deleteBox(box.id, { wait: true });
        return;
      }
      if (box.state === "paused") return;
      const scrub = await client.execCommand(box.id, {
        argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD],
        timeoutSeconds: 30,
      });
      if (scrub.exitCode !== 0 || scrub.timedOut)
        throw new Error(
          `Cubicle template scrub failed (exit=${scrub.exitCode}, timedOut=${scrub.timedOut})`,
        );
      await client.pauseBox(box.id, { includeMemory: false, wait: true });
    } catch {
      if (attempt < 10)
        await ctx.scheduler.runAfter(
          Math.min(300_000, 30_000 * (attempt + 1)),
          internal.agent.sandbox.cleanupCubicleTemplate,
          { boxId, deleteBox, attempt: attempt + 1 },
        );
    }
  },
});

export const refreshCubicleTemplate = internalAction({
  args: { force: v.optional(v.boolean()) },
  handler: async (ctx, { force = false }): Promise<TemplateRefreshResult<"cubicle">> => {
    const skipped = skipTemplate("cubicle", force, env.CUBICLE_API_KEY, "CUBICLE_API_KEY");
    if (skipped) return skipped;
    const setupAssets = await fetchSetupAssets(),
      client = getCubicleClient(),
      envName = getActiveSnapshot()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-"),
      templateBoxName = cubicleTemplateBoxName(envName);
    let box = await client.getBox(cubicleBoxRef(templateBoxName, env.CUBICLE_ORG)),
      wasMemorySaved = false;
    const isNew = !box;
    if (!box)
      box = await client.createBox({
        name: templateBoxName,
        ...getCubicleConfig(),
        pauseOnIdleSeconds: 1800,
        labels: { app: "disposabl", role: "template", template: envName },
        wait: true,
      });
    else {
      if (!force && box.state === "running")
        return { provider: "cubicle", skipped: true, reason: "already_running" };
      wasMemorySaved = Boolean(box.memorySaved);
      if (box.state === "paused" || box.state === "failed")
        box = await startCubicleSafe(client, box.id, () => {
          wasMemorySaved = false;
        });
    }
    const boxId = box.id,
      safetyJobId = await ctx.scheduler.runAfter(
        26 * 60_000,
        internal.agent.sandbox.cleanupCubicleTemplate,
        { boxId, deleteBox: isNew },
      );
    let safeForMemoryPause = false,
      keyWritten = false,
      pauseFailed = false,
      outcome: TemplateRefreshResult<"cubicle"> | undefined;
    try {
      if (box.state !== "running") {
        const ready = await client.waitForBoxState(boxId, CUBICLE_RUNNING, { timeoutMs: 120_000 });
        if (!ready || ready.state !== "running")
          throw new Error(
            `Cubicle template ${templateBoxName} failed to start (${ready?.state ?? "missing"}).`,
          );
        box = ready;
      }
      const snapshots = await client.listSnapshots({ limit: 100 }).catch(() => []);
      await Promise.all(
        snapshots
          .filter(
            (s) =>
              s.state !== "pending" &&
              (s.name === envName || s.box?.name === templateBoxName || s.box?.id === boxId),
          )
          .map((s) => client.deleteSnapshot(s.id).catch(() => {})),
      );
      const { beforeRaw, afterRaw, versions } = await runTemplateSync({
        providerLabel: "Cubicle",
        user: "cubicle",
        forceFullSetup: isNew || force || box.labels.setup_sha !== setupAssets.setupSha,
        setupAssets,
        onPeachKeyWrite: () => {
          keyWritten = true;
        },
        rawExec: (cmd, timeoutSeconds) =>
          client.execCommand(boxId, { argv: ["bash", "-lc", cmd], timeoutSeconds }),
        writeFile: (path, content) => client.writeFile(boxId, path, content, "utf8"),
      });
      safeForMemoryPause = true;
      const unchanged =
        !force &&
        !isNew &&
        beforeRaw === afterRaw &&
        wasMemorySaved &&
        box.labels.setup_sha === setupAssets.setupSha &&
        box.labels.one_version === versions.oneVersion &&
        box.labels.peach_cli === versions.peachCli &&
        box.labels.peach_runtime === versions.peachRuntime &&
        box.labels.sync_version === TOOLCHAIN_SYNC_VERSION;
      if (!unchanged)
        await client.updateBox(boxId, {
          labels: {
            app: "disposabl",
            role: "template",
            template: envName,
            snapshot: null,
            one_version: versions.oneVersion,
            peach_cli: versions.peachCli,
            peach_runtime: versions.peachRuntime,
            sync_version: TOOLCHAIN_SYNC_VERSION,
            setup_sha: setupAssets.setupSha,
          },
        });
      outcome = {
        provider: "cubicle",
        updated: !unchanged,
        firstSetup: isNew,
        ...versions,
        setupSha: setupAssets.setupSha,
      };
    } finally {
      const scheduleCleanup = (deleteBox: boolean) =>
        ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, {
          boxId,
          deleteBox,
        });
      if (isNew && !safeForMemoryPause) {
        if (
          !(await client.deleteBox(boxId, { wait: true }).then(
            () => true,
            () => false,
          ))
        )
          await scheduleCleanup(true);
      } else {
        const scrubOk =
          safeForMemoryPause ||
          (await client
            .execCommand(boxId, { argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD], timeoutSeconds: 30 })
            .then(
              (r) => r.exitCode === 0 && !r.timedOut,
              () => false,
            ));
        if (keyWritten && !scrubOk) {
          await scheduleCleanup(false);
          pauseFailed = true;
        } else {
          let paused = await client
            .pauseBox(boxId, { includeMemory: safeForMemoryPause, wait: true })
            .catch(() => null);
          if (!paused && safeForMemoryPause)
            paused = await client
              .pauseBox(boxId, { includeMemory: false, wait: true })
              .catch(() => null);
          if (!paused) {
            await scheduleCleanup(false);
            pauseFailed = true;
          }
        }
      }
      await ctx
        .runMutation(internal.billing.cancelDelivery, { jobId: safetyJobId })
        .catch(() => {});
    }
    if (pauseFailed)
      throw new Error(
        `Failed to pause Cubicle template Box ${templateBoxName}; scheduled cleanup retry.`,
      );
    return outcome;
  },
});

export const purgeUserSandboxes = internalAction({
  args: { userId: v.id("users"), attempt: v.optional(v.number()) },
  handler: async (ctx, { userId, attempt = 0 }): Promise<void> => {
    const activeSnapshot = getActiveSnapshot();
    const activeKeys = [sandboxRefFor(userId).key, `v2:${userId}:${activeSnapshot}`];
    const legacyKeys = [`${userId}:${SANDBOX_SNAPSHOT}`, `v2:${userId}:${SANDBOX_SNAPSHOT}`];
    let failed = false;

    if (env.BOAT_API_KEY.trim()) {
      // `components.boat` is scoped per Convex deployment, so enumerating all records for `userId`
      // safely purges active, legacy, and prior-override Boat sandboxes in this deployment only.
      const boatKeys = new Set<string>([...activeKeys, ...legacyKeys]);
      try {
        const rows = await ctx.runQuery(components.boat.sandboxes.list, {
          ownerId: userId,
          limit: 500,
        });
        for (const row of rows) boatKeys.add(row.key);
      } catch {
        failed = true;
      }
      for (const key of boatKeys) {
        try {
          await boat.destroy(ctx, { ownerId: userId, key });
        } catch (err) {
          if (!isBoatMissing(err)) failed = true;
        }
      }
    }

    if (env.CUBICLE_API_KEY?.trim()) {
      // Cubicle shares an org namespace across deployments; only production may purge legacy
      // `disposabl-environment` boxes so preview/dev deletion can never touch a production user box.
      const cubicleKeys = new Set<string>(
        isProductionConvexDeployment(env.CONVEX_CLOUD_URL)
          ? [...activeKeys, ...legacyKeys]
          : activeKeys,
      );
      for (const key of cubicleKeys) {
        try {
          const box = await getCubicle({ ownerId: userId, key });
          if (box) await getCubicleClient().deleteBox(box.id, { wait: false });
        } catch (err) {
          const c = cubicleError(err);
          if (!c || (c.status !== 404 && c.status !== 410)) failed = true;
        }
      }
    }

    if (failed && attempt < 10)
      await ctx.scheduler.runAfter(
        Math.min(3_600_000, 30_000 * 2 ** attempt),
        internal.agent.sandbox.purgeUserSandboxes,
        { userId, attempt: attempt + 1 },
      );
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
    const resolvedPath = resolveSandboxPath(path, mgr.provider),
      { box } = await mgr.ensure();
    await mgr.guard(signal);
    signal.throwIfAborted();
    let bytes: Uint8Array;
    if (box)
      bytes = await getCubicleClient().readFileBytes(box.id, resolvedPath, MAX_VIEW_IMAGE_BYTES);
    else {
      const info = await boat
        .fileInfo(options.ctx, { ...mgr.ref, path: resolvedPath })
        .catch(() => null);
      if (info?.isDir) throw new Error(`Path is a directory, not an image: ${resolvedPath}`);
      if (typeof info?.size === "number" && info.size > MAX_VIEW_IMAGE_BYTES)
        throw new Error(
          `Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(info.size / 1024)} KB).`,
        );
      bytes = new Uint8Array(
        Buffer.from(
          await boat.readFile(options.ctx, { ...mgr.ref, path: resolvedPath, encoding: "base64" }),
          "base64",
        ),
      );
    }
    if (bytes.byteLength === 0) throw new Error(`Image file is empty: ${resolvedPath}`);
    if (bytes.byteLength > MAX_VIEW_IMAGE_BYTES)
      throw new Error(
        `Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(bytes.byteLength / 1024)} KB).`,
      );
    const mimeType = detectImageMime(bytes);
    if (!mimeType)
      throw new Error(
        `Unsupported or corrupted image file at ${resolvedPath} (expected PNG, JPEG, WebP, or GIF).`,
      );
    return { resolvedPath, mimeType, bytes };
  };

  const writeFile: SandboxFileBridge["writeFile"] = async (path, bytes, signal, opts) => {
    const check = opts?.skipCreditCheck ? mgr.guardHalted : mgr.guard;
    await check(signal);
    const trimmed = path.trim(),
      resolvedPath =
        trimmed && !trimmed.endsWith("/") && !/(?:^|\/)\.\.?$/.test(trimmed) && trimmed !== "~"
          ? resolveSandboxPath(trimmed, mgr.provider)
          : "";
    if (
      !resolvedPath ||
      resolvedPath === "/" ||
      resolvedPath === (mgr.provider === "cubicle" ? "/home/cubicle" : "/home/user")
    )
      throw new ConvexError("Invalid output file path.");
    const dir = posix.dirname(resolvedPath),
      { box, adapter } = await mgr.ensure();
    await check(signal);
    signal.throwIfAborted();
    if (dir && dir !== "/") await adapter.mkdir(dir, signal);
    if (box) await getCubicleClient().writeFile(box.id, resolvedPath, bytes);
    else if (bytes.byteLength > MAX_BOAT_WRITE_BYTES) {
      const signed = (await boat.uploadUrl(options.ctx, {
        ...mgr.ref,
        path: resolvedPath,
        ttlSeconds: 120,
      })) as { url?: unknown } | null;
      if (typeof signed?.url !== "string" || !signed.url)
        throw new Error(`Failed obtaining Boat upload URL for ${resolvedPath}.`);
      const putRes = await fetch(signed.url, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
        redirect: "manual",
        signal,
      });
      if (!putRes.ok)
        throw new Error(`Boat file upload failed for ${resolvedPath} (HTTP ${putRes.status}).`);
    } else
      await boat.writeFile(options.ctx, {
        ...mgr.ref,
        path: resolvedPath,
        content: Buffer.from(bytes).toString("base64"),
        encoding: "base64",
      });
    return { resolvedPath };
  };

  const bashTool: FxHostTool<BashToolInput> = {
    name: "bash",
    idempotent: false,
    writes: true,
    description:
      mgr.provider === "cubicle"
        ? 'Run a shell command in the user\'s persistent Linux Cubicle sandbox. Pass `cwd` to set the working directory, `pty: true` for interactive TTY commands, or `transport: "ssh"` when Cubicle SSH Gateway is enabled.'
        : "Run a shell command in the user's persistent Ubuntu Boat sandbox. Pass `cwd` to set the working directory or `pty: true` for commands that require a pseudo-TTY.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute via bash." },
        cwd: {
          type: "string",
          description: "Optional working directory to cd into before running.",
        },
        timeoutSeconds: {
          type: "integer",
          description: "Command timeout in seconds (clamped to 5–600, default 300).",
        },
        pty: {
          type: "boolean",
          description: "Allocate a pseudo-TTY when required by the command.",
        },
        transport: {
          type: "string",
          enum: ["exec", "ssh"],
          description: 'Execution transport on Cubicle ("exec" default, or "ssh").',
        },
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
    idempotent: true,
    writes: false,
    description:
      "Inspect a PNG, JPEG, WebP, or GIF image file from the sandbox filesystem (e.g. screenshots, visual captures, or apps/app/public/app-icon.png).",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the image file in the sandbox (relative paths resolve from $HOME).",
        },
      },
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
