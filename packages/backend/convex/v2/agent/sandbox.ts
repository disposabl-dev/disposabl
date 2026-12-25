"use node";
import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { ConvexError, v } from "convex/values";
import type { FxHostTool } from "libfx";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { components, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../../_generated/server";
import {
  CUBICLE_DEFAULT_API_URL,
  CubicleClient,
  cubicleBoxName,
  cubicleBoxRef,
  cubicleError,
  cubicleTemplateBoxName,
  isIncompatibleMemoryError,
  type CubicleBaseImage,
  type CubicleBox,
  type CubicleBoxSize,
  type CubicleBoxState,
} from "../../agent/cubicleClient";
import {
  BROKEN_SANDBOX_STATES,
  getSandboxProvider,
  READY_SANDBOX_STATES,
  type SandboxProvider,
} from "../../agent/sandboxProvider";
import { buildBackgroundToolchainSyncCommand } from "../../agent/toolchainSync";
import { resolveConvexToken } from "../../lib/convex";
import { resolveGithubToken } from "../../lib/github";
import { budget, checkCredits, CREDIT, toCredits } from "../billing";

export { getSandboxProvider, type SandboxProvider };
export type SandboxExecResult = { exitCode: number; timedOut: boolean; stdout: string; stderr: string };
export type BashToolInput = { command: string; cwd?: string; timeoutSeconds?: number; pty?: boolean; transport?: "exec" | "ssh" };
export type ShellOptions = {
  ctx: ActionCtx;
  userId: Id<"users">;
  login: () => Promise<Record<string, string>>;
  isHalted: () => Promise<boolean>;
};

const SANDBOX_SNAPSHOT = "disposabl-environment";
const SLOT_MINUTES = 10;
const SLOT_MS = SLOT_MINUTES * 60_000;
const BOAT_OPTS = { type: "default", noEnv: true, ttlSeconds: 3600 } as const;
const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const READY_STATES = READY_SANDBOX_STATES;
const BROKEN_STATES = BROKEN_SANDBOX_STATES;
const CUBICLE_RUNNING = new Set<CubicleBoxState>(["running"]);
const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
const CUBICLE_SETUP_URL = "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const CUBICLE_CANVAS_URL = "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/peach-canvas.ts";
const TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null, template: null, snapshot: null, one_version: null, peach_cli: null, peach_runtime: null, sync_version: null, setup_sha: null,
};
const GH_CRED_HELPER = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

const boat = new Boat(components.boat);
const lastWarmSyncAt = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quote = (val: string) => `'${val.replace(/'/g, "'\\''")}'`;
const clampTimeout = (s?: number) => Math.max(5, Math.min(600, Math.floor(s ?? 300)));
const sandboxRefFor = (userId: string): SandboxRef => ({ ownerId: userId, key: `v2:${userId}:${SANDBOX_SNAPSHOT}` });

const trimOutput = (s: string) => (s.length <= 12_000 ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`);

function collectSecrets(session: Record<string, string>): string[] {
  const seen = new Set<string>();
  for (const raw of [
    ...Object.entries(session).filter(([k]) => /(API_KEY|TOKEN)$/.test(k)).map(([, val]) => val),
    env.PARALLEL_API_KEY, env.OPENROUTER_API_KEY, env.PEACH_API_KEY, env.BOAT_API_KEY, env.CUBICLE_API_KEY, env.CUBICLE_SSH_PRIVATE_KEY,
  ]) {
    const secret = raw?.trim();
    if (!secret) continue;
    seen.add(secret);
    seen.add(Buffer.from(secret, "utf8").toString("base64"));
  }
  return Array.from(seen).sort((a, b) => b.length - a.length);
}

function redactText(output: string, secrets: string[]): string {
  let clean = output;
  for (const secret of secrets) {
    if (clean.includes(secret)) clean = clean.split(secret).join("[REDACTED]");
  }
  return clean;
}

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
      pending = redactText(pending, secrets);
      const cut = Math.max(0, pending.length - overlap);
      emit(pending.slice(0, cut));
      pending = pending.slice(cut);
    },
    read() {
      emit(redactText(pending, secrets));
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
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const github = saved?.github;
  if (!github) throw new ConvexError("Connect GitHub to continue.");
  const gh = await resolveGithubToken(userId, github, async (tokens) => {
    await ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: github.installationId, ...tokens });
  }).catch(() => null);
  if (!gh) throw new ConvexError("Reconnect GitHub to continue.");
  if (!saved.convex) throw new ConvexError("Connect Convex to continue.");
  const cx = await resolveConvexToken(userId, saved.convex).catch(() => null);
  if (!cx) throw new ConvexError("Reconnect Convex to continue.");

  return async (): Promise<Record<string, string>> => {
    const key = await ctx.runAction(internal.platformKeys.issueV2, { userId });
    await ctx.scheduler.runAfter(3_600_000, internal.platformKeys.revokeV2, { userId, grantId: key.id });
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

const isBoatMissing = (err: unknown) => {
  const b = boatError(err);
  return b !== null && ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) || b.status === 410);
};

async function ensureBoat(ctx: ActionCtx, ref: SandboxRef, halted: () => Promise<boolean>) {
  let row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  let kind: "warm" | "create" | "recreate" | "resume" = "warm";
  const boot = async (k: "create" | "recreate" | "resume") => {
    if (k === "recreate") await boat.destroy(ctx, ref).catch((e) => { if (!isBoatMissing(e)) throw e; });
    kind = k;
    return k === "resume"
      ? boat.resume(ctx, { ...ref, options: { ...BOAT_OPTS } })
      : boat.create(ctx, { ...ref, options: { ...BOAT_OPTS, from: SANDBOX_SNAPSHOT } });
  };
  if (!row?.sandboxId) row = await boot("create");
  else if (READY_STATES.has(row.state)) {
    try { row = await boat.refresh(ctx, ref); } catch (e) { if (!isBoatMissing(e)) throw e; row = await boot("recreate"); }
  }
  if (BROKEN_STATES.has(row.state)) row = await boot("recreate");

  for (let delay = 250, deadline = Date.now() + 180_000; !READY_STATES.has(row.state); ) {
    if (await halted()) return { ready: false as const };
    if (BROKEN_STATES.has(row.state)) throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat");
    if (row.state === "archived") {
      try { row = await boot("resume"); } catch (e) { if (!isBoatMissing(e)) throw e; row = await boot("recreate"); }
    } else {
      await sleep(delay);
      delay = Math.min(2_000, delay * 2);
      row = (await ctx.runQuery(components.boat.sandboxes.get, ref))!;
    }
  }

  const peachKey = env.PEACH_API_KEY?.trim();
  const keyB64 = peachKey ? Buffer.from(peachKey, "utf8").toString("base64") : undefined;
  const now = Date.now();
  let peachReady: Promise<void> | undefined;
  if (kind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    const cmds = [
      ...(keyB64 ? [`if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi`] : []),
      buildBackgroundToolchainSyncCommand(keyB64),
    ];
    peachReady = boat.exec(ctx, { ...ref, command: cmds.join("\n"), timeoutSeconds: 25 }).then(() => undefined, () => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = boat.exec(ctx, { ...ref, command: buildBackgroundToolchainSyncCommand(keyB64), timeoutSeconds: 10 }).then(() => undefined, () => undefined);
  }
  return { ready: true as const, peachReady };
}

function getCubicleClient() {
  const apiKey = env.CUBICLE_API_KEY?.trim() ?? "";
  if (!apiKey) throw new ConvexError("CUBICLE_API_KEY is required when DISPOSABL_SANDBOX_PROVIDER=cubicle.");
  return new CubicleClient({ apiKey, apiUrl: env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL, org: env.CUBICLE_ORG?.trim() || undefined });
}

function getCubicleConfig(): { size: CubicleBoxSize; baseImage: CubicleBaseImage } {
  const size = (env.CUBICLE_SANDBOX_SIZE?.trim().toLowerCase() || "default") as CubicleBoxSize;
  if (!["small", "default", "large", "xlarge"].includes(size)) throw new ConvexError(`Invalid CUBICLE_SANDBOX_SIZE "${size}".`);
  const baseImage = (env.CUBICLE_BASE_IMAGE?.trim().toLowerCase() || "ubuntu-ci") as CubicleBaseImage;
  if (!["debian-desktop", "debian-cloud", "omarchy-desktop", "ubuntu-ci"].includes(baseImage)) throw new ConvexError(`Invalid CUBICLE_BASE_IMAGE "${baseImage}".`);
  return { size, baseImage };
}

async function getCubicle(ref: SandboxRef) {
  const box = await getCubicleClient().getBox(cubicleBoxRef(cubicleBoxName(ref.ownerId, ref.key), env.CUBICLE_ORG));
  if (box && box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  return box;
}

async function createCubicle(ref: SandboxRef, sessionId: string): Promise<CubicleBox> {
  const client = getCubicleClient();
  const params = { name: cubicleBoxName(ref.ownerId, ref.key), pauseOnIdleSeconds: 3600, wait: true };
  const labels = { app: "disposabl", owner: ref.ownerId, session: sessionId };
  const template = cubicleBoxRef(cubicleTemplateBoxName(SANDBOX_SNAPSHOT), env.CUBICLE_ORG);
  let includeMemory = true;
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.forkBox(template, { ...params, labels: { ...TEMPLATE_CLEANUP_LABELS, ...labels }, includeMemory });
    } catch (error) {
      const c = cubicleError(error);
      if (c?.reason === "name_taken") {
        const existing = await getCubicle(ref);
        if (existing) return existing;
      }
      if (includeMemory && isIncompatibleMemoryError(error)) { includeMemory = false; continue; }
      if (c?.reason === "box_busy" && attempt < 2) { await sleep(1500); continue; }
      const canFallback = c !== null && (c.status === 404 || c.status === 503 || (c.status === 409 && c.reason === "box_busy") || (c.status === 403 && c.code === "plan_required"));
      if (!canFallback) throw error;
      break;
    }
  }
  const box = await client.createBox({ ...params, labels, ...getCubicleConfig() });
  try {
    const cmd = [
      "set -euo pipefail",
      `TMP_SETUP="$(mktemp /tmp/setup-disposabl.XXXXXX)"`,
      `trap 'rm -f "$TMP_SETUP"' EXIT`,
      `curl -fsSL --retry 2 --connect-timeout 15 '${CUBICLE_SETUP_URL}' -o "$TMP_SETUP"`,
      `chmod 0755 "$TMP_SETUP"`,
      `sudo env SANDBOX_USER=cubicle PEACH_CANVAS_URL='${CUBICLE_CANVAS_URL}' bash "$TMP_SETUP"`,
    ].join("\n");
    const res = await client.execCommand(box.id, { argv: ["bash", "-lc", cmd], timeoutSeconds: 480 });
    if (res.exitCode !== 0 || res.timedOut) throw new Error(`Cubicle bootstrap failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).slice(-600)}`);
  } catch (err) {
    await client.deleteBox(box.id).catch(() => {});
    throw err;
  }
  return box;
}

async function ensureCubicle(ref: SandboxRef, halted: () => Promise<boolean>, sessionId?: string) {
  const client = getCubicleClient();
  const existing = await getCubicle(ref);
  const sid = sessionId ?? crypto.randomUUID();
  let box = existing ?? (await createCubicle(ref, sid));
  if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  if (box.state === "paused") {
    try { box = await client.startBox(box.id, { wait: true }); } catch (error) {
      if (!isIncompatibleMemoryError(error)) throw error;
      await client.pauseBox(box.id, { includeMemory: false, wait: true });
      box = await client.startBox(box.id, { wait: true });
    }
  }
  if (box.state !== "running") {
    const ready = await client.waitForBoxState(box.id, CUBICLE_RUNNING, { halted });
    if (!ready || ready.state !== "running") throw new ConvexError("Cubicle could not start.");
    box = ready;
  }
  if (existing?.state === "paused" || !box.labels.session) {
    box = await client.updateBox(box.id, { labels: { session: sid } });
  }
  if (existing?.state !== "running") {
    const key = env.PEACH_API_KEY?.trim() || "";
    if (key) await client.writeFile(box.id, CUBICLE_PEACH_KEY_FILE, key, "utf8");
    const cmds = [
      ...(key
        ? [
            `trap 'rm -f ${CUBICLE_PEACH_KEY_FILE}' EXIT`,
            `chmod 0600 ${CUBICLE_PEACH_KEY_FILE}`,
            `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < ${CUBICLE_PEACH_KEY_FILE}; fi`,
          ]
        : []),
      buildBackgroundToolchainSyncCommand(undefined, key ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined),
    ];
    await client.execCommand(box.id, { argv: ["bash", "-lc", cmds.join("\n")], timeoutSeconds: 25 });
  }
  return box;
}

async function runViaSsh(opts: { sshHost: string; sshUser: string; sshHostKey?: string; command: string; timeoutSeconds: number; signal: AbortSignal; secrets: string[] }): Promise<SandboxExecResult> {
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

async function stopProvider(ctx: ActionCtx, ref: SandboxRef, provider: SandboxProvider, existing?: CubicleBox | null) {
  if (provider === "cubicle") {
    const client = getCubicleClient();
    const box = existing ?? (await getCubicle(ref));
    if (!box) return;
    if (box.labels.session) await client.updateBox(box.id, { labels: { session: null } }).catch(() => {});
    if (box.state !== "paused") await client.pauseBox(box.id, { includeMemory: true, wait: true });
  } else {
    await boat.stop(ctx, ref).catch((e) => {
      if (!isBoatMissing(e)) throw e;
    });
  }
}

export function createShell({ ctx, userId, login, isHalted }: ShellOptions) {
  const ref = sandboxRefFor(userId);
  const provider = getSandboxProvider();
  async function prepare() {
    let wasRunning: boolean;
    let sessionId: string | undefined;
    if (provider === "cubicle") {
      const existing = await getCubicle(ref).catch(() => null);
      wasRunning = Boolean(existing?.state === "running" && existing.labels.session);
      if (!wasRunning) sessionId = crypto.randomUUID();
    } else {
      const existing = await ctx.runQuery(components.boat.sandboxes.get, ref);
      wasRunning = Boolean(existing?.sandboxId && READY_STATES.has(existing.state));
    }
    if (!wasRunning) {
      const now = Date.now();
      const slot = Math.floor(now / SLOT_MS) + 1;
      const delayMs = Math.max(60_000, slot * SLOT_MS - now);
      await ctx.scheduler.runAfter(delayMs, internal.v2.agent.sandbox.tick, {
        userId,
        provider,
        slot,
        ...(sessionId ? { sinceMs: now, sessionId } : {}),
      });
    }
    let box: CubicleBox | null = null;
    try {
      box = provider === "cubicle" ? await ensureCubicle(ref, isHalted, sessionId) : null;
      if (!box) {
        const b = await ensureBoat(ctx, ref, isHalted);
        if (!b.ready) throw new ConvexError("Sandbox startup cancelled.");
        await b.peachReady;
      }
      if (await isHalted()) throw new ConvexError("Sandbox startup cancelled.");
      return { box, env: await login() };
    } catch (err) {
      session = undefined;
      if (!wasRunning) await stopProvider(ctx, ref, provider, box).catch(() => {});
      throw err;
    }
  }
  let session: ReturnType<typeof prepare> | undefined;
  return async (input: BashToolInput, signal: AbortSignal) => {
    const guard = async () => {
      signal.throwIfAborted();
      if (await isHalted()) throw new ConvexError("Stopped before command started.");
      await checkCredits(ctx, userId);
    };
    await guard();
    const { box, env: sessionEnv } = await (session ??= prepare());
    await guard();
    signal.throwIfAborted();
    const timeoutSeconds = clampTimeout(input.timeoutSeconds);
    const wrapped = wrapShellCommand(input.command, input);
    const secrets = collectSecrets(sessionEnv);
    let result: SandboxExecResult;
    if (box) {
      if (input.transport === "ssh") {
        if (!box.ssh.host) throw new ConvexError("SSH is not enabled for this box.");
        const exports = Object.entries(sessionEnv).map(([k, val]) => `export ${k}=${quote(val)}`).join("\n");
        result = await runViaSsh({ sshHost: box.ssh.host, sshUser: box.ssh.user, sshHostKey: box.ssh.hostKey ?? undefined, timeoutSeconds, signal, secrets, command: `${exports}\n${wrapped}` });
      } else {
        result = await getCubicleClient().execCommand(box.id, { argv: ["bash", "-lc", wrapped], env: sessionEnv, timeoutSeconds, signal });
      }
    } else {
      await boat.update(ctx, { ...ref, ttlSeconds: BOAT_OPTS.ttlSeconds }).catch(() => {});
      const r = await boat.exec(ctx, { ...ref, env: sessionEnv, command: wrapped, timeoutSeconds });
      result = { exitCode: r.exitCode ?? (r.timedOut ? 124 : 1), timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr };
    }
    const clean = (text: string) => trimOutput(redactText(text, secrets));
    return { provider, exitCode: result.exitCode, timedOut: result.timedOut, stdout: clean(result.stdout), stderr: clean(result.stderr) };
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
    const { userId, provider, slot, sinceMs, sessionId, retry = false } = args;
    const ref = sandboxRefFor(userId);
    const reschedule = () =>
      ctx.scheduler.runAfter(60_000, internal.v2.agent.sandbox.tick, { ...args, retry: true });

    let running: boolean;
    let minutes: number;
    let nextSinceMs: number | undefined;
    try {
      if (provider === "cubicle") {
        const box = await getCubicle(ref);
        if (!box || box.state === "paused" || box.state === "failed") {
          await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
          return;
        }
        if (box.state !== "running") {
          await reschedule();
          return;
        }
        // Ignore stale ticks left over from an earlier stopped/resumed Cubicle session.
        if (!sessionId || box.labels.session !== sessionId) return;
        const startMs = sinceMs ?? (slot - 1) * SLOT_MS;
        const endMs = Math.max(startMs + 60_000, slot * SLOT_MS);
        running = true;
        minutes = Math.max(0, (endMs - startMs) / 60_000);
        nextSinceMs = endMs;
      } else {
        const existing = await ctx.runQuery(components.boat.sandboxes.get, ref);
        if (!existing) {
          await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
          return;
        }
        if (!existing.sandboxId) {
          if (existing.state === "creating") await reschedule();
          else await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
          return;
        }
        try {
          const usage = await boat.usage(ctx, {
            ...ref,
            since: new Date((slot - 1) * SLOT_MS).toISOString(),
            until: new Date(slot * SLOT_MS).toISOString(),
          });
          running = usage.running;
          minutes = Math.max(0, usage.seconds) / 60;
        } catch (err) {
          if (isBoatMissing(err)) {
            await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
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
      let outOfCredits = false;
      let checkedBalance = false;
      if (minutes > 0) {
        const costNanos = Math.max(1, Math.round(minutes * CREDIT));
        const key = sessionId ? `sandbox-${sessionId}-${slot}` : `sandbox-${slot}`;
        const admission = await budget.begin(ctx, {
          userId,
          model: `${provider}/sandbox-compute`,
          action: "agent.v2.sandbox",
          tags: [{ dimension: "kind", value: "compute" }],
          estimatedCostNanos: costNanos,
          idempotencyKey: `v2:${userId}:${key}`,
        });
        if (admission.allowed && admission.reused && !retry) return;
        if (!admission.allowed) {
          outOfCredits = true;
        } else {
          await budget.settle(ctx, { requestId: admission.requestId, costNanos });
          const deducted = await ctx.runAction(internal.stores.deductCredits, {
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
        await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
        return;
      }

      if (!outOfCredits && !checkedBalance) {
        const balance = await ctx.runAction(internal.stores.checkCredits, { userId, required: 1e-6 });
        if (balance.enabled && !balance.allowed && balance.balance <= 0) outOfCredits = true;
      }

      if (outOfCredits) {
        await ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.stop, { userId, provider });
      } else {
        const nextSlot = slot + 1;
        const delayMs = Math.max(60_000, nextSlot * SLOT_MS - Date.now());
        await ctx.scheduler.runAfter(delayMs, internal.v2.agent.sandbox.tick, {
          userId,
          provider,
          slot: nextSlot,
          ...(sessionId ? { sinceMs: nextSinceMs, sessionId } : {}),
        });
      }
    } catch {
      await reschedule();
    }
  },
});

export const stop = internalAction({
  args: { userId: v.id("users"), provider: v.union(v.literal("boat"), v.literal("cubicle")) },
  handler: async (ctx, args): Promise<void> => {
    try {
      await stopProvider(ctx, sandboxRefFor(args.userId), args.provider);
      await ctx.runMutation(internal.platformKeys.revokeV2, { userId: args.userId });
    } catch {
      await ctx.scheduler.runAfter(60_000, internal.v2.agent.sandbox.stop, args);
    }
  },
});

export function createBashTool(options: ShellOptions): FxHostTool<BashToolInput> {
  const provider = getSandboxProvider();
  const run = createShell(options);
  return {
    name: "bash",
    description:
      provider === "cubicle"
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
    execute: (input, { signal }) => run(input, signal),
  };
}
