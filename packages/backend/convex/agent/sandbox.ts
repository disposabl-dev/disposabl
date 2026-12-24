"use node";

import { Boat, boatError, type SandboxRef } from "@boatdev/convex";
import { getServiceToken } from "convex/server";
import { ConvexError } from "convex/values";
import type { FxHostTool, FxToolResult } from "libfx";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { resolveConvexToken } from "../lib/convex";
import { resolveGithubToken } from "../lib/github";
import { MODELS, SANDBOX_SNAPSHOT } from "./config";
import {
  CUBICLE_DEFAULT_API_URL,
  cubicleBoxName,
  cubicleBoxRef,
  CubicleClient,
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
  sandboxRefFor,
  type SandboxProvider,
} from "./sandboxProvider";
import { buildBackgroundToolchainSyncCommand } from "./toolchainSync";

const { boat: boatComp } = components;
export const boat = new Boat(boatComp);
export const SANDBOX_TYPE = "default" as const;
export const READY_STATES = READY_SANDBOX_STATES;
export {
  formatProviderLabel,
  getActiveSnapshot,
  getSandboxProvider,
  SANDBOX_SNAPSHOT,
  type SandboxProvider,
  type SandboxRef,
};

const OPTS = { type: SANDBOX_TYPE, noEnv: true, ttlSeconds: 3600 } as const;
const CUBICLE_DEFAULT_IDLE_SECONDS = 3600;
const CUBICLE_ENV_FILE = "/dev/shm/disposabl-env.sh";
const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
const CUBICLE_SETUP_SCRIPT_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const CUBICLE_PEACH_CANVAS_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/peach-canvas.ts";
const CUBICLE_RUNNING_STATES = new Set<CubicleBoxState>(["running"]);
const CUBICLE_TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null,
  template: null,
  snapshot: null,
  one_version: null,
  peach_cli: null,
  peach_runtime: null,
  sync_version: null,
  setup_sha: null,
};
const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const lastWarmSyncAt = new Map<string, number>();
const GH_CRED_HELPER = '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';
const MIME_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

export type SandboxExecResult = { exitCode: number; timedOut: boolean; stdout: string; stderr: string };
export type SandboxHostedPort = {
  url: string;
  browserUrl?: string;
  token?: string;
  authMode: "boat_cookie" | "cubicle_token";
  provider: SandboxProvider;
  reused: boolean;
};

export const userRef = (userId: string): SandboxRef => sandboxRefFor(userId, getSandboxProvider());
export const trim = (s: string) => (s.length <= 12_000 ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`);

const redactSecrets = (s: string): string => {
  let out = s;
  for (const raw of [env.PEACH_API_KEY, env.CUBICLE_API_KEY, env.CUBICLE_SSH_PRIVATE_KEY]) {
    const pk = raw?.trim();
    if (!pk) continue;
    if (out.includes(pk)) out = out.split(pk).join("[REDACTED]");
    const b64 = Buffer.from(pk, "utf8").toString("base64");
    if (out.includes(b64)) out = out.split(b64).join("[REDACTED]");
  }
  return out;
};

export const detectImageMediaType = (b: Uint8Array, path = ""): string | null =>
  b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "image/png"
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg"
    : b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 ? "image/gif"
    : b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45 ? "image/webp"
    : MIME_EXT[path.toLowerCase().split(".").pop() ?? ""] ?? null;

const isBoatMissing = (e: unknown) => {
  const b = boatError(e);
  return b !== null && ((b.status === 404 && (b.code === "not_found" || b.code === "sandbox_not_found")) || b.status === 410);
};

export const isPermanentSandboxError = (e: unknown): boolean => {
  const status =
    boatError(e)?.status ??
    cubicleError(e)?.status ??
    (e && typeof e === "object" && "status" in e ? Number((e as { status?: unknown }).status) : NaN);
  return e instanceof ConvexError || (status >= 400 && status < 500 && ![408, 409, 429].includes(status));
};

function getCubicleClient(): CubicleClient {
  const apiKey = env.CUBICLE_API_KEY?.trim() ?? "";
  if (!apiKey) {
    throw new ConvexError("CUBICLE_API_KEY is required when DISPOSABL_SANDBOX_PROVIDER=cubicle.");
  }
  return new CubicleClient({
    apiKey,
    apiUrl: env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL,
    org: env.CUBICLE_ORG?.trim() || undefined,
  });
}

function getCubicleSize(): CubicleBoxSize {
  const raw = env.CUBICLE_SANDBOX_SIZE?.trim().toLowerCase() || SANDBOX_TYPE;
  if (raw === "small" || raw === "default" || raw === "large" || raw === "xlarge") return raw;
  throw new ConvexError(`Invalid CUBICLE_SANDBOX_SIZE "${raw}". Expected small, default, large, or xlarge.`);
}

function getCubicleBaseImage(): CubicleBaseImage {
  const raw = env.CUBICLE_BASE_IMAGE?.trim().toLowerCase() || "ubuntu-ci";
  if (raw === "debian-desktop" || raw === "debian-cloud" || raw === "omarchy-desktop" || raw === "ubuntu-ci") return raw;
  throw new ConvexError(
    `Invalid CUBICLE_BASE_IMAGE "${raw}". Expected debian-desktop, debian-cloud, omarchy-desktop, or ubuntu-ci.`,
  );
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildEnvFileContent(vars: Record<string, string>): string {
  const lines = ["# Ephemeral Disposabl session env (wiped on pause/stop)"];
  for (const [k, v] of Object.entries(vars)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    lines.push(`export ${k}=${shellSingleQuote(v)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function wrapShellCommand(command: string, opts: { pty?: boolean; sourceEnvFile?: boolean }): string {
  const prefix = [
    opts.sourceEnvFile ? `[ -r ${CUBICLE_ENV_FILE} ] && . ${CUBICLE_ENV_FILE}` : "",
    `[ -x /opt/disposabl/bin/one ] && export ONE_CLI_PREFIX=/opt/disposabl`,
    `export PATH="/opt/disposabl/bin:$HOME/.revyl/bin:$HOME/.bun/bin:$HOME/.local/bin:$PATH"`,
  ]
    .filter(Boolean)
    .join("\n");
  const full = `${prefix}\n${command}`;
  if (!opts.pty) return full;
  // Allocate a real pseudo-TTY across stdin/stdout/stderr inside non-TTY exec backends.
  // Write the decoded script to a temp file so stdin (fd 0) remains the PTY instead of a pipe.
  const b64 = Buffer.from(full, "utf8").toString("base64");
  return `T=$(mktemp /tmp/.dsp-pty.XXXXXX) && trap 'rm -f "$T"' EXIT && printf '%s' '${b64}' | base64 -d > "$T" && if command -v script >/dev/null 2>&1; then script -qefc "bash '$T'" /dev/null; else python3 -c 'import pty,sys; sys.exit(pty.spawn(["bash", sys.argv[1]]))' "$T"; fi`;
}

async function resolveSandboxEnv(ctx: ActionCtx, userId: Id<"users">): Promise<Record<string, string>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const [gh, cx, key] = await Promise.all([
    saved?.github ? resolveGithubToken(userId, saved.github, (t) => ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: saved.github!.installationId, ...t }).then(() => {})).catch(() => null) : null,
    saved?.convex ? resolveConvexToken(userId, saved.convex).catch(() => null) : null,
    ctx.runAction(internal.platformKeys.issueSandboxApiKey, { userId }),
  ]);
  const revylKey = env.REVYL_API_KEY?.trim();
  return {
    DISPOSABL_API_KEY: key.apiKey, DISPOSABL_API_ORIGIN: key.origin,
    ...(revylKey && { REVYL_API_KEY: revylKey }),
    PEACH_AGENT: "1",
    ...(gh && { GH_TOKEN: gh, GITHUB_TOKEN: gh, GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: GH_CRED_HELPER }),
    ...(cx && { CONVEX_OVERRIDE_ACCESS_TOKEN: cx, CONVEX_ACCESS_TOKEN: cx }),
  };
}

export class OutOfCreditsError extends Error {
  balance: number;
  plan: string | null;
  constructor(balance = 0, plan: string | null = null) {
    super("Out of credits");
    this.name = "OutOfCreditsError";
    this.balance = balance;
    this.plan = plan;
  }
}

async function syncCubicleRow(ctx: ActionCtx, ref: SandboxRef, box: CubicleBox) {
  await ctx.runMutation(internal.agent.cubicleStore.upsert, {
    ownerId: ref.ownerId,
    key: ref.key,
    boxId: box.id,
    boxName: box.name,
    org: box.org.name,
    status: box.state,
    snapshotId: box.sourceSnapshotId ?? undefined,
    size: box.size,
    memorySaved: box.memorySaved,
    failure: box.failure ?? undefined,
    sshHost: box.ssh?.host ?? undefined,
    sshCommand: box.ssh?.command ?? undefined,
    sshHostKey: box.ssh?.hostKey ?? undefined,
  });
}

async function getRequiredCubicleBoxId(ctx: ActionCtx, ref: SandboxRef): Promise<string> {
  const row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);
  return row.boxId;
}

async function writeCubicleEnvFile(client: CubicleClient, boxId: string, vars: Record<string, string>) {
  // Write session secrets via /files (not command `env` or `argv`), because Cubicle retains
  // unredacted org-wide command history for 7 days.
  await client.writeFile(boxId, CUBICLE_ENV_FILE, buildEnvFileContent(vars), "utf8");
  await client.execCommand(boxId, {
    argv: ["chmod", "0600", CUBICLE_ENV_FILE],
    timeoutSeconds: 15,
  });
}

function shouldFallbackFromForkError(err: unknown): boolean {
  const c = cubicleError(err);
  if (!c) return false;
  if (c.status === 404 || c.status === 503) return true;
  if (c.status === 409 && c.reason === "box_busy") return true;
  if (c.status === 403 && c.code === "plan_required") return true;
  return false;
}

/**
 * Provisions a new user Cubicle Box by forking the shared memory-paused template Box by name
 * (zero snapshot UUIDs to manage). Retries brief `box_busy` races (e.g. mid-refresh pause),
 * falls back cleanly to a disk-only fork if saved RAM is incompatible, adopts an existing Box
 * on `name_taken` races, or boots from `baseImage` if the template Box is unavailable.
 */
export async function provisionCubicleBox(
  client: Pick<CubicleClient, "forkBox" | "createBox" | "getBox">,
  params: {
    boxName: string;
    ownerId: string;
    templateBoxRef: string;
    size: CubicleBoxSize;
    baseImage: CubicleBaseImage;
    pauseOnIdleSeconds: number;
    busyRetryDelayMs?: number;
  },
): Promise<{ box: CubicleBox; source: "template_fork" | "template_disk_fork" | "base_image" | "adopted" }> {
  const ownerLabel = params.ownerId.slice(0, 64);
  const forkLabels: Record<string, string | null> = {
    ...CUBICLE_TEMPLATE_CLEANUP_LABELS,
    app: "disposabl",
    owner: ownerLabel,
  };
  const busyDelayMs = params.busyRetryDelayMs ?? 1_500;

  for (let busyAttempt = 0; ; busyAttempt++) {
    try {
      const forked = await client.forkBox(params.templateBoxRef, {
        name: params.boxName,
        pauseOnIdleSeconds: params.pauseOnIdleSeconds,
        labels: forkLabels,
        wait: true,
      });
      return { box: forked, source: "template_fork" };
    } catch (err) {
      const c = cubicleError(err);
      if (c?.status === 409 && c.reason === "name_taken") {
        const existing = await client.getBox(params.boxName);
        if (existing) return { box: existing, source: "adopted" };
      }
      if (c?.status === 409 && c.reason === "box_busy" && busyAttempt < 2) {
        await new Promise((r) => setTimeout(r, busyDelayMs * (busyAttempt + 1)));
        continue;
      }
      if (isIncompatibleMemoryError(err)) {
        try {
          const diskForked = await client.forkBox(params.templateBoxRef, {
            name: params.boxName,
            pauseOnIdleSeconds: params.pauseOnIdleSeconds,
            labels: forkLabels,
            includeMemory: false,
            wait: true,
          });
          return { box: diskForked, source: "template_disk_fork" };
        } catch (diskErr) {
          const dc = cubicleError(diskErr);
          if (dc?.status === 409 && dc.reason === "name_taken") {
            const existing = await client.getBox(params.boxName);
            if (existing) return { box: existing, source: "adopted" };
          }
          if (!shouldFallbackFromForkError(diskErr)) throw diskErr;
        }
      } else if (!shouldFallbackFromForkError(err)) {
        throw err;
      }
      break;
    }
  }

  try {
    const fresh = await client.createBox({
      name: params.boxName,
      size: params.size,
      baseImage: params.baseImage,
      pauseOnIdleSeconds: params.pauseOnIdleSeconds,
      labels: { app: "disposabl", owner: ownerLabel },
      wait: true,
    });
    return { box: fresh, source: "base_image" };
  } catch (err) {
    const c = cubicleError(err);
    if (c?.status === 409 && c.reason === "name_taken") {
      const existing = await client.getBox(params.boxName);
      if (existing) return { box: existing, source: "adopted" };
    }
    throw err;
  }
}

/**
 * Installs the full Disposabl stack (Bun, Node, One, Peach, peach-canvas, peach-bridge-bootstrap,
 * Playwright/Chromium, Chrome) onto a fresh base-image fallback Box so `disposabl devices` and
 * visual QA work identically to a forked template Box.
 */
export async function bootstrapFreshCubicleBaseBox(
  client: Pick<CubicleClient, "execCommand">,
  boxId: string,
): Promise<void> {
  const cmd = [
    "set -euo pipefail",
    `TMP_SETUP="$(mktemp /tmp/setup-disposabl.XXXXXX)"`,
    `trap 'rm -f "$TMP_SETUP"' EXIT`,
    `curl -fsSL --retry 2 --connect-timeout 15 '${CUBICLE_SETUP_SCRIPT_URL}' -o "$TMP_SETUP"`,
    `chmod 0755 "$TMP_SETUP"`,
    `sudo env SANDBOX_USER=cubicle PEACH_CANVAS_URL='${CUBICLE_PEACH_CANVAS_URL}' bash "$TMP_SETUP"`,
  ].join("\n");
  const res = await client.execCommand(boxId, {
    argv: ["bash", "-lc", cmd],
    timeoutSeconds: 480,
  });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(
      `Cubicle base-image bootstrap failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-600)}`,
    );
  }
}

export async function runCubicleBootstrapAndToolchainSync(
  client: Pick<CubicleClient, "writeFile" | "execCommand">,
  boxId: string,
  opts: { peachKey?: string; bootstrapBridge: boolean },
): Promise<void> {
  const key = opts.peachKey?.trim() || "";
  if (key) {
    // Pass PEACH_API_KEY via tmpfs `/files` (never command `argv`/`env`), because Cubicle retains
    // org-wide command history for 7 days.
    await client.writeFile(boxId, CUBICLE_PEACH_KEY_FILE, key, "utf8");
  }
  const cmds = [
    ...(key ? [`trap 'rm -f ${CUBICLE_PEACH_KEY_FILE}' EXIT`, `chmod 0600 ${CUBICLE_PEACH_KEY_FILE}`] : []),
    ...(key && opts.bootstrapBridge
      ? [`if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < ${CUBICLE_PEACH_KEY_FILE}; fi`]
      : []),
    buildBackgroundToolchainSyncCommand(undefined, key ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined),
  ];
  await client.execCommand(boxId, {
    argv: ["bash", "-lc", cmds.join("\n")],
    timeoutSeconds: opts.bootstrapBridge ? 25 : 15,
  });
}

async function runViaSsh(opts: {
  sshHost: string;
  sshUser: string;
  sshHostKey?: string;
  command: string;
  timeoutSeconds: number;
  signal: AbortSignal;
}): Promise<SandboxExecResult> {
  const rawKey = env.CUBICLE_SSH_PRIVATE_KEY?.trim();
  if (!rawKey) {
    throw new ConvexError(
      "CUBICLE_SSH_PRIVATE_KEY is not configured. Organization API keys cannot SSH directly to Cubicle Boxes; use default exec mode (with pty: true when a TTY is needed) or configure CUBICLE_SSH_PRIVATE_KEY with Cubicle's SSH Gateway.",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "dsp-ssh-"));
  const keyPath = join(dir, "id_ed25519");
  const knownHostsPath = join(dir, "known_hosts");
  try {
    writeFileSync(keyPath, `${rawKey.replace(/\r\n/g, "\n")}\n`, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const sshArgs = [
      "-tt",
      "-i",
      keyPath,
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
    ];
    if (opts.sshHostKey?.trim()) {
      writeFileSync(knownHostsPath, `${opts.sshHost} ${opts.sshHostKey.trim()}\n`, { mode: 0o600 });
      sshArgs.push("-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${knownHostsPath}`);
    } else {
      sshArgs.push("-o", "StrictHostKeyChecking=accept-new", "-o", `UserKnownHostsFile=${knownHostsPath}`);
    }
    sshArgs.push(`${opts.sshUser}@${opts.sshHost}`, "bash", "-lc", opts.command);

    return await new Promise<SandboxExecResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const child = spawn("ssh", sshArgs, { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, opts.timeoutSeconds * 1000);
      const onAbort = () => child.kill("SIGTERM");
      opts.signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
      child.on("close", (code) => {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        resolve({ exitCode: code ?? (timedOut ? 124 : 1), timedOut, stdout, stderr });
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        resolve({ exitCode: 1, timedOut: false, stdout, stderr: err.message });
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function execSandbox(
  ctx: ActionCtx,
  ref: SandboxRef,
  params: { command: string; timeoutSeconds?: number; pty?: boolean; transport?: "exec" | "ssh"; signal?: AbortSignal },
): Promise<SandboxExecResult> {
  const provider = getSandboxProvider();
  const timeoutSeconds = Math.max(5, Math.min(600, Math.floor(params.timeoutSeconds ?? 300)));
  if (provider === "boat") {
    const cmd = wrapShellCommand(params.command, { pty: params.pty, sourceEnvFile: false });
    const r = await boat.exec(ctx, { ...ref, command: cmd, timeoutSeconds });
    return { exitCode: r.exitCode ?? (r.timedOut ? 124 : 1), timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr };
  }

  const row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);
  const wrapped = wrapShellCommand(params.command, { pty: params.pty, sourceEnvFile: true });

  if (params.transport === "ssh") {
    if (!row.sshHost) {
      throw new ConvexError(
        "Cubicle direct SSH Gateway is not enabled for this Box (ssh.host is null). Use default exec mode (with pty: true for interactive TTY commands).",
      );
    }
    return runViaSsh({
      sshHost: row.sshHost,
      sshUser: "cubicle",
      sshHostKey: row.sshHostKey,
      command: wrapped,
      timeoutSeconds,
      signal: params.signal ?? new AbortController().signal,
    });
  }

  const client = getCubicleClient();
  const r = await client.execCommand(row.boxId, {
    argv: ["bash", "-lc", wrapped],
    timeoutSeconds,
  });
  return { exitCode: r.exitCode, timedOut: r.timedOut, stdout: r.stdout, stderr: r.stderr };
}

export async function readSandboxFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<string> {
  if (getSandboxProvider() === "boat") {
    return boat.readFile(ctx, { ...ref, path, encoding });
  }
  const client = getCubicleClient();
  const boxId = await getRequiredCubicleBoxId(ctx, ref);
  return client.readFile(boxId, path, encoding);
}

export async function writeSandboxFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  content: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<void> {
  if (getSandboxProvider() === "boat") {
    await boat.writeFile(ctx, { ...ref, path, content, encoding });
    return;
  }
  const client = getCubicleClient();
  const boxId = await getRequiredCubicleBoxId(ctx, ref);
  await client.writeFile(boxId, path, content, encoding);
}

export async function updateSandboxTtl(ctx: ActionCtx, ref: SandboxRef, ttlSeconds: number): Promise<void> {
  if (getSandboxProvider() === "boat") {
    await boat.update(ctx, { ...ref, ttlSeconds }).catch(() => {});
    return;
  }
  const row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  if (!row?.boxId) return;
  const client = getCubicleClient();
  await client
    .updateBox(row.boxId, { pauseOnIdleSeconds: Math.max(60, Math.floor(ttlSeconds)) })
    .catch(() => {});
}

export async function stopSandbox(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  if (getSandboxProvider() === "boat") {
    await boat.stop(ctx, ref);
    return;
  }
  await ctx.runAction(internal.agent.cubicleActions.stopBox, ref);
}

export async function hostSandboxPort(
  ctx: ActionCtx,
  ref: SandboxRef,
  opts: { port: number; public?: boolean; title?: string; rotate?: boolean },
): Promise<SandboxHostedPort> {
  if (getSandboxProvider() === "boat") {
    const hosted = await boat.host(ctx, {
      ...ref,
      port: opts.port,
      public: Boolean(opts.public),
      ...(opts.title ? { title: opts.title } : {}),
    });
    return {
      url: hosted.url,
      authMode: "boat_cookie",
      provider: "boat",
      reused: false,
    };
  }

  const row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);
  const client = getCubicleClient();

  // Reuse cached preview credentials unless explicitly rotating or targeting a different port,
  // because repeating POST /v1/boxes/{box}/previews rotates the token and closes active browser sessions.
  const cachedValid =
    !opts.rotate &&
    row.previewPort === opts.port &&
    row.previewUrl &&
    row.previewToken &&
    row.previewBrowserUrl &&
    (!row.previewExpiresAt || Date.parse(row.previewExpiresAt) > Date.now() + 60_000);
  if (cachedValid) {
    return {
      url: row.previewUrl!,
      browserUrl: row.previewBrowserUrl!,
      token: row.previewToken!,
      authMode: "cubicle_token",
      provider: "cubicle",
      reused: true,
    };
  }

  const created = await client.createPreview(row.boxId, { port: opts.port });
  await ctx.runMutation(internal.agent.cubicleStore.setPreview, {
    ownerId: ref.ownerId,
    key: ref.key,
    previewPort: created.port,
    previewUrl: created.url,
    previewToken: created.token,
    previewBrowserUrl: created.browserUrl,
    previewExpiresAt: created.expiresAt ?? undefined,
  });
  return {
    url: created.url,
    browserUrl: created.browserUrl,
    token: created.token,
    authMode: "cubicle_token",
    provider: "cubicle",
    reused: false,
  };
}

async function ensureCubicleSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  threadId: string,
  ref: SandboxRef,
  check: boolean,
  halted: () => Promise<boolean>,
  log: (event: string, durationMs: number, data?: Record<string, unknown>) => void,
): Promise<{ ready: boolean; peachReady?: Promise<void> }> {
  const t0 = Date.now();
  const client = getCubicleClient();
  const templateBoxName = cubicleTemplateBoxName(SANDBOX_SNAPSHOT);
  const templateBoxRef = cubicleBoxRef(templateBoxName, env.CUBICLE_ORG);
  const size = getCubicleSize();
  const baseImage = getCubicleBaseImage();
  const boxName = cubicleBoxName(ref.ownerId, ref.key);
  let row = await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  if (!row) {
    // Seamlessly migrate any pre-existing Cubicle row keyed under an older CUBICLE_SNAPSHOT_ID.
    const legacyRow = await ctx.runQuery(internal.agent.cubicleStore.getLatestForOwner, {
      ownerId: ref.ownerId,
    });
    if (legacyRow && legacyRow.key !== ref.key) {
      await ctx.runMutation(internal.agent.cubicleStore.migrateKey, { id: legacyRow._id, key: ref.key });
      row = { ...legacyRow, key: ref.key };
    }
  }
  let actionKind: "warm" | "create" | "recreate" | "resume" = "warm";
  let needsBaseImageBootstrap = false;

  const createFresh = async (kind: "create" | "recreate"): Promise<CubicleBox> => {
    const ts = Date.now();
    if (kind === "recreate") {
      await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
      if (row?.boxId) await client.deleteBox(row.boxId, { wait: true }).catch(() => {});
      await client.deleteBox(boxName, { wait: true }).catch(() => {});
      await ctx.runMutation(internal.agent.cubicleStore.remove, ref);
    }
    const { box: created, source } = await provisionCubicleBox(client, {
      boxName,
      ownerId: ref.ownerId,
      templateBoxRef,
      size,
      baseImage,
      pauseOnIdleSeconds: CUBICLE_DEFAULT_IDLE_SECONDS,
    });
    actionKind = kind;
    needsBaseImageBootstrap = source === "base_image";
    log(`sandbox_${kind}`, Date.now() - ts, {
      provider: "cubicle",
      snapshot: SANDBOX_SNAPSHOT,
      templateBox: templateBoxName,
      source,
      size,
      state: created.state,
    });
    await syncCubicleRow(ctx, ref, created);
    return created;
  };

  let box: CubicleBox | null = null;
  if (row?.boxId) {
    if (check || !READY_SANDBOX_STATES.has(row.status)) {
      box = await client.getBox(row.boxId);
      if (!box) box = await createFresh("recreate");
      else await syncCubicleRow(ctx, ref, box);
    }
  } else {
    // Adopt an existing deterministic Box name if a previous create timed out after persisting remotely.
    box = await client.getBox(boxName);
    if (box) await syncCubicleRow(ctx, ref, box);
    else box = await createFresh("create");
  }

  if (box && BROKEN_SANDBOX_STATES.has(box.state)) {
    box = await createFresh("recreate");
  }

  if (box && PAUSED_SANDBOX_STATES.has(box.state)) {
    const ts = Date.now();
    try {
      box = await client.startBox(box.id, { wait: true });
    } catch (err) {
      if (isIncompatibleMemoryError(err)) {
        // Fallback cleanly to disk boot when saved RAM state cannot be restored.
        await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => {});
        box = await client.startBox(box.id, { wait: true });
      } else {
        throw err;
      }
    }
    actionKind = "resume";
    log("sandbox_resume", Date.now() - ts, {
      provider: "cubicle",
      snapshot: SANDBOX_SNAPSHOT,
      templateBox: templateBoxName,
      size,
      state: box.state,
      memorySaved: box.memorySaved,
    });
    await syncCubicleRow(ctx, ref, box);
  }

  if (box && !CUBICLE_RUNNING_STATES.has(box.state)) {
    box = await client.waitForBoxState(box.id, CUBICLE_RUNNING_STATES, { timeoutMs: 180_000, halted });
    if (!box) {
      if (await halted()) return { ready: false };
      box = await createFresh("recreate");
    }
    if (BROKEN_SANDBOX_STATES.has(box.state)) {
      throw new Error(`Cubicle Box ${box.name} is ${box.state}: ${box.failure ?? ""}`);
    }
    await syncCubicleRow(ctx, ref, box);
  }

  const finalRow = box ? null : await ctx.runQuery(internal.agent.cubicleStore.get, ref);
  const boxId = box?.id ?? finalRow?.boxId;
  if (!boxId) throw new ConvexError("Cubicle Box ID missing after boot.");

  // If we had to fall back to a plain base image (template Box absent/unavailable), install the full
  // Disposabl stack (including peach-canvas & peach-bridge-bootstrap) before marking the Box ready.
  if (needsBaseImageBootstrap) {
    const ts = Date.now();
    await bootstrapFreshCubicleBaseBox(client, boxId);
    log("sandbox_base_bootstrap", Date.now() - ts, {
      provider: "cubicle",
      snapshot: SANDBOX_SNAPSHOT,
      baseImage,
    });
  }

  // Keep per-user session credentials in tmpfs (never command env/argv).
  if (actionKind !== "warm") {
    const sessionEnv = await resolveSandboxEnv(ctx, userId);
    await writeCubicleEnvFile(client, boxId, sessionEnv);
  }

  let peachReady: Promise<void> | undefined;
  const peachKey = env.PEACH_API_KEY?.trim();
  const now = Date.now();
  if (actionKind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = runCubicleBootstrapAndToolchainSync(client, boxId, {
      peachKey,
      bootstrapBridge: true,
    }).catch(() => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = runCubicleBootstrapAndToolchainSync(client, boxId, {
      peachKey,
      bootstrapBridge: false,
    }).catch(() => undefined);
  }

  await ctx.runMutation(internal.metering.startSandboxBilling, { userId });
  log("sandbox_ready", Date.now() - t0, {
    provider: "cubicle",
    actionKind,
    snapshot: SANDBOX_SNAPSHOT,
    templateBox: templateBoxName,
    type: size,
    threadId,
  });
  return { ready: true, peachReady };
}

export async function ensureSandbox(
  ctx: ActionCtx,
  userId: Id<"users">,
  threadId: string,
  ref: SandboxRef,
  check: boolean,
  halted: () => Promise<boolean>,
  log: (event: string, durationMs: number, data?: Record<string, unknown>) => void,
): Promise<{ ready: boolean; peachReady?: Promise<void> }> {
  if (getSandboxProvider() === "cubicle") {
    return ensureCubicleSandbox(ctx, userId, threadId, ref, check, halted, log);
  }

  const t0 = Date.now();
  let row = await ctx.runQuery(boatComp.sandboxes.get, ref), envCache: Record<string, string> | undefined, actionKind = "warm";
  const getEnv = async () => (envCache ??= await resolveSandboxEnv(ctx, userId));
  const boot = async (kind: "create" | "recreate" | "resume") => {
    const ts = Date.now();
    if (kind === "recreate") {
      await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
      await boat.destroy(ctx, ref);
    }
    const next = kind === "resume"
      ? await boat.resume(ctx, { ...ref, options: { ...OPTS, env: await getEnv() } })
      : await boat.create(ctx, { ...ref, options: { ...OPTS, from: SANDBOX_SNAPSHOT, env: await getEnv() } });
    actionKind = kind;
    log(`sandbox_${kind}`, Date.now() - ts, { provider: "boat", snapshot: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, state: next.state });
    return next;
  };
  if (!row?.sandboxId) row = await boot("create");
  else if (check && READY_STATES.has(row.state)) try { row = await boat.refresh(ctx, ref); } catch (e) { if (!isBoatMissing(e)) throw e; row = await boot("recreate"); }
  if (BROKEN_SANDBOX_STATES.has(row.state)) row = await boot("recreate");
  for (let delayMs = 250, deadline = Date.now() + 180_000; !READY_STATES.has(row.state); ) {
    if (await halted()) return { ready: false };
    if (BROKEN_SANDBOX_STATES.has(row.state)) throw new Error(`Boat sandbox ${ref.key} is ${row.state}: ${row.lastError ?? ""}`);
    if (row.state === "archived") try { row = await boot("resume"); } catch (e) { if (!isBoatMissing(e)) throw e; row = await boot("recreate"); }
    else if (Date.now() > deadline) throw new Error(`Boat sandbox timed out (${row.state})`);
    else {
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(2_000, delayMs * 2);
      row = (await ctx.runQuery(boatComp.sandboxes.get, ref))!;
    }
  }
  let peachReady: Promise<void> | undefined;
  const peachKey = env.PEACH_API_KEY?.trim();
  const keyB64 = peachKey ? Buffer.from(peachKey, "utf8").toString("base64") : undefined;
  const now = Date.now();
  if (actionKind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    const cmds = [
      ...(keyB64
        ? [`if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then printf '%s' '${keyB64}' | base64 -d | sudo /usr/local/sbin/peach-bridge-bootstrap; fi`]
        : []),
      buildBackgroundToolchainSyncCommand(keyB64),
    ];
    peachReady = boat.exec(ctx, {
      ...ref,
      command: cmds.join("\n"),
      timeoutSeconds: 25,
    }).then(() => undefined, () => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = boat.exec(ctx, {
      ...ref,
      command: buildBackgroundToolchainSyncCommand(keyB64),
      timeoutSeconds: 10,
    }).then(() => undefined, () => undefined);
  }
  await ctx.runMutation(internal.metering.startSandboxBilling, { userId });
  log("sandbox_ready", Date.now() - t0, { provider: "boat", actionKind, snapshot: SANDBOX_SNAPSHOT, type: SANDBOX_TYPE, threadId });
  return { ready: true, peachReady };
}

const hostTool = <T extends Record<string, unknown>>(
  name: string,
  description: string,
  props: Record<string, "string" | "integer" | "boolean">,
  required: string[],
  writes: boolean,
  execute: FxHostTool<T>["execute"],
): FxHostTool<T> => ({
  name,
  description,
  idempotent: !writes,
  writes,
  execute,
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(Object.entries(props).map(([k, type]) => [k, { type }])),
    required,
  },
});

export type ImageCache = Map<string, Promise<FxToolResult | null>>;

export function buildSandboxTools(p: {
  ctx: ActionCtx;
  userId: Id<"users">;
  gatewayBaseUrl: string;
  onUsage: (u: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cost?: number }) => void;
  readOnly?: boolean;
  peachReady?: Promise<void>;
  imageCache?: ImageCache;
}): FxHostTool[] {
  const { ctx, userId, gatewayBaseUrl, onUsage, readOnly = false, peachReady, imageCache } = p;
  const provider = getSandboxProvider();
  const providerLabel = formatProviderLabel(provider);
  const ref = sandboxRefFor(userId, provider);

  const readFile = hostTool<{ path: string; offset?: number; limit?: number }>(
    "read_file",
    `Read a UTF-8 file or inspect an image from the ${providerLabel} sandbox.`,
    { path: "string", offset: "integer", limit: "integer" },
    ["path"],
    false,
    async ({ path, offset, limit }, { signal }) => {
      signal.throwIfAborted();
      if (/\.(png|jpe?g|webp|gif)$/i.test(path)) {
        const loadImg = async (): Promise<FxToolResult | null> => {
          const safe = path.replace(/'/g, "'\\''");
          const tmp = `/tmp/.img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
          const shrunk = await execSandbox(ctx, ref, {
            command: `export PATH="$HOME/.bun/bin:$PATH"; bun -e 'const img = new Bun.Image(process.argv[1]); const bytes = await img.resize(960, undefined, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).bytes(); process.stdout.write(Buffer.from(bytes).toString("base64"));' '${safe}' 2>/dev/null || (ffmpeg -y -loglevel error -i '${safe}' -vf "scale='min(960,iw)':-2" -q:v 6 '${tmp}' && base64 -w0 '${tmp}' && rm -f '${tmp}')`,
            timeoutSeconds: 15,
            signal,
          }).catch(() => null);
          if (shrunk?.exitCode === 0 && shrunk.stdout.trim()) {
            const b64 = shrunk.stdout.trim();
            return { type: "libfx.tool-result", text: `Loaded ${path} (image/jpeg, ${Math.round((b64.length * 3) / 4)}B resized).`, images: [{ type: "image", mimeType: "image/jpeg", data: b64 }] };
          }
          const base64 = await readSandboxFile(ctx, ref, path, "base64");
          const bytes = Buffer.from(base64, "base64");
          const mimeType = detectImageMediaType(bytes, path);
          return mimeType ? { type: "libfx.tool-result", text: `Loaded ${path} (${mimeType}, ${bytes.byteLength}B).`, images: [{ type: "image", mimeType, data: base64 }] } : null;
        };
        let pending = imageCache?.get(path);
        if (!pending) {
          pending = loadImg();
          imageCache?.set(path, pending);
        }
        const imgRes = await pending;
        if (imgRes) return imgRes;
        imageCache?.delete(path);
      }
      const content = redactSecrets(await readSandboxFile(ctx, ref, path, "utf8"));
      if (offset === undefined && limit === undefined) return trim(content);
      const start = Math.max(0, (offset ?? 1) - 1), lines = content.split("\n");
      return trim(lines.slice(start, limit !== undefined ? start + Math.max(1, limit) : lines.length).join("\n"));
    },
  );

  const webSearch = hostTool<{ query: string; maxResults?: number }>(
    "web_search",
    "Search the web via Convex AI Gateway native grounding.",
    { query: "string", maxResults: "integer" },
    ["query"],
    false,
    async ({ query, maxResults }, { signal, executionId }) => {
      signal.throwIfAborted();
      const creditCheck = await ctx.runAction(internal.metering.checkEffectiveCredits, { userId, required: 1 }).catch(() => null);
      if (creditCheck?.enabled && !creditCheck.allowed) {
        throw new OutOfCreditsError(creditCheck.effectiveBalance, creditCheck.plan);
      }
      const t0 = Date.now();
      const res = await fetch(`${gatewayBaseUrl}/chat/completions`, {
        method: "POST",
        redirect: "manual",
        signal,
        headers: { Authorization: `Bearer ${await getServiceToken("ai-gateway")}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODELS.webSearch,
          user: userId,
          web_search_options: { search_context_size: "medium" },
          plugins: [{ id: "web", engine: "native", max_results: Math.max(1, Math.min(10, Math.floor(maxResults ?? 5))) }],
          messages: [{ role: "system", content: "Return concise, factual answers with versions, dates, and cited URLs." }, { role: "user", content: query }],
        }),
      });
      if (!res.ok) throw new Error(`Web search failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string; annotations?: Array<{ type?: string; url_citation?: { title?: string; url?: string } }> } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number };
      };
      if (json.usage) {
        onUsage({ inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens, cacheReadTokens: json.usage.prompt_tokens_details?.cached_tokens, cost: json.usage.cost });
        await ctx.runAction(internal.metering.settleAiUsage, {
          userId,
          model: MODELS.webSearch,
          actionName: "tool.web_search",
          idempotencyKey: `ws:${userId}:${executionId ?? Date.now()}:${Date.now()}`,
          ...(typeof json.usage.prompt_tokens === "number" ? { promptTokens: json.usage.prompt_tokens } : {}),
          ...(typeof json.usage.completion_tokens === "number" ? { completionTokens: json.usage.completion_tokens } : {}),
          ...(typeof json.usage.prompt_tokens_details?.cached_tokens === "number" ? { cachedTokens: json.usage.prompt_tokens_details.cached_tokens } : {}),
          ...(typeof json.usage.cost === "number" && Number.isFinite(json.usage.cost) ? { costUsd: json.usage.cost } : {}),
          latencyMs: Date.now() - t0,
        }).catch((err) => {
          console.error(JSON.stringify({ category: "metering", event: "web_search_settle_failed", userId, error: err instanceof Error ? err.message : String(err) }));
        });
      }
      const msg = json.choices?.[0]?.message;
      return {
        query,
        answer: trim(msg?.content?.trim() ?? ""),
        sources: (msg?.annotations ?? []).filter((a) => a.type === "url_citation" && a.url_citation?.url).map((a) => ({ title: a.url_citation!.title ?? a.url_citation!.url!, url: a.url_citation!.url! })),
      };
    },
  );

  const listFiles = hostTool<{ dir: string; maxDepth?: number }>(
    "list_files",
    `List files in a directory inside the ${providerLabel} sandbox (excludes node_modules, .git, dist).`,
    { dir: "string", maxDepth: "integer" },
    ["dir"],
    false,
    async ({ dir, maxDepth }, { signal }) => {
      signal.throwIfAborted();
      const depth = Math.max(1, Math.min(6, Math.floor(maxDepth ?? 4)));
      const safeDir = dir.replace(/'/g, "'\\''");
      const r = await execSandbox(ctx, ref, {
        command: `find '${safeDir}' -maxdepth ${depth} -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist/*' -not -path '*/_generated/*' | sort | head -n 300`,
        timeoutSeconds: 30,
        signal,
      });
      return trim(r.stdout || r.stderr || "(empty)");
    },
  );

  const previewUrl = hostTool<{ port: number; rotate?: boolean }>(
    "preview_url",
    `Expose an HTTP/WebSocket port (e.g. 3100 for a dev server or 7670 for the 10-device Peach Canvas) inside the ${providerLabel} sandbox and return its protected HTTPS preview URL. Service must listen on 0.0.0.0 on Cubicle.`,
    { port: "integer", rotate: "boolean" },
    ["port"],
    false,
    async ({ port, rotate }, { signal }) => {
      signal.throwIfAborted();
      const validPort = Math.floor(port);
      if (!Number.isInteger(validPort) || validPort < 1 || validPort > 65535) {
        throw new Error(`Invalid port: ${port}`);
      }
      if (peachReady && validPort === 7670) await peachReady;
      const hosted = await hostSandboxPort(ctx, ref, {
        port: validPort,
        public: false,
        rotate: Boolean(rotate),
      });
      return {
        port: validPort,
        url: hosted.url,
        ...(hosted.browserUrl ? { browserUrl: hosted.browserUrl } : {}),
        ...(hosted.token ? { token: hosted.token } : {}),
        authMode: hosted.authMode,
        provider: hosted.provider,
        reused: hosted.reused,
      };
    },
  );

  if (readOnly) return [listFiles, readFile, webSearch];

  return [
    hostTool<{ command: string; timeoutSeconds?: number; pty?: boolean; transport?: "exec" | "ssh" }>(
      "bash",
      provider === "cubicle"
        ? "Run one shell command in the user's persistent Linux Cubicle sandbox (`exec` has no TTY by default; pass `pty: true` to allocate a pseudo-TTY via `script`/`python3 pty`, or `transport: \"ssh\"` when Cubicle's SSH Gateway + CUBICLE_SSH_PRIVATE_KEY are configured)."
        : "Run one shell command in the user's persistent Ubuntu Boat sandbox (pass `pty: true` if a command requires a pseudo-TTY).",
      { command: "string", timeoutSeconds: "integer", pty: "boolean", transport: "string" },
      ["command"],
      true,
      async ({ command, timeoutSeconds, pty, transport }, { signal }) => {
        signal.throwIfAborted();
        if (peachReady && /\bpeach\b/i.test(command)) await peachReady;
        const r = await execSandbox(ctx, ref, {
          command,
          timeoutSeconds,
          pty: Boolean(pty),
          transport: transport === "ssh" ? "ssh" : "exec",
          signal,
        });
        return {
          exitCode: r.exitCode,
          timedOut: r.timedOut,
          stdout: trim(redactSecrets(r.stdout)),
          stderr: trim(redactSecrets(r.stderr)),
        };
      },
    ),
    readFile,
    hostTool<{ path: string; content: string }>(
      "write_file",
      `Create or overwrite a UTF-8 file in the ${providerLabel} sandbox.`,
      { path: "string", content: "string" },
      ["path", "content"],
      true,
      async ({ path, content }, { signal }) => {
        signal.throwIfAborted();
        await writeSandboxFile(ctx, ref, path, content, "utf8");
        return { ok: true, path, bytes: Buffer.byteLength(content, "utf8") };
      },
    ),
    hostTool<{ path: string; old_string: string; new_string: string }>(
      "edit_file",
      `Replace one exact unique substring in a UTF-8 file in the ${providerLabel} sandbox.`,
      { path: "string", old_string: "string", new_string: "string" },
      ["path", "old_string", "new_string"],
      true,
      async ({ path, old_string, new_string }, { signal }) => {
        signal.throwIfAborted();
        if (!old_string) throw new Error(`old_string must match uniquely in ${path}`);
        if (old_string.length + new_string.length <= 24_000) {
          const payload = Buffer.from(JSON.stringify({ path, old_string, new_string }), "utf8").toString("base64");
          const r = await execSandbox(ctx, ref, {
            command: `export PATH="$HOME/.bun/bin:$PATH"; bun -e 'const fs=require("node:fs");const{path,old_string,new_string}=JSON.parse(Buffer.from(process.argv[1],"base64").toString("utf8"));const c=fs.readFileSync(path,"utf8"),i=c.indexOf(old_string);if(i===-1||c.indexOf(old_string,i+old_string.length)!==-1){process.stderr.write("UNIQUE_MATCH_ERR");process.exit(2);}fs.writeFileSync(path,c.slice(0,i)+new_string+c.slice(i+old_string.length),"utf8");' '${payload}'`,
            timeoutSeconds: 20,
            signal,
          });
          if (r.exitCode === 0) return { ok: true, path };
          if (r.exitCode === 2 && r.stderr.includes("UNIQUE_MATCH_ERR")) throw new Error(`old_string must match uniquely in ${path}`);
        }
        const content = await readSandboxFile(ctx, ref, path, "utf8");
        const i = content.indexOf(old_string);
        if (i === -1 || content.indexOf(old_string, i + old_string.length) !== -1) throw new Error(`old_string must match uniquely in ${path}`);
        await writeSandboxFile(ctx, ref, path, content.slice(0, i) + new_string + content.slice(i + old_string.length), "utf8");
        return { ok: true, path };
      },
    ),
    previewUrl,
    webSearch,
  ];
}
