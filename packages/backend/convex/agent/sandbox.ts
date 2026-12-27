"use node";
import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { ConvexError, v } from "convex/values";
import type { FxHostTool, FxToolResult } from "libfx";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../_generated/server";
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
} from "./cubicleClient";
import {
  BROKEN_SANDBOX_STATES,
  formatProviderLabel,
  getActiveSnapshot,
  getSandboxProvider,
  PAUSED_SANDBOX_STATES,
  READY_SANDBOX_STATES,
  SANDBOX_SNAPSHOT,
  sandboxRefFor,
  type SandboxProvider,
} from "./sandboxProvider";
import {
  buildBackgroundToolchainSyncCommand,
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
  TOOLCHAIN_SYNC_VERSION,
} from "./toolchainSync";
import { resolveConvexToken } from "../lib/convex";
import { resolveGithubToken } from "../lib/github";
import { budget, checkCredits, CREDIT, OUT_OF_CREDITS_MESSAGE, toCredits } from "../billing";

export { getSandboxProvider, type SandboxProvider };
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

const SLOT_MINUTES = 10;
const SLOT_MS = SLOT_MINUTES * 60_000;
export const SANDBOX_IDLE_SECONDS = 600;
const BOAT_OPTS = { type: "default", noEnv: true, ttlSeconds: SANDBOX_IDLE_SECONDS } as const;
const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_VIEW_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BOAT_WRITE_BYTES = 5 * 1024 * 1024;
const READY_STATES = READY_SANDBOX_STATES;
const BROKEN_STATES = BROKEN_SANDBOX_STATES;
const CUBICLE_RUNNING = new Set<CubicleBoxState>(["running"]);
const CUBICLE_PAUSED_OR_RUNNING = new Set<CubicleBoxState>(["paused", "running"]);
const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
const CANVAS_PREVIEW_CACHE_FILE = "/dev/shm/.disposabl-canvas-preview.json";
const SANDBOX_SETUP_URL = "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const DISPOSABL_CANVAS_URL = "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/disposabl-canvas.ts";
const DEFAULT_CANVAS_TTL_SECONDS = SANDBOX_IDLE_SECONDS;
const SETUP_SHA_FILE = "/var/lib/disposabl/setup.sha";
const TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null, template: null, snapshot: null, one_version: null, peach_cli: null, peach_runtime: null, sync_version: null, setup_sha: null,
};
const GH_CRED_HELPER = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

const boat = new Boat(components.boat);
const lastWarmSyncAt = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quote = (val: string) => `'${val.replace(/'/g, "'\\''")}'`;
const clampTimeout = (s?: number) => Math.max(5, Math.min(600, Math.floor(s ?? 300)));

function buildEnvFile(envMap: Record<string, string>): string {
  return Object.entries(envMap)
    .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    .map(([k, val]) => `export ${k}=${quote(val)}`)
    .join("\n");
}

export const detectImageMime = (b: Uint8Array): string | null =>
  b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    ? "image/png"
    : b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
      ? "image/jpeg"
      : b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38
        ? "image/gif"
        : b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
          ? "image/webp"
          : null;

function resolveSandboxPath(rawPath: string, provider: SandboxProvider): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) throw new ConvexError("Invalid image path.");
  const home = provider === "cubicle" ? "/home/cubicle" : "/home/user";
  const expanded = trimmed === "~" ? home : trimmed.startsWith("~/") ? `${home}/${trimmed.slice(2)}` : trimmed;
  return expanded.startsWith("/") ? posix.normalize(expanded) : posix.normalize(`${home}/${expanded}`);
}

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
  const saved = await ctx.runQuery(internal.connections.internal.getAccountRow, { userId });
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
    const key = await ctx.runAction(internal.platformKeys.issueSandboxKey, { userId });
    await ctx.scheduler.runAfter(3_600_000, internal.platformKeys.revokeSandboxKey, { userId, grantId: key.id });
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

async function ensureBoat(
  ctx: ActionCtx,
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (sessionId?: string, opts?: { warm?: boolean }) => Promise<void>,
) {
  let row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  let kind: "warm" | "create" | "recreate" | "resume" = "warm";
  const boot = async (k: "create" | "recreate" | "resume") => {
    await onStarting();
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

  if (kind === "warm") await onStarting(undefined, { warm: true });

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
  const params = { name: cubicleBoxName(ref.ownerId, ref.key), pauseOnIdleSeconds: SANDBOX_IDLE_SECONDS, wait: true };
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
      `curl -fsSL --retry 2 --connect-timeout 15 '${SANDBOX_SETUP_URL}' -o "$TMP_SETUP"`,
      `chmod 0755 "$TMP_SETUP"`,
      `sudo env SANDBOX_USER=cubicle DISPOSABL_CANVAS_URL='${DISPOSABL_CANVAS_URL}' bash "$TMP_SETUP"`,
    ].join("\n");
    const res = await client.execCommand(box.id, { argv: ["bash", "-lc", cmd], timeoutSeconds: 480 });
    if (res.exitCode !== 0 || res.timedOut) throw new Error(`Cubicle bootstrap failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).slice(-600)}`);
  } catch (err) {
    await client.deleteBox(box.id).catch(() => {});
    throw err;
  }
  return box;
}

async function ensureCubicle(
  ref: SandboxRef,
  halted: () => Promise<boolean>,
  onStarting: (sessionId: string) => Promise<void>,
) {
  const client = getCubicleClient();
  const existing = await getCubicle(ref);
  const sid = crypto.randomUUID();
  if (!existing || existing.state !== "running" || !existing.labels.session) {
    await onStarting(sid);
  }
  let box = existing ?? (await createCubicle(ref, sid));
  if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  if (box.state === "pausing") {
    const settled = await client.waitForBoxState(box.id, CUBICLE_PAUSED_OR_RUNNING, { halted });
    if (settled) box = settled;
  }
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
  const needsSession = existing?.state !== "running" || !box.labels.session;
  const needsIdleCap =
    existing?.state !== "running" &&
    (box.pauseOnIdleSeconds === null || box.pauseOnIdleSeconds > SANDBOX_IDLE_SECONDS);
  if (needsSession || needsIdleCap) {
    box = await client.updateBox(box.id, {
      ...(needsSession ? { labels: { session: sid } } : {}),
      ...(needsIdleCap ? { pauseOnIdleSeconds: SANDBOX_IDLE_SECONDS } : {}),
    });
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

async function stopProvider(
  ctx: ActionCtx,
  ref: SandboxRef,
  provider: SandboxProvider,
  existing?: CubicleBox | null,
  expectedSessionId?: string,
): Promise<boolean> {
  if (provider === "cubicle") {
    const client = getCubicleClient();
    const box = expectedSessionId ? await getCubicle(ref) : (existing ?? (await getCubicle(ref)));
    if (!box) return false;
    if (expectedSessionId && box.labels.session !== expectedSessionId) return false;
    // Pause directly without clearing labels.session afterward (tick ignores paused boxes, and
    // ensureCubicle always writes a fresh session ID whenever resuming from non-running states).
    if (box.state !== "paused") await client.pauseBox(box.id, { includeMemory: true, wait: true });
    return true;
  }
  await boat.stop(ctx, ref).catch((e) => {
    if (!isBoatMissing(e)) throw e;
  });
  return true;
}

function createSessionManager({ ctx, userId, login, isHalted }: ShellOptions) {
  const ref = sandboxRefFor(userId);
  const provider = getSandboxProvider();
  async function prepare() {
    let started = false;
    let tickScheduled = false;
    const onStarting = async (sessionId?: string, opts?: { warm?: boolean }) => {
      if (!opts?.warm) started = true;
      if (tickScheduled) return;
      tickScheduled = true;
      const now = Date.now();
      const slot = Math.floor(now / SLOT_MS) + 1;
      const delayMs = Math.max(60_000, slot * SLOT_MS - now);
      await ctx.scheduler.runAfter(delayMs, internal.agent.sandbox.tick, {
        userId,
        provider,
        slot,
        ...(sessionId ? { sinceMs: now, sessionId } : {}),
      });
    };
    let box: CubicleBox | null = null;
    try {
      box = provider === "cubicle" ? await ensureCubicle(ref, isHalted, onStarting) : null;
      if (!box) {
        const b = await ensureBoat(ctx, ref, isHalted, onStarting);
        if (!b.ready) throw new ConvexError("Sandbox startup cancelled.");
        await b.peachReady;
      }
      if (await isHalted()) throw new ConvexError("Sandbox startup cancelled.");
      return { box, env: await login() };
    } catch (err) {
      session = undefined;
      if (started) await stopProvider(ctx, ref, provider, box).catch(() => {});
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
  return {
    ref,
    provider,
    guardHalted,
    guard,
    ensure: () => (session ??= prepare()),
  };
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
  const timeoutSeconds = clampTimeout(input.timeoutSeconds);
  const wrapped = wrapShellCommand(input.command, input);
  const secrets = collectSecrets(sessionEnv);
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
      // Stage credentials in tmpfs via /files rather than execCommand's `env` payload,
      // because Cubicle retains unredacted command history org-wide for 7 days.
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
  const clean = (text: string) => trimOutput(redactText(text, secrets));
  return { provider, exitCode: result.exitCode, timedOut: result.timedOut, stdout: clean(result.stdout), stderr: clean(result.stderr) };
}

export function createShell(options: ShellOptions) {
  const mgr = createSessionManager(options);
  return async (input: BashToolInput, signal: AbortSignal) => {
    await mgr.guard(signal);
    const { box, env: sessionEnv } = await mgr.ensure();
    await mgr.guard(signal);
    signal.throwIfAborted();
    return execSessionCommand(options.ctx, mgr.ref, mgr.provider, box, sessionEnv, input, signal);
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
      ctx.scheduler.runAfter(60_000, internal.agent.sandbox.tick, { ...args, retry: true });

    let running: boolean;
    let minutes: number;
    let nextSinceMs: number | undefined;
    try {
      if (provider === "cubicle") {
        const box = await getCubicle(ref);
        if (!box || box.state === "paused" || box.state === "failed") {
          await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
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
          await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
          return;
        }
        if (!existing.sandboxId) {
          if (existing.state === "creating") await reschedule();
          else await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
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
            await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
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
        await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
        return;
      }

      if (!outOfCredits && !checkedBalance) {
        const balance = await ctx.runAction(internal.payments.checkCredits, { userId, required: 1e-6 });
        if (balance.enabled && !balance.allowed && balance.balance <= 0) outOfCredits = true;
      }

      if (outOfCredits) {
        await ctx.scheduler.runAfter(0, internal.agent.sandbox.stop, {
          userId,
          provider,
          ...(sessionId ? { sessionId } : {}),
          reason: "out_of_credits",
        });
      } else {
        const nextSlot = slot + 1;
        const delayMs = Math.max(60_000, nextSlot * SLOT_MS - Date.now());
        await ctx.scheduler.runAfter(delayMs, internal.agent.sandbox.tick, {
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
  args: {
    userId: v.id("users"),
    provider: v.union(v.literal("boat"), v.literal("cubicle")),
    sessionId: v.optional(v.string()),
    reason: v.optional(v.literal("out_of_credits")),
  },
  handler: async (ctx, args): Promise<void> => {
    try {
      if (args.reason === "out_of_credits") {
        // Re-check credits before stopping/retrying so a user who topped up is never interrupted by a stale retry.
        const balance = await ctx.runAction(internal.payments.checkCredits, { userId: args.userId, required: 1e-6 });
        if (!balance.enabled || balance.allowed || balance.balance > 0) {
          // Restore periodic compute checks/billing in case the sandbox stayed running while the stop retried.
          const now = Date.now();
          const nextSlot = Math.floor(now / SLOT_MS) + 1;
          const delayMs = Math.max(60_000, nextSlot * SLOT_MS - now);
          await ctx.scheduler.runAfter(delayMs, internal.agent.sandbox.tick, {
            userId: args.userId,
            provider: args.provider,
            slot: nextSlot,
            ...(args.sessionId ? { sinceMs: now, sessionId: args.sessionId } : {}),
          });
          return;
        }
      }
      const stopped = await stopProvider(
        ctx,
        sandboxRefFor(args.userId),
        args.provider,
        undefined,
        args.sessionId,
      );
      if (stopped) {
        await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId: args.userId });
      }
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

function parseProbe(output: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

const extractSemver = (raw: string | undefined, pattern: RegExp) => raw?.match(pattern)?.[1] ?? "none";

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

export async function waitForBoatTemplateReady<T extends BoatTemplateRow>(
  initial: T,
  poll: () => Promise<T | null>,
  opts?: { timeoutMs?: number; initialDelayMs?: number; maxDelayMs?: number; sleepFn?: (ms: number) => Promise<void> },
): Promise<T> {
  const timeoutMs = opts?.timeoutMs ?? 180_000;
  const maxDelayMs = opts?.maxDelayMs ?? 2_000;
  const wait = opts?.sleepFn ?? sleep;
  let row = initial;
  for (let delay = opts?.initialDelayMs ?? 250, deadline = Date.now() + timeoutMs; !READY_STATES.has(row.state); ) {
    if (BROKEN_STATES.has(row.state)) {
      throw new Error(`Boat template sandbox entered ${row.state}: ${row.lastError ?? ""}`);
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for Boat template sandbox");
    await wait(delay);
    delay = Math.min(maxDelayMs, delay * 2);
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
  handler: async (
    ctx,
    { force = false },
  ): Promise<{ provider: "boat"; skipped?: boolean; reason?: string; updated?: boolean; firstSetup?: boolean; oneVersion?: string; peachCli?: string; peachRuntime?: string; setupSha?: string }> => {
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
      const before = parseProbe(beforeRaw);
      const needsFullSetup =
        !hasSnapshot || force || before.SETUP_SHA !== setupSha || !before.PW || before.PW === "none" || before.ONE === "none" || before.PEACH === "none";

      await boat.writeFile(ctx, { ...ref, path: "/tmp/disposabl-toolchain-sync", content: SANDBOX_TOOLCHAIN_SYNC_SCRIPT, encoding: "utf8" });
      if (needsFullSetup) {
        await Promise.all([
          boat.writeFile(ctx, { ...ref, path: "/tmp/setup-disposabl-sandbox.sh", content: setupScript, encoding: "utf8" }),
          boat.writeFile(ctx, { ...ref, path: "/tmp/disposabl-canvas.ts", content: canvasScript, encoding: "utf8" }),
        ]);
      }
      const peachKey = env.PEACH_API_KEY?.trim() || "";
      if (peachKey) await boat.writeFile(ctx, { ...ref, path: TEMPLATE_PEACH_KEY_FILE, content: peachKey, encoding: "utf8" });

      await execBoatOrThrow(
        ctx,
        ref,
        buildTemplateSyncCommand({ user: "user", needsFullSetup, setupSha, hasPeachKey: Boolean(peachKey) }),
        300,
      );

      const afterRaw = await execBoatOrThrow(ctx, ref, TEMPLATE_PROBE_CMD, 60);
      const after = parseProbe(afterRaw);
      const oneVersion = extractSemver(after.ONE, /v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/);
      const peachCli = extractSemver(after.PEACH, /peach\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);
      const peachRuntime = extractSemver(after.PEACH, /runtime\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);

      if (!force && hasSnapshot && beforeRaw === afterRaw) {
        return { provider: "boat", updated: false, firstSetup: false, oneVersion, peachCli, peachRuntime, setupSha };
      }

      // Hand snapshot polling and temp-sandbox destruction to a separate action so snapshot saves can exceed a single action cleanly.
      await boat.saveSnapshot(ctx, { ...ref, name: SANDBOX_SNAPSHOT });
      await ctx.scheduler.runAfter(5_000, internal.agent.sandbox.finishBoatTemplateSnapshot, {
        refKey: ref.key,
        startedAt: Date.now(),
      });
      handedOff = true;
      return { provider: "boat", updated: true, firstSetup: !hasSnapshot, oneVersion, peachCli, peachRuntime, setupSha };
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
      const scrub = await client.execCommand(box.id, { argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD], timeoutSeconds: 30 });
      if (scrub.exitCode !== 0 || scrub.timedOut) {
        throw new Error(`Cubicle template scrub failed (exit=${scrub.exitCode}, timedOut=${scrub.timedOut})`);
      }
      await client.pauseBox(box.id, { includeMemory: false, wait: true });
    } catch {
      if (attempt < 10) {
        await ctx.scheduler.runAfter(Math.min(300_000, 30_000 * (attempt + 1)), internal.agent.sandbox.cleanupCubicleTemplate, {
          boxId,
          deleteBox,
          attempt: attempt + 1,
        });
      }
    }
  },
});

export const refreshCubicleTemplate = internalAction({
  args: { force: v.optional(v.boolean()) },
  handler: async (
    ctx,
    { force = false },
  ): Promise<{ provider: "cubicle"; skipped?: boolean; reason?: string; updated?: boolean; firstSetup?: boolean; oneVersion?: string; peachCli?: string; peachRuntime?: string; setupSha?: string }> => {
    if (!env.CUBICLE_API_KEY?.trim()) return { provider: "cubicle", skipped: true, reason: "CUBICLE_API_KEY not configured" };
    // Fetch setup assets before creating/starting the Box so fetch errors never leave a bare template behind.
    const { setupScript, canvasScript, setupSha } = await fetchSetupAssets();
    const client = getCubicleClient();
    const envName = SANDBOX_SNAPSHOT.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    const templateBoxName = cubicleTemplateBoxName(envName);
    const boxRef = cubicleBoxRef(templateBoxName, env.CUBICLE_ORG);

    let box = await client.getBox(boxRef);
    const isNew = !box;
    let wasMemorySaved = false;
    if (!box) {
      box = await client.createBox({
        name: templateBoxName,
        ...getCubicleConfig(),
        pauseOnIdleSeconds: 1800,
        labels: { app: "disposabl", role: "template", template: envName },
        wait: true,
      });
    } else {
      if (!force && box.state === "running") {
        return { provider: "cubicle", skipped: true, reason: "already_running" };
      }
      wasMemorySaved = Boolean(box.memorySaved);
      if (box.state === "paused" || box.state === "failed") {
        try {
          box = await client.startBox(box.id, { wait: true });
        } catch (err) {
          if (!isIncompatibleMemoryError(err)) throw err;
          await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => {});
          wasMemorySaved = false;
          box = await client.startBox(box.id, { wait: true });
        }
      }
    }

    const boxId = box.id;
    // Safety net scheduled strictly past Convex's 25-minute Node 26 action limit so cleanup never interrupts a live refresh.
    const safetyJobId = await ctx.scheduler.runAfter(26 * 60_000, internal.agent.sandbox.cleanupCubicleTemplate, {
      boxId,
      deleteBox: isNew,
    });
    let safeForMemoryPause = false;
    let keyWritten = false;
    let pauseFailed = false;
    let outcome:
      | { provider: "cubicle"; updated: boolean; firstSetup: boolean; oneVersion: string; peachCli: string; peachRuntime: string; setupSha: string }
      | undefined;
    try {
      if (box.state !== "running") {
        const ready = await client.waitForBoxState(boxId, CUBICLE_RUNNING, { timeoutMs: 120_000 });
        if (!ready || ready.state !== "running") throw new Error(`Cubicle template ${templateBoxName} failed to start (${ready?.state ?? "missing"}).`);
        box = ready;
      }

      // Best-effort cleanup of legacy Cubicle snapshots replaced by the memory-paused template Box.
      const snapshots = await client.listSnapshots({ limit: 100 }).catch(() => []);
      for (const snap of snapshots) {
        if (snap.state !== "pending" && (snap.name === envName || snap.box?.name === templateBoxName || snap.box?.id === boxId)) {
          await client.deleteSnapshot(snap.id).catch(() => {});
        }
      }

      const exec = async (cmd: string, timeoutSeconds: number) => {
        const res = await client.execCommand(boxId, { argv: ["bash", "-lc", cmd], timeoutSeconds });
        if (res.exitCode !== 0 || res.timedOut) {
          throw new Error(`Cubicle template command failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-800)}`);
        }
        return res.stdout.trim();
      };

      const beforeRaw = await exec(TEMPLATE_PROBE_CMD, 60);
      const before = parseProbe(beforeRaw);
      const needsFullSetup =
        isNew || force || box.labels.setup_sha !== setupSha || before.SETUP_SHA !== setupSha || !before.PW || before.PW === "none" || before.ONE === "none" || before.PEACH === "none";

      await client.writeFile(boxId, "/tmp/disposabl-toolchain-sync", SANDBOX_TOOLCHAIN_SYNC_SCRIPT, "utf8");
      if (needsFullSetup) {
        await Promise.all([
          client.writeFile(boxId, "/tmp/setup-disposabl-sandbox.sh", setupScript, "utf8"),
          client.writeFile(boxId, "/tmp/disposabl-canvas.ts", canvasScript, "utf8"),
        ]);
      }
      const peachKey = env.PEACH_API_KEY?.trim() || "";
      if (peachKey) {
        keyWritten = true;
        await client.writeFile(boxId, TEMPLATE_PEACH_KEY_FILE, peachKey, "utf8");
      }

      await exec(buildTemplateSyncCommand({ user: "cubicle", needsFullSetup, setupSha, hasPeachKey: Boolean(peachKey) }), 300);
      safeForMemoryPause = true;

      const afterRaw = await exec(TEMPLATE_PROBE_CMD, 60);
      const after = parseProbe(afterRaw);
      const oneVersion = extractSemver(after.ONE, /v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/);
      const peachCli = extractSemver(after.PEACH, /peach\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);
      const peachRuntime = extractSemver(after.PEACH, /runtime\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);

      const unchanged =
        !force &&
        !isNew &&
        beforeRaw === afterRaw &&
        wasMemorySaved &&
        box.labels.setup_sha === setupSha &&
        box.labels.one_version === oneVersion &&
        box.labels.peach_cli === peachCli &&
        box.labels.peach_runtime === peachRuntime &&
        box.labels.sync_version === TOOLCHAIN_SYNC_VERSION;

      if (!unchanged) {
        await client.updateBox(boxId, {
          labels: {
            app: "disposabl",
            role: "template",
            template: envName,
            snapshot: null,
            one_version: oneVersion,
            peach_cli: peachCli,
            peach_runtime: peachRuntime,
            sync_version: TOOLCHAIN_SYNC_VERSION,
            setup_sha: setupSha,
          },
        });
      }
      outcome = { provider: "cubicle", updated: !unchanged, firstSetup: isNew, oneVersion, peachCli, peachRuntime, setupSha };
    } finally {
      if (isNew && !safeForMemoryPause) {
        // Never leave an uninitialized base image parked under the canonical template name.
        const deleted = await client.deleteBox(boxId, { wait: true }).then(() => true, () => false);
        if (!deleted) {
          await ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: true });
        }
      } else {
        let scrubOk = safeForMemoryPause;
        if (!safeForMemoryPause) {
          scrubOk = await client
            .execCommand(boxId, { argv: ["bash", "-lc", TEMPLATE_SCRUB_CMD], timeoutSeconds: 30 })
            .then((res) => res.exitCode === 0 && !res.timedOut, () => false);
        }
        if (keyWritten && !scrubOk) {
          // Never pause a template Box while the staged Peach key may still exist on disk.
          await ctx.scheduler.runAfter(30_000, internal.agent.sandbox.cleanupCubicleTemplate, { boxId, deleteBox: false });
          pauseFailed = true;
        } else {
          let paused = await client.pauseBox(boxId, { includeMemory: safeForMemoryPause, wait: true }).catch(() => null);
          if (!paused && safeForMemoryPause) {
            paused = await client.pauseBox(boxId, { includeMemory: false, wait: true }).catch(() => null);
          }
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
    const refs: SandboxRef[] = [
      sandboxRefFor(userId),
      { ownerId: userId, key: `v2:${userId}:${SANDBOX_SNAPSHOT}` },
    ];
    let failed = false;
    for (const ref of refs) {
      if (env.BOAT_API_KEY.trim()) {
        try {
          await boat.destroy(ctx, ref);
        } catch (err) {
          if (!isBoatMissing(err)) failed = true;
        }
      }
      if (env.CUBICLE_API_KEY?.trim()) {
        try {
          const box = await getCubicle(ref);
          if (box) {
            await getCubicleClient().deleteBox(box.id, { wait: false });
          }
        } catch (err) {
          const c = cubicleError(err);
          if (!c || (c.status !== 404 && c.status !== 410)) failed = true;
        }
      }
    }
    if (failed && attempt < 10) {
      await ctx.scheduler.runAfter(
        Math.min(3_600_000, 30_000 * 2 ** attempt),
        internal.agent.sandbox.purgeUserSandboxes,
        { userId, attempt: attempt + 1 },
      );
    }
  },
});

type CachedCanvasPreview = {
  port: number;
  url: string;
  browserUrl: string;
  token: string;
  expiresAt?: string;
};

async function getOrCreateCubicleCanvasPreview(client: CubicleClient, boxId: string) {
  // Reuse active preview credentials stored in box tmpfs so repeated `devices start` calls
  // never rotate the token or disconnect live Canvas browser sessions.
  try {
    const [raw, activePreviews] = await Promise.all([
      client.readFile(boxId, CANVAS_PREVIEW_CACHE_FILE, "utf8").catch(() => null),
      client.listPreviews(boxId).catch(() => []),
    ]);
    if (raw) {
      const cached = JSON.parse(raw) as Partial<CachedCanvasPreview>;
      const validExpiry = !cached.expiresAt || Date.parse(cached.expiresAt) > Date.now() + 60_000;
      const stillActive = activePreviews.some((p) => p.port === 7670 && p.url === cached.url);
      if (cached.port === 7670 && cached.url && cached.browserUrl && cached.token && validExpiry && stillActive) {
        return { url: cached.url, browserUrl: cached.browserUrl, token: cached.token };
      }
    }
  } catch {
    // Fall through and create a fresh preview.
  }
  const created = await client.createPreview(boxId, { port: 7670 });
  const payload: CachedCanvasPreview = {
    port: 7670,
    url: created.url,
    browserUrl: created.browserUrl,
    token: created.token,
    ...(created.expiresAt ? { expiresAt: created.expiresAt } : {}),
  };
  await client.writeFile(boxId, CANVAS_PREVIEW_CACHE_FILE, JSON.stringify(payload), "utf8").catch(() => {});
  return { url: created.url, browserUrl: created.browserUrl, token: created.token };
}

type CanvasHealthSlot = {
  id: string;
  name: string;
  platform: string;
  status: string;
  appLabel: string | null;
  posture: string | null;
};

type CanvasHealthProbe = {
  ready: boolean;
  clients: number;
  tunnels: number[];
  slots: CanvasHealthSlot[];
  verifiedIdle: boolean;
};

const clampCanvasTtl = (rawTtl?: number) =>
  Math.max(300, Math.min(7200, Math.floor(rawTtl ?? DEFAULT_CANVAS_TTL_SECONDS)));

async function probeCanvasHealth(
  ctx: ActionCtx,
  ref: SandboxRef,
  box: CubicleBox | null,
): Promise<CanvasHealthProbe> {
  // Distinguish "Canvas daemon not listening (curl exit 7)" from timeouts, exec failures, or bad JSON.
  const cmd =
    "out=$(curl -sS --max-time 3 http://127.0.0.1:7670/health 2>/dev/null); rc=$?; if [ $rc -eq 0 ]; then printf '%s' \"$out\"; elif [ $rc -eq 7 ]; then printf '__NOT_RUNNING__'; else exit $rc; fi";
  const probe = box
    ? await getCubicleClient().execCommand(box.id, { argv: ["bash", "-lc", cmd], timeoutSeconds: 10 }).catch(() => null)
    : await boat.exec(ctx, { ...ref, command: cmd, timeoutSeconds: 10 }).catch(() => null);
  if (!probe || probe.exitCode !== 0) return { ready: false, clients: 0, tunnels: [], slots: [], verifiedIdle: false };
  const body = probe.stdout.trim();
  if (body === "__NOT_RUNNING__") return { ready: false, clients: 0, tunnels: [], slots: [], verifiedIdle: true };
  if (!body) return { ready: false, clients: 0, tunnels: [], slots: [], verifiedIdle: false };
  try {
    const parsed = JSON.parse(body) as { ok?: unknown; clients?: unknown; tunnels?: unknown; items?: unknown };
    const rawClients = parsed.clients;
    const hasValidClients =
      typeof rawClients === "number" && Number.isFinite(rawClients) && rawClients >= 0;
    const clients = hasValidClients ? Math.floor(rawClients) : 0;
    const rawTunnels = parsed.tunnels;
    const hasValidTunnels = Array.isArray(rawTunnels);
    const tunnels = hasValidTunnels
      ? rawTunnels.filter((port): port is number => typeof port === "number" && Number.isInteger(port))
      : [];
    const slots: CanvasHealthSlot[] = Array.isArray(parsed.items)
      ? parsed.items
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .map((item) => ({
            id: typeof item.id === "string" ? item.id : "",
            name: typeof item.name === "string" ? item.name : "",
            platform: typeof item.platform === "string" ? item.platform : "",
            status: typeof item.status === "string" ? item.status : "idle",
            appLabel: typeof item.appLabel === "string" ? item.appLabel : null,
            posture: typeof item.posture === "string" ? item.posture : null,
          }))
          .filter((slot) => Boolean(slot.id))
      : [];
    const verifiedIdle =
      parsed.ok === true && hasValidClients && hasValidTunnels && clients === 0 && tunnels.length === 0;
    return { ready: parsed.ok === true, clients, tunnels, slots, verifiedIdle };
  } catch {
    return { ready: false, clients: 0, tunnels: [], slots: [], verifiedIdle: false };
  }
}

export async function startCanvasSandbox(ctx: ActionCtx, userId: Id<"users">, rawTtl?: number) {
  const ttlSeconds = clampCanvasTtl(rawTtl);
  await checkCredits(ctx, userId);
  const provider = getSandboxProvider();
  const providerLabel = formatProviderLabel(provider);
  const ref = sandboxRefFor(userId);
  let started = false;
  let tickScheduled = false;
  const onStarting = async (sessionId?: string, opts?: { warm?: boolean }) => {
    if (!opts?.warm) started = true;
    if (tickScheduled) return;
    tickScheduled = true;
    const now = Date.now();
    const slot = Math.floor(now / SLOT_MS) + 1;
    const delayMs = Math.max(60_000, slot * SLOT_MS - now);
    await ctx.scheduler.runAfter(delayMs, internal.agent.sandbox.tick, {
      userId,
      provider,
      slot,
      ...(sessionId ? { sinceMs: now, sessionId } : {}),
    });
  };

  let box: CubicleBox | null = null;
  try {
    let sandboxId: string;
    if (provider === "cubicle") {
      box = await ensureCubicle(ref, async () => false, onStarting);
      sandboxId = box.id;
    } else {
      const b = await ensureBoat(ctx, ref, async () => false, onStarting);
      if (!b.ready) throw new ConvexError(`Failed to start ${providerLabel} sandbox for Disposabl Canvas.`);
      await b.peachReady;
      const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
      if (!row?.sandboxId) throw new ConvexError(`${providerLabel} sandbox is missing after boot.`);
      sandboxId = row.sandboxId;
    }

    const sbUser = provider === "cubicle" ? "cubicle" : "user";
    const sbHome = `/home/${sbUser}`;
    const peachKey = env.PEACH_API_KEY?.trim();
    const client = box ? getCubicleClient() : null;
    let bootstrapLine = `  sudo systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true;`;
    if (peachKey) {
      if (box && client) {
        await client.writeFile(box.id, CUBICLE_PEACH_KEY_FILE, peachKey, "utf8");
        bootstrapLine = `  if [ -x /usr/local/sbin/peach-bridge-bootstrap ] && [ -r '${CUBICLE_PEACH_KEY_FILE}' ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < '${CUBICLE_PEACH_KEY_FILE}'; fi; rm -f '${CUBICLE_PEACH_KEY_FILE}';`;
      } else {
        const keyB64 = Buffer.from(peachKey, "utf8").toString("base64");
        bootstrapLine = `  if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi;`;
      }
    }
    // Serialize upgrade/start per sandbox and re-check readiness inside the lock so concurrent starts never restart a live Canvas.
    const unitLines = [
      "[Unit]",
      "Description=Disposabl Canvas (4 iOS + 4 Android + 2 Foldable Duos)",
      "After=peach-bridge.service network-online.target",
      "Wants=peach-bridge.service",
      "StartLimitIntervalSec=0",
      "[Service]",
      "Type=simple",
      `User=${sbUser}`,
      `Group=${sbUser}`,
      `Environment=HOME=${sbHome}`,
      `Environment=PEACH_HOME=${sbHome}/.peach`,
      `Environment=PATH=${sbHome}/.bun/bin:${sbHome}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
      "ExecStartPre=/bin/sh -c 'for i in $(seq 1 40); do [ -r /run/peachd/daemon.json ] && exit 0; sleep 0.5; done; exit 1'",
      "ExecStart=/usr/local/bin/bun /usr/local/lib/disposabl-canvas.ts serve --port 7670 --resolution low --no-open",
      "Restart=on-failure",
      "RestartSec=5",
      "[Install]",
      "WantedBy=multi-user.target",
    ];
    const unitArgs = unitLines.map(quote).join(" ");
    const upgradeLegacyCanvas = [
      `is_ready() { [ -f /usr/local/lib/disposabl-canvas.ts ] && curl -sf http://127.0.0.1:7670/health 2>/dev/null | grep -Fq '"apiSim":true'; }`,
      `if ! is_ready; then`,
      `  exec 9>/tmp/disposabl-canvas-start.lock`,
      `  flock -w 40 9 || exit 1`,
      `  if ! is_ready; then`,
      `    UPGRADED=0`,
      `    if [ ! -f /usr/local/lib/disposabl-canvas.ts ] || ! grep -Fq 'apiSim: true' /usr/local/lib/disposabl-canvas.ts 2>/dev/null; then`,
      `      TMP_CANVAS="$(mktemp /tmp/disposabl-canvas.XXXXXX)"`,
      `      curl -fsSL --retry 2 --connect-timeout 15 '${DISPOSABL_CANVAS_URL}' -o "$TMP_CANVAS" || { rm -f "$TMP_CANVAS"; exit 1; }`,
      `      sudo install -m 0644 -o root -g root "$TMP_CANVAS" /usr/local/lib/disposabl-canvas.ts && rm -f "$TMP_CANVAS"`,
      `      printf '%s\\n' '#!/usr/bin/env bash' 'set -euo pipefail' 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"' 'exec /usr/local/bin/bun /usr/local/lib/disposabl-canvas.ts "$@"' | sudo tee /usr/local/bin/disposabl-canvas >/dev/null`,
      `      sudo chmod 0755 /usr/local/bin/disposabl-canvas`,
      `      printf '%s\\n' ${unitArgs} | sudo tee /etc/systemd/system/disposabl-canvas.service >/dev/null`,
      `      sudo systemctl disable --now peach-canvas.service >/dev/null 2>&1 || true`,
      `      sudo rm -f /etc/systemd/system/peach-canvas.service /usr/local/bin/peach-canvas /usr/local/lib/peach-canvas.ts`,
      `      sudo systemctl daemon-reload >/dev/null 2>&1 || true`,
      `      sudo systemctl enable disposabl-canvas.service >/dev/null 2>&1 || true`,
      `      UPGRADED=1`,
      `    fi`,
      bootstrapLine,
      `    sudo systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true`,
      `    if [ "$UPGRADED" -eq 1 ]; then sudo systemctl restart --no-block disposabl-canvas.service >/dev/null 2>&1 || true; else sudo systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true; fi`,
      `    for _ in $(seq 1 40); do is_ready && break; sleep 0.5; done`,
      `  fi`,
      `fi`,
      `is_ready`,
    ];
    const checkCmd = [
      ...(box && peachKey ? [`trap 'rm -f "${CUBICLE_PEACH_KEY_FILE}"' EXIT`] : []),
      ...upgradeLegacyCanvas,
    ].join("\n");

    const checkExit = box && client
      ? (await client.execCommand(box.id, { argv: ["bash", "-lc", checkCmd], timeoutSeconds: 45 })).exitCode
      : (await boat.exec(ctx, { ...ref, command: checkCmd, timeoutSeconds: 45 })).exitCode;
    if (checkExit !== 0) {
      throw new ConvexError(`Disposabl Canvas (:7670) did not become ready inside the ${providerLabel} sandbox.`);
    }

    if (box && client) {
      await client.updateBox(box.id, { pauseOnIdleSeconds: ttlSeconds });
      const preview = await getOrCreateCubicleCanvasPreview(client, box.id);
      return {
        canvasUrl: preview.url,
        browserUrl: preview.browserUrl,
        previewToken: preview.token,
        authMode: "cubicle_token" as const,
        provider: "cubicle" as const,
        sandboxId,
        snapshot: getActiveSnapshot(),
        ttlSeconds,
      };
    }
    await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
    const hosted = await boat.host(ctx, { ...ref, port: 7670, public: false, title: "Disposabl Canvas" });
    return {
      canvasUrl: hosted.url,
      authMode: "boat_cookie" as const,
      provider: "boat" as const,
      sandboxId,
      snapshot: getActiveSnapshot(),
      ttlSeconds,
    };
  } catch (err) {
    if (started) await stopProvider(ctx, ref, provider, box).catch(() => {});
    throw err;
  }
}

export async function statusCanvasSandbox(ctx: ActionCtx, userId: Id<"users">) {
  const provider = getSandboxProvider();
  const ref = sandboxRefFor(userId);
  const agentStatus = await ctx.runQuery(components.agent.messages.getStatus, { userId });
  const activeAgent = Boolean(agentStatus.isActive);

  let state: string | null;
  let sandboxId: string | null;
  let box: CubicleBox | null = null;
  if (provider === "cubicle") {
    box = await getCubicle(ref);
    state = box?.state ?? null;
    sandboxId = box?.id ?? null;
  } else {
    const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
    state = row?.sandboxId ? row.state : null;
    sandboxId = row?.sandboxId ?? null;
  }

  const running = Boolean(state && READY_STATES.has(state));
  if (!running) {
    return {
      running: false,
      canvasReady: false,
      state: state ?? "stopped",
      provider,
      ...(sandboxId ? { sandboxId } : {}),
      activeAgent,
      tunnels: [] as number[],
      slots: [] as CanvasHealthSlot[],
    };
  }

  const health = await probeCanvasHealth(ctx, ref, box);
  return {
    running: true,
    canvasReady: health.ready,
    state: state!,
    provider,
    ...(sandboxId ? { sandboxId } : {}),
    activeAgent,
    tunnels: health.tunnels,
    slots: health.slots,
  };
}

export async function heartbeatCanvasSandbox(ctx: ActionCtx, userId: Id<"users">, rawTtl?: number) {
  const ttlSeconds = clampCanvasTtl(rawTtl);
  const provider = getSandboxProvider();
  const ref = sandboxRefFor(userId);
  try {
    await checkCredits(ctx, userId);
  } catch (err) {
    if (err instanceof ConvexError && err.data === OUT_OF_CREDITS_MESSAGE) {
      const box = provider === "cubicle" ? await getCubicle(ref).catch(() => null) : null;
      await ctx.scheduler
        .runAfter(0, internal.agent.sandbox.stop, {
          userId,
          provider,
          ...(box?.labels.session ? { sessionId: box.labels.session } : {}),
          reason: "out_of_credits",
        })
        .catch(() => {});
    }
    throw err;
  }
  if (provider === "cubicle") {
    const box = await getCubicle(ref);
    if (!box || box.state !== "running") return { ok: false, ttlSeconds };
    await getCubicleClient().updateBox(box.id, { pauseOnIdleSeconds: ttlSeconds });
    return { ok: true, ttlSeconds };
  }
  const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
  if (!row?.sandboxId) return { ok: false, ttlSeconds };
  await boat.update(ctx, { ...ref, ttlSeconds });
  return { ok: true, ttlSeconds };
}

export async function stopCanvasSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  opts?: { force?: boolean; port?: number; keepSlots?: boolean; auto?: boolean },
) {
  const { force, port, keepSlots, auto } = opts ?? {};
  const provider = getSandboxProvider();
  const providerLabel = formatProviderLabel(provider);
  const ref = sandboxRefFor(userId);
  let state: string | null;
  let box: CubicleBox | null = null;
  if (provider === "cubicle") {
    box = await getCubicle(ref);
    state = box?.state ?? null;
  } else {
    const row = await ctx.runQuery(components.boat.sandboxes.get, ref);
    state = row?.sandboxId ? row.state : null;
  }
  if (!state || PAUSED_SANDBOX_STATES.has(state)) {
    return { ok: true, stopped: false, reason: "already_stopped" };
  }

  // Disconnect a single reverse tunnel without starting compute or requiring credits.
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 3000 || port > 9999) {
      throw new ConvexError(`Invalid tunnel port ${port} (expected 3000-9999).`);
    }
    if (!READY_STATES.has(state)) {
      return { ok: true, stopped: false, disconnected: false, port, clearedSlots: [] as string[], reason: "not_running" };
    }
    const payload = JSON.stringify({ port, clearSlots: !keepSlots });
    const cmd = `curl -sf --max-time 15 -X POST http://127.0.0.1:7670/api/tunnel/stop -H 'Content-Type: application/json' -d ${quote(payload)}`;
    const res = box
      ? await getCubicleClient().execCommand(box.id, { argv: ["bash", "-lc", cmd], timeoutSeconds: 20 }).catch(() => null)
      : await boat.exec(ctx, { ...ref, command: cmd, timeoutSeconds: 20 }).catch(() => null);
    if (!res || res.exitCode !== 0 || !res.stdout.trim()) {
      return { ok: false, stopped: false, disconnected: false, port, clearedSlots: [] as string[], reason: "Failed to disconnect tunnel on running Canvas." };
    }
    try {
      const parsed = JSON.parse(res.stdout) as { ok?: boolean; disconnected?: boolean; clearedSlots?: unknown };
      const clearedSlots = Array.isArray(parsed.clearedSlots)
        ? parsed.clearedSlots.filter((s): s is string => typeof s === "string")
        : [];
      return {
        ok: parsed.ok !== false,
        stopped: false,
        disconnected: Boolean(parsed.disconnected),
        port,
        clearedSlots,
      };
    } catch {
      return { ok: false, stopped: false, disconnected: false, port, clearedSlots: [] as string[], reason: "Invalid Canvas response while disconnecting tunnel." };
    }
  }

  if (!force) {
    if (!READY_STATES.has(state)) {
      return {
        ok: false,
        stopped: false,
        reason: `Refusing to stop ${providerLabel} sandbox while it is ${state}. Pass \`--force\` to stop it anyway.`,
      };
    }

    const before = await ctx.runQuery(components.agent.messages.getStatus, { userId });
    if (before.isActive) {
      return {
        ok: false,
        stopped: false,
        reason: `Refusing to stop shared ${providerLabel} sandbox: a Disposabl cloud agent run is currently using it. Pass \`--force\` to stop it anyway.`,
        activeTunnels: [],
        activeAgent: true,
      };
    }

    const health = await probeCanvasHealth(ctx, ref, box);
    if (auto && !health.verifiedIdle) {
      return {
        ok: false,
        stopped: false,
        reason: `Skipping automatic stop of shared ${providerLabel} sandbox: could not confirm Canvas is idle.`,
        activeTunnels: health.tunnels,
        activeAgent: false,
      };
    }

    const activeTunnels = health.tunnels;
    // Re-check agent status after the remote probe so a follow-up turn starting mid-probe isn't paused.
    const after = await ctx.runQuery(components.agent.messages.getStatus, { userId });
    const activeAgent = Boolean(after.isActive);

    if (activeTunnels.length > 0 || activeAgent) {
      const tunnelSummary =
        activeTunnels.length === 1
          ? `active tunnel on port ${activeTunnels[0]}`
          : activeTunnels.length > 1
            ? `active tunnels on ports ${activeTunnels.join(", ")}`
            : "";
      const reason =
        tunnelSummary && activeAgent
          ? `Refusing to stop shared ${providerLabel} sandbox: ${tunnelSummary} and a Disposabl cloud agent run are still active. Disconnect one app with \`disposabl canvas stop --port <port>\` or pass \`--force\` to stop it anyway.`
          : tunnelSummary
            ? `Refusing to stop shared ${providerLabel} sandbox: ${tunnelSummary} ${activeTunnels.length === 1 ? "is" : "are"} still connected. Disconnect one app with \`disposabl canvas stop --port ${activeTunnels.length === 1 ? activeTunnels[0] : "<port>"}\` or pass \`--force\` to stop the sandbox for all apps.`
            : `Refusing to stop shared ${providerLabel} sandbox: a Disposabl cloud agent run is currently using it. Pass \`--force\` to stop it anyway.`;
      return { ok: false, stopped: false, reason, activeTunnels, activeAgent };
    }
  }

  const expectedSessionId = !force && box?.labels.session ? box.labels.session : undefined;
  const stopped = await stopProvider(ctx, ref, provider, expectedSessionId ? undefined : box, expectedSessionId);
  if (!stopped) {
    return {
      ok: false,
      stopped: false,
      reason: `Refusing to stop shared ${providerLabel} sandbox: session changed while stopping.`,
      activeTunnels: [],
      activeAgent: true,
    };
  }
  const postStop = force ? null : await ctx.runQuery(components.agent.messages.getStatus, { userId }).catch(() => null);
  if (!force && postStop?.isActive) {
    // A follow-up agent turn started while stopProvider was in flight; resume immediately instead of stranding it.
    if (provider === "cubicle" && box) {
      await getCubicleClient().startBox(box.id, { wait: true }).catch(() => {});
    } else if (provider === "boat") {
      await boat.resume(ctx, { ...ref, options: { ...BOAT_OPTS } }).catch(() => {});
    }
    return {
      ok: false,
      stopped: false,
      reason: `Aborted stopping shared ${providerLabel} sandbox because a follow-up agent run started.`,
      activeTunnels: [],
      activeAgent: true,
    };
  }
  await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId }).catch(() => {});
  return { ok: true, stopped: true };
}

export const stopIfIdle = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<void> => {
    await stopCanvasSandbox(ctx, userId, { auto: true }).catch(() => {});
  },
});

export const canvasStart = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
  handler: async (ctx, { userId, ttlSeconds }) => startCanvasSandbox(ctx, userId, ttlSeconds),
});

export const canvasStatus = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => statusCanvasSandbox(ctx, userId),
});

export const canvasHeartbeat = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
  handler: async (ctx, { userId, ttlSeconds }) => heartbeatCanvasSandbox(ctx, userId, ttlSeconds),
});

export const canvasStop = internalAction({
  args: {
    userId: v.id("users"),
    force: v.optional(v.boolean()),
    port: v.optional(v.number()),
    keepSlots: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, force, port, keepSlots }) =>
    stopCanvasSandbox(ctx, userId, { force, port, keepSlots }),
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
      if (typeof info?.size === "number" && info.size > MAX_VIEW_IMAGE_BYTES) {
        throw new Error(`Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(info.size / 1024)} KB).`);
      }
      const b64 = await boat.readFile(options.ctx, { ...mgr.ref, path: resolvedPath, encoding: "base64" });
      bytes = new Uint8Array(Buffer.from(b64, "base64"));
    }
    if (bytes.byteLength === 0) throw new Error(`Image file is empty: ${resolvedPath}`);
    if (bytes.byteLength > MAX_VIEW_IMAGE_BYTES) {
      throw new Error(`Image ${resolvedPath} exceeds the 10 MB limit (${Math.round(bytes.byteLength / 1024)} KB).`);
    }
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
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
          redirect: "manual",
          signal,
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
    description:
      "Inspect a PNG, JPEG, WebP, or GIF image file from the sandbox filesystem (e.g. screenshots, visual captures, or apps/app/public/app-icon.png).",
    idempotent: true,
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the image file in the sandbox (relative paths resolve from $HOME)." },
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

export function createSandboxTools(options: ShellOptions): [FxHostTool<BashToolInput>, FxHostTool<ViewImageToolInput>] {
  return createSandboxRuntime(options).tools;
}

export function createBashTool(options: ShellOptions): FxHostTool<BashToolInput> {
  return createSandboxTools(options)[0];
}
