import { base64ToBytes, bytesToBase64 } from "../lib/core";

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
export type CubicleBoxSsh = {
  user: string;
  host: string | null;
  command: string | null;
  hostname: string | null;
  hostKey: string | null;
};
export type CubicleBoxForkSource = { boxId: string; boxName: string; memorySaved?: boolean };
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
  lastActivityAt: string | null;
  pauseAt: string | null;
  expiresAt: string | null;
  sourceSnapshotId: string | null;
  forkedFrom?: CubicleBoxForkSource | null;
  ssh: CubicleBoxSsh;
  createdAt: string;
};
export type CubicleCommandResult = {
  id: string;
  state: "pending" | "running" | "complete" | "timeout" | "cancelled" | "failed";
  exitCode: number | null;
  failure: string | null;
  outputTruncated: boolean;
  stdout?: string | null;
  stderr?: string | null;
};
export type CubicleExecResult = {
  id: string;
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  state: CubicleCommandResult["state"];
  failure: string | null;
};
export type CubiclePreview = {
  port: number;
  url: string;
  createdAt: string;
  expiresAt: string | null;
};
export type CubicleCreatedPreview = CubiclePreview & { token: string; browserUrl: string };
export type CubicleSnapshot = {
  id: string;
  name: string;
  state: string;
  box?: { id: string; name: string };
  org?: { id: string; name: string };
  size?: CubicleBoxSize;
  memorySaved?: boolean;
  failure?: string | null;
  createdAt?: string;
};
export type CubicleErrorBody = {
  error?: {
    code?: string;
    message?: string;
    reason?: string;
    retryAfterSeconds?: number;
    errno?: string;
  };
};
export type CubicleClientOptions = {
  apiKey: string;
  apiUrl?: string;
  org?: string;
  fetchImpl?: typeof fetch;
  maxRateLimitRetries?: number;
  maxTransientRetries?: number;
  retryBaseDelayMs?: number;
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

export const cubicleError = (e: unknown): CubicleError | null =>
  e instanceof CubicleError ? e : null;
export const CUBICLE_DEFAULT_API_URL = "https://api.cubicle.sh";

const TERMINAL_CMD_STATES = new Set<CubicleCommandResult["state"]>([
  "complete",
  "timeout",
  "cancelled",
  "failed",
]);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const enc = new TextEncoder(),
  dec = new TextDecoder();
const boxPath = (boxRef: string, suffix = "") => `/v1/boxes/${encodeURIComponent(boxRef)}${suffix}`;
const compact = (obj: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
const makeIdemKey = (prefix: string) =>
  `${prefix}-${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`}`.slice(
    0,
    200,
  );

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function cubicleBoxName(ownerId: string, key: string): string {
  const clean = (s: string, max: number, fb: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max) || fb;
  const input = `${ownerId}:${key}`;
  let h1 = 0x811c9dc5,
    h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  const head = `dsp-${clean(ownerId, 20, "u")}-${clean(key, 22, "sb")}`
    .replace(/-+/g, "-")
    .replace(/-+$/g, "");
  return `${head}-${`${h1.toString(36)}${h2.toString(36)}`.slice(0, 12)}`
    .slice(0, 63)
    .replace(/-+$/g, "");
}

export const cubicleTemplateBoxName = (envName = "disposabl-environment") =>
  `disposabl-template-${
    envName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "") || "default"
  }`
    .slice(0, 63)
    .replace(/-+$/g, "");
export const cubicleBoxRef = (name: string, org?: string | null) => {
  const [n, o] = [name.trim(), org?.trim()];
  return !o || n.includes("/") ? n : `${o}/${n}`;
};
export const isIncompatibleMemoryError = (err: unknown) => {
  const c = cubicleError(err);
  return Boolean(
    c &&
    (c.reason === "box_no_memory" ||
      /saved.?memory|incompatible.*memory|memory.*consum|memory.*corrupt|resume.*memory/i.test(
        c.message,
      )),
  );
};

type ReqOpts = {
  json?: unknown;
  body?: BodyInit;
  contentType?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  timeoutMs?: number;
  allow404?: boolean;
  retryable?: boolean;
};

export class CubicleClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly org?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRateLimitRetries: number;
  private readonly maxTransientRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(opts: CubicleClientOptions) {
    if (!opts.apiKey.trim())
      throw new CubicleError(
        401,
        "missing_api_key",
        "CUBICLE_API_KEY (or CB_SDK_API_KEY) is not configured.",
      );
    this.apiKey = opts.apiKey.trim();
    this.baseUrl = (opts.apiUrl?.trim() || CUBICLE_DEFAULT_API_URL).replace(/\/+$/, "");
    this.org = opts.org?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? 2;
    this.maxTransientRetries = opts.maxTransientRetries ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
  }

  private async requestRaw(method: string, path: string, opts?: ReqOpts): Promise<Response | null> {
    const isRetrySafe =
      opts?.retryable ??
      (method === "GET" ||
        method === "PUT" ||
        method === "DELETE" ||
        Boolean(opts?.idempotencyKey));
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiKey}`,
        ...(opts?.headers ?? {}),
      };
      if (opts?.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey.slice(0, 200);
      let body: BodyInit | undefined = opts?.body;
      if (opts?.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(opts.json);
      } else if (opts?.contentType) headers["Content-Type"] = opts.contentType;

      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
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
      let errObj: CubicleErrorBody["error"];
      try {
        errObj = text ? (JSON.parse(text) as CubicleErrorBody).error : undefined;
      } catch {
        /* non-JSON */
      }
      const retryHeader = Number(res.headers.get("retry-after") ?? NaN);
      const retryAfterSeconds =
        typeof errObj?.retryAfterSeconds === "number" && Number.isFinite(errObj.retryAfterSeconds)
          ? errObj.retryAfterSeconds
          : Number.isFinite(retryHeader)
            ? retryHeader
            : undefined;

      if (res.status === 429 && attempt < this.maxRateLimitRetries) {
        await sleep(Math.min(15_000, Math.max(500, (retryAfterSeconds ?? 1) * 1000)));
        continue;
      }
      if (
        isRetrySafe &&
        ([500, 502, 503, 504].includes(res.status) ||
          (res.status === 409 && errObj?.reason === "retry")) &&
        attempt < this.maxTransientRetries
      ) {
        await sleep(Math.min(8_000, this.retryBaseDelayMs * 2 ** attempt));
        continue;
      }
      throw new CubicleError(
        res.status,
        errObj?.code || `http_${res.status}`,
        errObj?.message ||
          text.slice(0, 400) ||
          `Cubicle API ${method} ${path} failed (${res.status})`,
        {
          ...(errObj?.reason && { reason: errObj.reason }),
          ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
          ...(errObj?.errno && { errno: errObj.errno }),
        },
      );
    }
  }

  private async requestJson<T>(method: string, path: string, opts?: ReqOpts): Promise<T> {
    const res = await this.requestRaw(method, path, opts);
    if (!res) throw new CubicleError(404, "not_found", `Resource not found: ${path}`);
    return (await res.json()) as T;
  }

  createBox(p: {
    name?: string;
    org?: string;
    labels?: Record<string, string>;
    size?: CubicleBoxSize;
    baseImage?: CubicleBaseImage;
    environment?: string;
    pauseOnIdleSeconds?: number | null;
    snapshotId?: string;
    includeMemory?: boolean;
    wait?: boolean;
    idempotencyKey?: string;
  }): Promise<CubicleBox> {
    const { idempotencyKey, baseImage, snapshotId, org, ...r } = p;
    return this.requestJson("POST", "/v1/boxes", {
      json: compact({
        ...r,
        org: org ?? this.org,
        ...(snapshotId ? { snapshotId } : { baseImage }),
      }),
      idempotencyKey: idempotencyKey ?? makeIdemKey("create"),
      timeoutMs: p.wait ? 90_000 : 30_000,
    });
  }
  forkBox(
    boxRef: string,
    p: {
      name?: string;
      labels?: Record<string, string | null>;
      pauseOnIdleSeconds?: number | null;
      environment?: string | null;
      includeMemory?: boolean;
      wait?: boolean;
      idempotencyKey?: string;
    } = {},
  ): Promise<CubicleBox> {
    const { idempotencyKey, ...r } = p;
    return this.requestJson("POST", boxPath(boxRef, "/fork"), {
      json: compact(r),
      idempotencyKey: idempotencyKey ?? makeIdemKey("fork"),
      timeoutMs: p.wait ? 90_000 : 30_000,
    });
  }
  async getBox(boxRef: string): Promise<CubicleBox | null> {
    const res = await this.requestRaw("GET", boxPath(boxRef), {
      allow404: true,
      timeoutMs: 30_000,
    });
    return res ? ((await res.json()) as CubicleBox) : null;
  }
  updateBox(
    boxRef: string,
    patch: {
      name?: string;
      labels?: Record<string, string | null>;
      pauseOnIdleSeconds?: number | null;
      environment?: string | null;
    },
  ): Promise<CubicleBox> {
    return this.requestJson("PATCH", boxPath(boxRef), { json: patch, timeoutMs: 30_000 });
  }
  async deleteBox(boxRef: string, opts?: { wait?: boolean }) {
    await this.requestRaw("DELETE", boxPath(boxRef, opts?.wait ? "?wait=true" : ""), {
      allow404: true,
      timeoutMs: opts?.wait ? 90_000 : 30_000,
    });
  }
  startBox(boxRef: string, opts?: { wait?: boolean }): Promise<CubicleBox> {
    return this.requestJson("POST", boxPath(boxRef, "/start"), {
      json: compact({ wait: opts?.wait }),
      timeoutMs: opts?.wait ? 90_000 : 30_000,
      retryable: true,
    });
  }
  pauseBox(
    boxRef: string,
    opts?: { includeMemory?: boolean; wait?: boolean },
  ): Promise<CubicleBox> {
    return this.requestJson("POST", boxPath(boxRef, "/pause"), {
      json: compact({ includeMemory: opts?.includeMemory ?? true, wait: opts?.wait }),
      timeoutMs: opts?.wait ? 90_000 : 30_000,
      retryable: true,
    });
  }
  async cancelCommand(boxRef: string, commandId: string) {
    await this.requestRaw(
      "POST",
      boxPath(boxRef, `/commands/${encodeURIComponent(commandId)}/cancel`),
      { timeoutMs: 10_000 },
    ).catch(() => {});
  }
  createPreview(
    boxRef: string,
    p: { port: number; expiresAt?: string },
  ): Promise<CubicleCreatedPreview> {
    return this.requestJson("POST", boxPath(boxRef, "/previews"), {
      json: compact(p),
      timeoutMs: 30_000,
    });
  }
  async listPreviews(boxRef: string): Promise<CubiclePreview[]> {
    return (
      (
        await this.requestJson<{ items: CubiclePreview[] }>("GET", boxPath(boxRef, "/previews"), {
          timeoutMs: 30_000,
        })
      ).items ?? []
    );
  }
  async listSnapshots(p?: { box?: string; limit?: number }): Promise<CubicleSnapshot[]> {
    const qs = new URLSearchParams({
      ...(p?.box && { box: p.box }),
      limit: String(p?.limit ?? 100),
    });
    return (
      (
        await this.requestJson<{ items: CubicleSnapshot[] }>("GET", `/v1/snapshots?${qs}`, {
          timeoutMs: 30_000,
        })
      ).items ?? []
    );
  }
  async deleteSnapshot(snapshotId: string) {
    await this.requestRaw("DELETE", `/v1/snapshots/${encodeURIComponent(snapshotId)}`, {
      allow404: true,
      timeoutMs: 30_000,
    });
  }

  async waitForBoxState(
    boxRef: string,
    targets: ReadonlySet<CubicleBoxState>,
    opts?: { timeoutMs?: number; halted?: () => Promise<boolean> },
  ): Promise<CubicleBox | null> {
    for (
      let delayMs = 250, deadline = Date.now() + (opts?.timeoutMs ?? 180_000);
      ;
      delayMs = Math.min(2_000, Math.round(delayMs * 1.5))
    ) {
      if (opts?.halted && (await opts.halted())) return null;
      const box = await this.getBox(boxRef);
      if (!box || targets.has(box.state) || box.state === "failed") return box;
      if (Date.now() >= deadline)
        throw new CubicleError(
          504,
          "wait_timeout",
          `Cubicle Box ${boxRef} timed out in state ${box.state}`,
        );
      await sleep(delayMs);
    }
  }

  async execCommand(
    boxRef: string,
    p: {
      argv: string[];
      cwd?: string;
      env?: Record<string, string>;
      stdin?: string;
      timeoutSeconds?: number;
      idempotencyKey?: string;
      signal?: AbortSignal;
    },
  ): Promise<CubicleExecResult> {
    p.signal?.throwIfAborted();
    const timeoutSeconds = Math.max(1, Math.min(604_800, Math.floor(p.timeoutSeconds ?? 60))),
      inlineWait = timeoutSeconds <= 60 && !p.signal;
    let cmd = await this.requestJson<CubicleCommandResult>("POST", boxPath(boxRef, "/commands"), {
      json: compact({
        argv: p.argv,
        cwd: p.cwd,
        env: p.env,
        stdin: p.stdin,
        timeoutSeconds,
        wait: inlineWait,
      }),
      idempotencyKey: p.idempotencyKey ?? makeIdemKey("cmd"),
      timeoutMs: inlineWait ? Math.min(95_000, (timeoutSeconds + 35) * 1000) : 30_000,
    });
    const cancelAndThrow = async (): Promise<never> => {
      if (!TERMINAL_CMD_STATES.has(cmd.state)) await this.cancelCommand(boxRef, cmd.id);
      p.signal?.throwIfAborted();
      throw new Error("Command cancelled");
    };
    if (p.signal?.aborted) await cancelAndThrow();
    if (!TERMINAL_CMD_STATES.has(cmd.state)) {
      for (
        let delayMs = 300, deadline = Date.now() + (timeoutSeconds + 30) * 1000;
        !TERMINAL_CMD_STATES.has(cmd.state);
        delayMs = Math.min(1_500, Math.round(delayMs * 1.4))
      ) {
        if (p.signal?.aborted) await cancelAndThrow();
        if (Date.now() >= deadline) {
          await this.cancelCommand(boxRef, cmd.id);
          return {
            id: cmd.id,
            exitCode: 124,
            timedOut: true,
            stdout: "",
            stderr: `Command timed out after ${timeoutSeconds}s`,
            outputTruncated: false,
            state: "timeout",
            failure: "client_wait_timeout",
          };
        }
        await sleepAbortable(delayMs, p.signal);
        if (p.signal?.aborted) await cancelAndThrow();
        cmd = await this.requestJson<CubicleCommandResult>(
          "GET",
          boxPath(boxRef, `/commands/${encodeURIComponent(cmd.id)}`),
          { timeoutMs: 30_000 },
        );
      }
    }
    const readStream = async (s: "stdout" | "stderr") =>
      (
        await this.requestRaw(
          "GET",
          boxPath(boxRef, `/commands/${encodeURIComponent(cmd.id)}/${s}`),
          { timeoutMs: 60_000 },
        )
      )?.text() ?? "";
    const [stdout, stderr] = await Promise.all([
      typeof cmd.stdout === "string" ? Promise.resolve(cmd.stdout) : readStream("stdout"),
      typeof cmd.stderr === "string" ? Promise.resolve(cmd.stderr) : readStream("stderr"),
    ]);
    return {
      id: cmd.id,
      exitCode: cmd.exitCode ?? (cmd.state === "timeout" ? 124 : 1),
      timedOut: cmd.state === "timeout",
      stdout,
      stderr: stderr || (cmd.state === "failed" && cmd.failure ? cmd.failure : ""),
      outputTruncated: Boolean(cmd.outputTruncated),
      state: cmd.state,
      failure: cmd.failure,
    };
  }

  async readFileBytes(boxRef: string, path: string, maxBytes?: number): Promise<Uint8Array> {
    const res = await this.requestRaw(
      "GET",
      boxPath(boxRef, `/files?path=${encodeURIComponent(path)}`),
      { timeoutMs: 60_000 },
    );
    if (!res) throw new CubicleError(404, "not_found", `File not found: ${path}`);
    const limitMsg = () =>
      `File ${path} exceeds the ${Math.round((maxBytes ?? 0) / (1024 * 1024))} MB limit.`;
    const len = Number(res.headers.get("content-length") ?? "");
    if (maxBytes !== undefined && Number.isFinite(len) && len > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(limitMsg());
    }
    if (maxBytes === undefined || !res.body) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw new Error(limitMsg());
      return bytes;
    }
    const reader = res.body.getReader(),
      chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          if ((total += value.byteLength) > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(limitMsg());
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(total);
    for (let offset = 0, i = 0; i < chunks.length; offset += chunks[i++].byteLength)
      out.set(chunks[i], offset);
    return out;
  }

  async readFile(
    boxRef: string,
    path: string,
    encoding: "utf8" | "base64" = "utf8",
  ): Promise<string> {
    const bytes = await this.readFileBytes(boxRef, path);
    return encoding === "base64" ? bytesToBase64(bytes) : dec.decode(bytes);
  }
  async writeFile(
    boxRef: string,
    path: string,
    content: string | Uint8Array,
    encoding: "utf8" | "base64" = "utf8",
  ) {
    const bytes =
      typeof content === "string"
        ? encoding === "base64"
          ? base64ToBytes(content)
          : enc.encode(content)
        : content;
    await this.requestRaw("PUT", boxPath(boxRef, `/files?path=${encodeURIComponent(path)}`), {
      body: bytes as unknown as BodyInit,
      contentType: "application/octet-stream",
      timeoutMs: 60_000,
    });
  }
}
