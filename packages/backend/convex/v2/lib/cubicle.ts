"use node";

import { ConvexError, v } from "convex/values";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../../_generated/server";
import { buildBackgroundToolchainSyncCommand } from "../../agent/toolchainSync";
import {
  BROKEN_SANDBOX_STATES,
  clampTimeoutSeconds,
  PAUSED_SANDBOX_STATES,
  READY_SANDBOX_STATES,
  resolveSandboxEnv,
  SANDBOX_SNAPSHOT,
  SANDBOX_TYPE,
  sandboxRefFor,
  shellSingleQuote,
  WARM_SYNC_INTERVAL_MS,
  wrapShellCommand,
  type EnsureSandboxResult,
  type SandboxExecResult,
  type SandboxHostedPort,
  type SandboxRef,
} from "./sandboxCommon";

export type CubicleBoxSize = "small" | "default" | "large" | "xlarge";
export type CubicleBaseImage = "debian-desktop" | "debian-cloud" | "omarchy-desktop" | "ubuntu-ci";
export type CubicleBoxState =
  | "creating"
  | "starting"
  | "running"
  | "pausing"
  | "paused"
  | "restoring"
  | "deleting"
  | "failed"
  | "unknown";

export type CubicleBox = {
  id: string;
  name: string;
  org: { id: string; name: string };
  size: CubicleBoxSize;
  baseImage: CubicleBaseImage;
  isDesktop: boolean;
  environment: string | null;
  labels: Record<string, string>;
  state: CubicleBoxState;
  memorySaved: boolean;
  failure: string | null;
  pauseOnIdleSeconds: number | null;
  sourceSnapshotId: string | null;
  ssh: {
    user: string;
    host: string | null;
    command: string | null;
    hostname: string | null;
    hostKey: string | null;
  };
  createdAt: string;
};

type CubicleCommandResult = {
  id: string;
  state: "pending" | "running" | "complete" | "timeout" | "cancelled" | "failed";
  exitCode: number | null;
  failure: string | null;
  outputTruncated: boolean;
  stdout?: string | null;
  stderr?: string | null;
};

export type CubicleCreatedPreview = {
  port: number;
  url: string;
  token: string;
  browserUrl: string;
  createdAt: string;
  expiresAt: string | null;
};

type CubicleErrorBody = {
  error?: {
    code?: string;
    message?: string;
    reason?: string;
    retryAfterSeconds?: number;
    errno?: string;
  };
};

export class CubicleError extends Error {
  readonly status: number;
  readonly code: string;
  readonly reason?: string;
  readonly retryAfterSeconds?: number;
  readonly errno?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    opts?: { reason?: string; retryAfterSeconds?: number; errno?: string },
  ) {
    super(message);
    this.name = "CubicleError";
    this.status = status;
    this.code = code;
    this.reason = opts?.reason;
    this.retryAfterSeconds = opts?.retryAfterSeconds;
    this.errno = opts?.errno;
  }
}

export const cubicleError = (err: unknown): CubicleError | null =>
  err instanceof CubicleError ? err : null;

export const CUBICLE_DEFAULT_API_URL = "https://api.cubicle.sh";
const CUBICLE_DEFAULT_IDLE_SECONDS = 3600;
const CUBICLE_ENV_FILE = "/dev/shm/disposabl-env.sh";
const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
const CUBICLE_SETUP_SCRIPT_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const CUBICLE_PEACH_CANVAS_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/peach-canvas.ts";
const CUBICLE_RUNNING_STATES = new Set<CubicleBoxState>(["running"]);
const COMMAND_TERMINAL_STATES = new Set<CubicleCommandResult["state"]>([
  "complete",
  "timeout",
  "cancelled",
  "failed",
]);
const TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null,
  template: null,
  snapshot: null,
  one_version: null,
  peach_cli: null,
  peach_runtime: null,
  sync_version: null,
  setup_sha: null,
};
const lastWarmSyncAt = new Map<string, number>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const makeIdempotencyKey = (prefix: string): string => {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rand}`.slice(0, 200);
};

export const cubicleRef = (userId: string): SandboxRef => sandboxRefFor(userId);

export function cubicleBoxName(ownerId: string, key: string): string {
  const cleanOwner = ownerId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const cleanKey = key.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const input = `${ownerId}:${key}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  const hash = `${h1.toString(36)}${h2.toString(36)}`.slice(0, 12);
  const head = `dsp-${cleanOwner.slice(0, 20) || "u"}-${cleanKey.slice(0, 22) || "sb"}`
    .replace(/-+/g, "-")
    .replace(/-+$/g, "");
  return `${head}-${hash}`.slice(0, 63).replace(/-+$/g, "");
}

export function cubicleTemplateBoxName(environmentName = SANDBOX_SNAPSHOT): string {
  const slug = environmentName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `disposabl-template-${slug || "default"}`.slice(0, 63).replace(/-+$/g, "");
}

export function cubicleBoxRef(name: string, org?: string | null): string {
  const cleanName = name.trim();
  const cleanOrg = org?.trim();
  if (!cleanOrg || cleanName.includes("/")) return cleanName;
  return `${cleanOrg}/${cleanName}`;
}

export function isIncompatibleMemoryError(err: unknown): boolean {
  const c = cubicleError(err);
  if (!c) return false;
  if (c.reason === "box_no_memory") return true;
  return /saved.?memory|incompatible.*memory|memory.*consum|memory.*corrupt|resume.*memory/i.test(
    c.message,
  );
}

export class CubicleClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly org?: string;

  constructor(opts: { apiKey: string; apiUrl?: string; org?: string }) {
    if (!opts.apiKey.trim()) {
      throw new CubicleError(401, "missing_api_key", "CUBICLE_API_KEY is not configured.");
    }
    this.apiKey = opts.apiKey.trim();
    this.baseUrl = (opts.apiUrl?.trim() || CUBICLE_DEFAULT_API_URL).replace(/\/+$/, "");
    this.org = opts.org?.trim() || undefined;
  }

  private async requestRaw(
    method: string,
    path: string,
    opts?: {
      json?: unknown;
      body?: BodyInit;
      contentType?: string;
      idempotencyKey?: string;
      timeoutMs?: number;
      allow404?: boolean;
      retryable?: boolean;
    },
  ): Promise<Response | null> {
    const url = `${this.baseUrl}${path}`;
    const isRetrySafe =
      opts?.retryable ??
      (method === "GET" || method === "PUT" || method === "DELETE" || Boolean(opts?.idempotencyKey));

    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` };
      if (opts?.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey.slice(0, 200);
      let body: BodyInit | undefined = opts?.body;
      if (opts?.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(opts.json);
      } else if (opts?.contentType) {
        headers["Content-Type"] = opts.contentType;
      }

      const res = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(opts?.timeoutMs ?? 90_000),
      });

      if (res.status === 404 && opts?.allow404) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      if (res.ok) return res;

      const text = await res.text().catch(() => "");
      let parsed: CubicleErrorBody | null;
      try {
        parsed = text ? (JSON.parse(text) as CubicleErrorBody) : null;
      } catch {
        parsed = null;
      }
      const errObj = parsed?.error;
      const retryAfterHeader = Number(res.headers.get("retry-after") ?? NaN);
      const retryAfterSeconds =
        typeof errObj?.retryAfterSeconds === "number" && Number.isFinite(errObj.retryAfterSeconds)
          ? errObj.retryAfterSeconds
          : Number.isFinite(retryAfterHeader)
            ? retryAfterHeader
            : undefined;

      if (res.status === 429 && attempt < 2) {
        await sleep(Math.min(15_000, Math.max(500, (retryAfterSeconds ?? 1) * 1000)));
        continue;
      }

      const isTransient =
        res.status === 500 ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504 ||
        (res.status === 409 && errObj?.reason === "retry");
      if (isRetrySafe && isTransient && attempt < 3) {
        await sleep(Math.min(8_000, 500 * 2 ** attempt));
        continue;
      }

      throw new CubicleError(
        res.status,
        errObj?.code || `http_${res.status}`,
        errObj?.message || text.slice(0, 400) || `Cubicle API ${method} ${path} failed (${res.status})`,
        {
          ...(errObj?.reason ? { reason: errObj.reason } : {}),
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
          ...(errObj?.errno ? { errno: errObj.errno } : {}),
        },
      );
    }
  }

  private async requestJson<T>(
    method: string,
    path: string,
    opts?: Parameters<CubicleClient["requestRaw"]>[2],
  ): Promise<T> {
    const res = await this.requestRaw(method, path, opts);
    if (!res) throw new CubicleError(404, "not_found", `Resource not found: ${path}`);
    return (await res.json()) as T;
  }

  createBox(params: {
    name?: string;
    labels?: Record<string, string>;
    size?: CubicleBoxSize;
    baseImage?: CubicleBaseImage;
    pauseOnIdleSeconds?: number | null;
    wait?: boolean;
  }): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("POST", "/v1/boxes", {
      json: {
        ...(this.org ? { org: this.org } : {}),
        ...(params.name ? { name: params.name } : {}),
        ...(params.labels ? { labels: params.labels } : {}),
        ...(params.size ? { size: params.size } : {}),
        ...(params.baseImage ? { baseImage: params.baseImage } : {}),
        ...(params.pauseOnIdleSeconds !== undefined
          ? { pauseOnIdleSeconds: params.pauseOnIdleSeconds }
          : {}),
        ...(params.wait !== undefined ? { wait: params.wait } : {}),
      },
      idempotencyKey: makeIdempotencyKey("create"),
      timeoutMs: params.wait ? 90_000 : 30_000,
    });
  }

  forkBox(
    boxRef: string,
    params: {
      name?: string;
      labels?: Record<string, string | null>;
      pauseOnIdleSeconds?: number | null;
      includeMemory?: boolean;
      wait?: boolean;
    } = {},
  ): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("POST", `/v1/boxes/${encodeURIComponent(boxRef)}/fork`, {
      json: {
        ...(params.name ? { name: params.name } : {}),
        ...(params.labels ? { labels: params.labels } : {}),
        ...(params.pauseOnIdleSeconds !== undefined
          ? { pauseOnIdleSeconds: params.pauseOnIdleSeconds }
          : {}),
        ...(params.includeMemory !== undefined ? { includeMemory: params.includeMemory } : {}),
        ...(params.wait !== undefined ? { wait: params.wait } : {}),
      },
      idempotencyKey: makeIdempotencyKey("fork"),
      timeoutMs: params.wait ? 90_000 : 30_000,
    });
  }

  async getBox(boxRef: string): Promise<CubicleBox | null> {
    const res = await this.requestRaw("GET", `/v1/boxes/${encodeURIComponent(boxRef)}`, {
      allow404: true,
      timeoutMs: 30_000,
    });
    return res ? ((await res.json()) as CubicleBox) : null;
  }

  updateBox(boxRef: string, patch: { pauseOnIdleSeconds?: number | null }): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("PATCH", `/v1/boxes/${encodeURIComponent(boxRef)}`, {
      json: patch,
      timeoutMs: 30_000,
    });
  }

  async deleteBox(boxRef: string, opts?: { wait?: boolean }): Promise<void> {
    const query = opts?.wait ? "?wait=true" : "";
    await this.requestRaw("DELETE", `/v1/boxes/${encodeURIComponent(boxRef)}${query}`, {
      allow404: true,
      timeoutMs: opts?.wait ? 90_000 : 30_000,
    });
  }

  startBox(boxRef: string, opts?: { wait?: boolean }): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("POST", `/v1/boxes/${encodeURIComponent(boxRef)}/start`, {
      json: opts?.wait !== undefined ? { wait: opts.wait } : {},
      timeoutMs: opts?.wait ? 90_000 : 30_000,
      retryable: true,
    });
  }

  pauseBox(boxRef: string, opts?: { includeMemory?: boolean; wait?: boolean }): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("POST", `/v1/boxes/${encodeURIComponent(boxRef)}/pause`, {
      json: {
        includeMemory: opts?.includeMemory ?? true,
        ...(opts?.wait !== undefined ? { wait: opts.wait } : {}),
      },
      timeoutMs: opts?.wait ? 90_000 : 30_000,
      retryable: true,
    });
  }

  async waitForBoxState(
    boxRef: string,
    targets: ReadonlySet<CubicleBoxState>,
    opts?: { timeoutMs?: number; halted?: () => Promise<boolean> },
  ): Promise<CubicleBox | null> {
    const deadline = Date.now() + (opts?.timeoutMs ?? 180_000);
    let delayMs = 250;
    for (;;) {
      if (opts?.halted && (await opts.halted())) return null;
      const box = await this.getBox(boxRef);
      if (!box) return null;
      if (targets.has(box.state) || box.state === "failed") return box;
      if (Date.now() >= deadline) {
        throw new CubicleError(
          504,
          "wait_timeout",
          `Cubicle Box ${boxRef} timed out in state ${box.state}`,
        );
      }
      await sleep(delayMs);
      delayMs = Math.min(2_000, Math.round(delayMs * 1.5));
    }
  }

  private async readStreamText(
    boxRef: string,
    commandId: string,
    stream: "stdout" | "stderr",
  ): Promise<string> {
    const res = await this.requestRaw(
      "GET",
      `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(commandId)}/${stream}`,
      { timeoutMs: 60_000 },
    );
    return res ? await res.text() : "";
  }

  async execCommand(
    boxRef: string,
    params: { argv: string[]; timeoutSeconds?: number },
  ): Promise<SandboxExecResult> {
    const timeoutSeconds = Math.max(1, Math.min(604_800, Math.floor(params.timeoutSeconds ?? 60)));
    const inlineWait = timeoutSeconds <= 60;
    let cmd = await this.requestJson<CubicleCommandResult>(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/commands`,
      {
        json: { argv: params.argv, timeoutSeconds, wait: inlineWait },
        idempotencyKey: makeIdempotencyKey("cmd"),
        timeoutMs: inlineWait ? Math.min(95_000, (timeoutSeconds + 35) * 1000) : 30_000,
      },
    );

    if (!COMMAND_TERMINAL_STATES.has(cmd.state)) {
      const deadline = Date.now() + (timeoutSeconds + 30) * 1000;
      let delayMs = 300;
      while (!COMMAND_TERMINAL_STATES.has(cmd.state)) {
        if (Date.now() >= deadline) {
          await this.requestRaw(
            "POST",
            `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(cmd.id)}/cancel`,
            { timeoutMs: 10_000 },
          ).catch(() => {});
          return {
            exitCode: 124,
            timedOut: true,
            stdout: "",
            stderr: `Command timed out after ${timeoutSeconds}s`,
          };
        }
        await sleep(delayMs);
        delayMs = Math.min(1_500, Math.round(delayMs * 1.4));
        cmd = await this.requestJson<CubicleCommandResult>(
          "GET",
          `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(cmd.id)}`,
          { timeoutMs: 30_000 },
        );
      }
    }

    const [stdout, stderr] = await Promise.all([
      typeof cmd.stdout === "string"
        ? Promise.resolve(cmd.stdout)
        : this.readStreamText(boxRef, cmd.id, "stdout"),
      typeof cmd.stderr === "string"
        ? Promise.resolve(cmd.stderr)
        : this.readStreamText(boxRef, cmd.id, "stderr"),
    ]);

    return {
      exitCode: cmd.exitCode ?? (cmd.state === "timeout" ? 124 : 1),
      timedOut: cmd.state === "timeout",
      stdout,
      stderr: stderr || (cmd.state === "failed" && cmd.failure ? cmd.failure : ""),
    };
  }

  async readFile(
    boxRef: string,
    path: string,
    encoding: "utf8" | "base64" = "utf8",
  ): Promise<string> {
    const res = await this.requestRaw(
      "GET",
      `/v1/boxes/${encodeURIComponent(boxRef)}/files?path=${encodeURIComponent(path)}`,
      { timeoutMs: 60_000 },
    );
    if (!res) throw new CubicleError(404, "not_found", `File not found: ${path}`);
    return Buffer.from(await res.arrayBuffer()).toString(encoding);
  }

  async writeFile(
    boxRef: string,
    path: string,
    content: string | Uint8Array,
    encoding: "utf8" | "base64" = "utf8",
  ): Promise<void> {
    const bytes = typeof content === "string" ? Buffer.from(content, encoding) : content;
    await this.requestRaw(
      "PUT",
      `/v1/boxes/${encodeURIComponent(boxRef)}/files?path=${encodeURIComponent(path)}`,
      {
        body: bytes as unknown as BodyInit,
        contentType: "application/octet-stream",
        timeoutMs: 60_000,
      },
    );
  }

  createPreview(boxRef: string, params: { port: number }): Promise<CubicleCreatedPreview> {
    return this.requestJson<CubicleCreatedPreview>(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/previews`,
      { json: { port: params.port }, timeoutMs: 30_000 },
    );
  }
}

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
  throw new ConvexError(
    `Invalid CUBICLE_SANDBOX_SIZE "${raw}". Expected small, default, large, or xlarge.`,
  );
}

function getCubicleBaseImage(): CubicleBaseImage {
  const raw = env.CUBICLE_BASE_IMAGE?.trim().toLowerCase() || "ubuntu-ci";
  if (
    raw === "debian-desktop" ||
    raw === "debian-cloud" ||
    raw === "omarchy-desktop" ||
    raw === "ubuntu-ci"
  ) {
    return raw;
  }
  throw new ConvexError(
    `Invalid CUBICLE_BASE_IMAGE "${raw}". Expected debian-desktop, debian-cloud, omarchy-desktop, or ubuntu-ci.`,
  );
}

function buildEnvFileContent(vars: Record<string, string>): string {
  const lines = ["# Ephemeral Disposabl session env (wiped on pause/stop)"];
  for (const [k, val] of Object.entries(vars)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    lines.push(`export ${k}=${shellSingleQuote(val)}`);
  }
  return `${lines.join("\n")}\n`;
}

async function writeCubicleEnvFile(
  client: CubicleClient,
  boxId: string,
  vars: Record<string, string>,
) {
  await client.writeFile(boxId, CUBICLE_ENV_FILE, buildEnvFileContent(vars), "utf8");
  await client.execCommand(boxId, { argv: ["chmod", "0600", CUBICLE_ENV_FILE], timeoutSeconds: 15 });
}

async function syncCubicleRow(ctx: ActionCtx, ref: SandboxRef, box: CubicleBox) {
  await ctx.runMutation(internal.v2.lib.cubicleStore.upsert, {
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

function shouldFallbackFromForkError(err: unknown): boolean {
  const c = cubicleError(err);
  if (!c) return false;
  if (c.status === 404 || c.status === 503) return true;
  if (c.status === 409 && c.reason === "box_busy") return true;
  if (c.status === 403 && c.code === "plan_required") return true;
  return false;
}

export async function createCubicle(
  ctx: ActionCtx,
  userId: Id<"users">,
  ref: SandboxRef = cubicleRef(userId),
  opts?: { recreate?: boolean; previousBoxId?: string },
): Promise<{ box: CubicleBox; needsBaseImageBootstrap: boolean }> {
  const client = getCubicleClient();
  const boxName = cubicleBoxName(ref.ownerId, ref.key);
  const templateBoxRef = cubicleBoxRef(cubicleTemplateBoxName(SANDBOX_SNAPSHOT), env.CUBICLE_ORG);
  const size = getCubicleSize();
  const baseImage = getCubicleBaseImage();
  const ownerLabel = ref.ownerId.slice(0, 64);

  if (opts?.recreate) {
    await ctx.runAction(internal.metering.flushSandboxBilling, { userId }).catch(() => {});
    if (opts.previousBoxId) await client.deleteBox(opts.previousBoxId, { wait: true }).catch(() => {});
    await client.deleteBox(boxName, { wait: true }).catch(() => {});
    await ctx.runMutation(internal.v2.lib.cubicleStore.remove, ref);
  }

  const forkLabels: Record<string, string | null> = {
    ...TEMPLATE_CLEANUP_LABELS,
    app: "disposabl",
    owner: ownerLabel,
  };

  let box: CubicleBox | null = null;
  let needsBaseImageBootstrap = false;

  for (let busyAttempt = 0; ; busyAttempt++) {
    try {
      box = await client.forkBox(templateBoxRef, {
        name: boxName,
        pauseOnIdleSeconds: CUBICLE_DEFAULT_IDLE_SECONDS,
        labels: forkLabels,
        wait: true,
      });
      break;
    } catch (err) {
      const c = cubicleError(err);
      if (c?.status === 409 && c.reason === "name_taken") {
        const existing = await client.getBox(boxName);
        if (existing) {
          box = existing;
          break;
        }
      }
      if (c?.status === 409 && c.reason === "box_busy" && busyAttempt < 2) {
        await sleep(1_500 * (busyAttempt + 1));
        continue;
      }
      if (isIncompatibleMemoryError(err)) {
        try {
          box = await client.forkBox(templateBoxRef, {
            name: boxName,
            pauseOnIdleSeconds: CUBICLE_DEFAULT_IDLE_SECONDS,
            labels: forkLabels,
            includeMemory: false,
            wait: true,
          });
          break;
        } catch (diskErr) {
          const dc = cubicleError(diskErr);
          if (dc?.status === 409 && dc.reason === "name_taken") {
            const existing = await client.getBox(boxName);
            if (existing) {
              box = existing;
              break;
            }
          }
          if (!shouldFallbackFromForkError(diskErr)) throw diskErr;
        }
      } else if (!shouldFallbackFromForkError(err)) {
        throw err;
      }
      break;
    }
  }

  if (!box) {
    try {
      box = await client.createBox({
        name: boxName,
        size,
        baseImage,
        pauseOnIdleSeconds: CUBICLE_DEFAULT_IDLE_SECONDS,
        labels: { app: "disposabl", owner: ownerLabel },
        wait: true,
      });
      needsBaseImageBootstrap = true;
    } catch (err) {
      const c = cubicleError(err);
      if (c?.status === 409 && c.reason === "name_taken") {
        const existing = await client.getBox(boxName);
        if (existing) box = existing;
      }
      if (!box) throw err;
    }
  }

  await syncCubicleRow(ctx, ref, box);
  return { box, needsBaseImageBootstrap };
}

export async function resumeCubicle(
  ctx: ActionCtx,
  ref: SandboxRef,
  boxId: string,
): Promise<CubicleBox> {
  const client = getCubicleClient();
  let box: CubicleBox;
  try {
    box = await client.startBox(boxId, { wait: true });
  } catch (err) {
    if (isIncompatibleMemoryError(err)) {
      await client.pauseBox(boxId, { includeMemory: false, wait: true }).catch(() => {});
      box = await client.startBox(boxId, { wait: true });
    } else {
      throw err;
    }
  }
  await syncCubicleRow(ctx, ref, box);
  return box;
}

async function bootstrapFreshBaseBox(client: CubicleClient, boxId: string): Promise<void> {
  const cmd = [
    "set -euo pipefail",
    `TMP_SETUP="$(mktemp /tmp/setup-disposabl.XXXXXX)"`,
    `trap 'rm -f "$TMP_SETUP"' EXIT`,
    `curl -fsSL --retry 2 --connect-timeout 15 '${CUBICLE_SETUP_SCRIPT_URL}' -o "$TMP_SETUP"`,
    `chmod 0755 "$TMP_SETUP"`,
    `sudo env SANDBOX_USER=cubicle PEACH_CANVAS_URL='${CUBICLE_PEACH_CANVAS_URL}' bash "$TMP_SETUP"`,
  ].join("\n");
  const res = await client.execCommand(boxId, { argv: ["bash", "-lc", cmd], timeoutSeconds: 480 });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(
      `Cubicle base-image bootstrap failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-600)}`,
    );
  }
}

async function runBootstrapAndToolchainSync(
  client: CubicleClient,
  boxId: string,
  opts: { peachKey?: string; bootstrapBridge: boolean },
): Promise<void> {
  const key = opts.peachKey?.trim() || "";
  if (key) {
    await client.writeFile(boxId, CUBICLE_PEACH_KEY_FILE, key, "utf8");
  }
  const cmds = [
    ...(key
      ? [`trap 'rm -f ${CUBICLE_PEACH_KEY_FILE}' EXIT`, `chmod 0600 ${CUBICLE_PEACH_KEY_FILE}`]
      : []),
    ...(key && opts.bootstrapBridge
      ? [
          `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < ${CUBICLE_PEACH_KEY_FILE}; fi`,
        ]
      : []),
    buildBackgroundToolchainSyncCommand(
      undefined,
      key ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined,
    ),
  ];
  await client.execCommand(boxId, {
    argv: ["bash", "-lc", cmds.join("\n")],
    timeoutSeconds: opts.bootstrapBridge ? 25 : 15,
  });
}

export async function ensureCubicle(
  ctx: ActionCtx,
  opts: {
    userId: Id<"users">;
    ref?: SandboxRef;
    check?: boolean;
    isHalted?: () => Promise<boolean> | boolean;
  },
): Promise<EnsureSandboxResult> {
  const { userId, check = true, isHalted } = opts;
  const ref = opts.ref ?? cubicleRef(userId);
  const halted = async () => Boolean(await isHalted?.());
  const client = getCubicleClient();
  const boxName = cubicleBoxName(ref.ownerId, ref.key);

  let row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row) {
    const legacyRow = await ctx.runQuery(internal.v2.lib.cubicleStore.getLatestForOwner, {
      ownerId: ref.ownerId,
    });
    if (legacyRow && legacyRow.key !== ref.key) {
      await ctx.runMutation(internal.v2.lib.cubicleStore.migrateKey, {
        id: legacyRow._id,
        key: ref.key,
      });
      row = { ...legacyRow, key: ref.key };
    }
  }

  let actionKind: "warm" | "create" | "recreate" | "resume" = "warm";
  let needsBaseImageBootstrap = false;
  let box: CubicleBox | null = null;

  if (row?.boxId) {
    if (check || !READY_SANDBOX_STATES.has(row.status)) {
      box = await client.getBox(row.boxId);
      if (!box) {
        const created = await createCubicle(ctx, userId, ref, {
          recreate: true,
          previousBoxId: row.boxId,
        });
        box = created.box;
        needsBaseImageBootstrap = created.needsBaseImageBootstrap;
        actionKind = "recreate";
      } else {
        await syncCubicleRow(ctx, ref, box);
      }
    }
  } else {
    box = await client.getBox(boxName);
    if (box) {
      await syncCubicleRow(ctx, ref, box);
    } else {
      const created = await createCubicle(ctx, userId, ref);
      box = created.box;
      needsBaseImageBootstrap = created.needsBaseImageBootstrap;
      actionKind = "create";
    }
  }

  if (box && BROKEN_SANDBOX_STATES.has(box.state)) {
    const created = await createCubicle(ctx, userId, ref, {
      recreate: true,
      previousBoxId: box.id,
    });
    box = created.box;
    needsBaseImageBootstrap = created.needsBaseImageBootstrap;
    actionKind = "recreate";
  }

  if (box && PAUSED_SANDBOX_STATES.has(box.state)) {
    box = await resumeCubicle(ctx, ref, box.id);
    actionKind = "resume";
  }

  if (box && !CUBICLE_RUNNING_STATES.has(box.state)) {
    box = await client.waitForBoxState(box.id, CUBICLE_RUNNING_STATES, {
      timeoutMs: 180_000,
      halted,
    });
    if (!box) {
      if (await halted()) return { ready: false };
      const created = await createCubicle(ctx, userId, ref, { recreate: true });
      box = created.box;
      needsBaseImageBootstrap = created.needsBaseImageBootstrap;
      actionKind = "recreate";
    }
    if (BROKEN_SANDBOX_STATES.has(box.state)) {
      throw new Error(`Cubicle Box ${box.name} is ${box.state}: ${box.failure ?? ""}`);
    }
    await syncCubicleRow(ctx, ref, box);
  }

  const finalRow = box ? null : await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  const boxId = box?.id ?? finalRow?.boxId;
  if (!boxId) throw new ConvexError("Cubicle Box ID missing after boot.");

  if (needsBaseImageBootstrap) {
    await bootstrapFreshBaseBox(client, boxId);
  }

  if (actionKind !== "warm" || !row) {
    const sessionEnv = await resolveSandboxEnv(ctx, userId);
    await writeCubicleEnvFile(client, boxId, sessionEnv);
  }

  let peachReady: Promise<void> | undefined;
  const peachKey = env.PEACH_API_KEY?.trim();
  const now = Date.now();
  if (actionKind !== "warm") {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = runBootstrapAndToolchainSync(client, boxId, {
      peachKey,
      bootstrapBridge: true,
    }).catch(() => undefined);
  } else if (now - (lastWarmSyncAt.get(ref.key) ?? 0) >= WARM_SYNC_INTERVAL_MS) {
    lastWarmSyncAt.set(ref.key, now);
    peachReady = runBootstrapAndToolchainSync(client, boxId, {
      peachKey,
      bootstrapBridge: false,
    }).catch(() => undefined);
  }

  await ctx.runMutation(internal.metering.startSandboxBilling, { userId });
  return { ready: true, peachReady };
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
      "CUBICLE_SSH_PRIVATE_KEY is not configured. Use default exec mode (with pty: true when a TTY is needed) or configure CUBICLE_SSH_PRIVATE_KEY with Cubicle's SSH Gateway.",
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
      sshArgs.push(
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        `UserKnownHostsFile=${knownHostsPath}`,
      );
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
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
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

export async function execCubicle(
  ctx: ActionCtx,
  ref: SandboxRef,
  params: {
    command: string;
    cwd?: string;
    timeoutSeconds?: number;
    pty?: boolean;
    transport?: "exec" | "ssh";
    signal?: AbortSignal;
  },
): Promise<SandboxExecResult> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);

  const timeoutSeconds = clampTimeoutSeconds(params.timeoutSeconds);
  const wrapped = wrapShellCommand(params.command, {
    cwd: params.cwd,
    pty: params.pty,
    sourceEnvFile: CUBICLE_ENV_FILE,
  });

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
  return client.execCommand(row.boxId, { argv: ["bash", "-lc", wrapped], timeoutSeconds });
}

export async function readCubicleFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<string> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);
  return getCubicleClient().readFile(row.boxId, path, encoding);
}

export async function writeCubicleFile(
  ctx: ActionCtx,
  ref: SandboxRef,
  path: string,
  content: string,
  encoding: "utf8" | "base64" = "utf8",
): Promise<void> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);
  await getCubicleClient().writeFile(row.boxId, path, content, encoding);
}

export async function updateCubicleTtl(
  ctx: ActionCtx,
  ref: SandboxRef,
  ttlSeconds: number,
): Promise<void> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId) return;
  await getCubicleClient()
    .updateBox(row.boxId, { pauseOnIdleSeconds: Math.max(60, Math.floor(ttlSeconds)) })
    .catch(() => {});
}

export async function stopCubicle(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  const apiKey = env.CUBICLE_API_KEY?.trim() || "";
  if (!apiKey) return;
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId || row.status === "paused") return;

  const client = getCubicleClient();
  await client
    .execCommand(row.boxId, {
      argv: ["sh", "-c", `rm -f ${CUBICLE_ENV_FILE} ${CUBICLE_PEACH_KEY_FILE}`],
      timeoutSeconds: 15,
    })
    .catch(() => {});

  const paused = await client.pauseBox(row.boxId, { includeMemory: true, wait: true }).catch(() => null);
  if (paused) {
    await ctx.runMutation(internal.v2.lib.cubicleStore.setState, {
      ownerId: ref.ownerId,
      key: ref.key,
      status: paused.state,
      memorySaved: paused.memorySaved,
      failure: paused.failure ?? undefined,
    });
  }
}

export async function destroyCubicle(ctx: ActionCtx, ref: SandboxRef): Promise<void> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  const client = getCubicleClient();
  if (row?.boxId) await client.deleteBox(row.boxId, { wait: true }).catch(() => {});
  await client.deleteBox(cubicleBoxName(ref.ownerId, ref.key), { wait: true }).catch(() => {});
  await ctx.runMutation(internal.v2.lib.cubicleStore.remove, ref);
}

export async function hostCubiclePort(
  ctx: ActionCtx,
  ref: SandboxRef,
  opts: { port: number; rotate?: boolean },
): Promise<SandboxHostedPort> {
  const row = await ctx.runQuery(internal.v2.lib.cubicleStore.get, ref);
  if (!row?.boxId) throw new ConvexError(`Cubicle sandbox ${ref.key} is not initialized.`);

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

  const created = await getCubicleClient().createPreview(row.boxId, { port: opts.port });
  await ctx.runMutation(internal.v2.lib.cubicleStore.setPreview, {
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

export const stopBox = internalAction({
  args: { ownerId: v.string(), key: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerId, key }): Promise<null> => {
    await stopCubicle(ctx, { ownerId, key });
    return null;
  },
});
