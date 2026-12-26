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

export type CubicleBoxForkSource = {
  boxId: string;
  boxName: string;
  memorySaved?: boolean;
};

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

export type CubicleCreatedPreview = CubiclePreview & {
  token: string;
  browserUrl: string;
};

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

export function cubicleError(e: unknown): CubicleError | null {
  return e instanceof CubicleError ? e : null;
}

export const CUBICLE_DEFAULT_API_URL = "https://api.cubicle.sh";
const COMMAND_TERMINAL_STATES = new Set<CubicleCommandResult["state"]>([
  "complete",
  "timeout",
  "cancelled",
  "failed",
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rand}`.slice(0, 200);
}

/**
 * Valid Cubicle Box names match `^[a-z0-9][a-z0-9-]{0,62}$`.
 * Deterministic so retries map back to the same persistent Box per `(ownerId, key)`.
 */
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

/**
 * Deterministic Cubicle template Box name derived from the shared Disposabl environment name.
 * Matches `^[a-z0-9][a-z0-9-]{0,62}$` so new user Boxes can fork directly by name without snapshot UUIDs.
 */
export function cubicleTemplateBoxName(environmentName = "disposabl-environment"): string {
  const slug = environmentName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `disposabl-template-${slug || "default"}`.slice(0, 63).replace(/-+$/g, "");
}

/**
 * Formats a Cubicle Box reference (`ORG/NAME` when `org` is configured, else bare `NAME`).
 */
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
  return /saved.?memory|incompatible.*memory|memory.*consum|memory.*corrupt|resume.*memory/i.test(c.message);
}

export type CubicleClientOptions = {
  apiKey: string;
  apiUrl?: string;
  org?: string;
  fetchImpl?: typeof fetch;
  maxRateLimitRetries?: number;
  maxTransientRetries?: number;
  retryBaseDelayMs?: number;
};

/**
 * Minimal zero-dependency REST client for Cubicle API v1 (matches https://cubicle.sh/docs/openapi.json).
 * Works cleanly in Bun, Node 20+, Node 22+, and Convex `"use node"` actions.
 */
export class CubicleClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly org?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRateLimitRetries: number;
  private readonly maxTransientRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(opts: CubicleClientOptions) {
    if (!opts.apiKey.trim()) {
      throw new CubicleError(401, "missing_api_key", "CUBICLE_API_KEY (or CB_SDK_API_KEY) is not configured.");
    }
    this.apiKey = opts.apiKey.trim();
    this.baseUrl = (opts.apiUrl?.trim() || CUBICLE_DEFAULT_API_URL).replace(/\/+$/, "");
    this.org = opts.org?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? 2;
    this.maxTransientRetries = opts.maxTransientRetries ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
  }

  private async requestRaw(
    method: string,
    path: string,
    opts?: {
      json?: unknown;
      body?: BodyInit;
      contentType?: string;
      headers?: Record<string, string>;
      idempotencyKey?: string;
      timeoutMs?: number;
      allow404?: boolean;
      retryable?: boolean;
    },
  ): Promise<Response | null> {
    const url = `${this.baseUrl}${path}`;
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
      } else if (opts?.contentType) {
        headers["Content-Type"] = opts.contentType;
      }

      const res = await this.fetchImpl(url, {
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

      if (res.status === 429 && attempt < this.maxRateLimitRetries) {
        const waitMs = Math.min(15_000, Math.max(500, (retryAfterSeconds ?? 1) * 1000));
        await sleep(waitMs);
        continue;
      }

      const isTransientStatus =
        res.status === 500 ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504 ||
        (res.status === 409 && errObj?.reason === "retry");
      if (isRetrySafe && isTransientStatus && attempt < this.maxTransientRetries) {
        const waitMs = Math.min(8_000, this.retryBaseDelayMs * 2 ** attempt);
        await sleep(waitMs);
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

  async createBox(params: {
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
    const { idempotencyKey, ...rest } = params;
    const payload: Record<string, unknown> = {
      ...(rest.org ?? this.org ? { org: rest.org ?? this.org } : {}),
      ...(rest.name ? { name: rest.name } : {}),
      ...(rest.labels ? { labels: rest.labels } : {}),
      ...(rest.size ? { size: rest.size } : {}),
      ...(rest.snapshotId ? { snapshotId: rest.snapshotId } : {}),
      ...(!rest.snapshotId && rest.baseImage ? { baseImage: rest.baseImage } : {}),
      ...(rest.environment ? { environment: rest.environment } : {}),
      ...(rest.pauseOnIdleSeconds !== undefined ? { pauseOnIdleSeconds: rest.pauseOnIdleSeconds } : {}),
      ...(rest.includeMemory !== undefined ? { includeMemory: rest.includeMemory } : {}),
      ...(rest.wait !== undefined ? { wait: rest.wait } : {}),
    };
    return this.requestJson<CubicleBox>("POST", "/v1/boxes", {
      json: payload,
      idempotencyKey: idempotencyKey ?? makeIdempotencyKey("create"),
      timeoutMs: rest.wait ? 90_000 : 30_000,
    });
  }

  async forkBox(
    boxRef: string,
    params: {
      name?: string;
      labels?: Record<string, string | null>;
      pauseOnIdleSeconds?: number | null;
      environment?: string | null;
      includeMemory?: boolean;
      wait?: boolean;
      idempotencyKey?: string;
    } = {},
  ): Promise<CubicleBox> {
    const { idempotencyKey, ...rest } = params;
    const payload: Record<string, unknown> = {
      ...(rest.name ? { name: rest.name } : {}),
      ...(rest.labels ? { labels: rest.labels } : {}),
      ...(rest.pauseOnIdleSeconds !== undefined ? { pauseOnIdleSeconds: rest.pauseOnIdleSeconds } : {}),
      ...(rest.environment !== undefined ? { environment: rest.environment } : {}),
      ...(rest.includeMemory !== undefined ? { includeMemory: rest.includeMemory } : {}),
      ...(rest.wait !== undefined ? { wait: rest.wait } : {}),
    };
    return this.requestJson<CubicleBox>("POST", `/v1/boxes/${encodeURIComponent(boxRef)}/fork`, {
      json: payload,
      idempotencyKey: idempotencyKey ?? makeIdempotencyKey("fork"),
      timeoutMs: rest.wait ? 90_000 : 30_000,
    });
  }

  async getBox(boxRef: string): Promise<CubicleBox | null> {
    const res = await this.requestRaw("GET", `/v1/boxes/${encodeURIComponent(boxRef)}`, {
      allow404: true,
      timeoutMs: 30_000,
    });
    return res ? ((await res.json()) as CubicleBox) : null;
  }

  async updateBox(
    boxRef: string,
    patch: {
      name?: string;
      labels?: Record<string, string | null>;
      pauseOnIdleSeconds?: number | null;
      environment?: string | null;
    },
  ): Promise<CubicleBox> {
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

  async startBox(boxRef: string, opts?: { wait?: boolean }): Promise<CubicleBox> {
    return this.requestJson<CubicleBox>("POST", `/v1/boxes/${encodeURIComponent(boxRef)}/start`, {
      json: opts?.wait !== undefined ? { wait: opts.wait } : {},
      timeoutMs: opts?.wait ? 90_000 : 30_000,
      retryable: true,
    });
  }

  async pauseBox(
    boxRef: string,
    opts?: { includeMemory?: boolean; wait?: boolean },
  ): Promise<CubicleBox> {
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
        throw new CubicleError(504, "wait_timeout", `Cubicle Box ${boxRef} timed out in state ${box.state}`);
      }
      await sleep(delayMs);
      delayMs = Math.min(2_000, Math.round(delayMs * 1.5));
    }
  }

  private async readStreamText(boxRef: string, commandId: string, stream: "stdout" | "stderr"): Promise<string> {
    const res = await this.requestRaw(
      "GET",
      `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(commandId)}/${stream}`,
      { timeoutMs: 60_000 },
    );
    return res ? await res.text() : "";
  }

  async cancelCommand(boxRef: string, commandId: string): Promise<void> {
    await this.requestRaw(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(commandId)}/cancel`,
      { timeoutMs: 10_000 },
    ).catch(() => {});
  }

  async execCommand(
    boxRef: string,
    params: {
      argv: string[];
      cwd?: string;
      env?: Record<string, string>;
      stdin?: string;
      timeoutSeconds?: number;
      idempotencyKey?: string;
      signal?: AbortSignal;
    },
  ): Promise<CubicleExecResult> {
    params.signal?.throwIfAborted();
    const timeoutSeconds = Math.max(1, Math.min(604_800, Math.floor(params.timeoutSeconds ?? 60)));
    const inlineWait = timeoutSeconds <= 60 && !params.signal;
    const payload: Record<string, unknown> = {
      argv: params.argv,
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.env ? { env: params.env } : {}),
      ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
      timeoutSeconds,
      wait: inlineWait,
    };

    let cmd = await this.requestJson<CubicleCommandResult>(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/commands`,
      {
        json: payload,
        idempotencyKey: params.idempotencyKey ?? makeIdempotencyKey("cmd"),
        timeoutMs: inlineWait ? Math.min(95_000, (timeoutSeconds + 35) * 1000) : 30_000,
      },
    );

    const cancelAndThrow = async (): Promise<never> => {
      if (!COMMAND_TERMINAL_STATES.has(cmd.state)) await this.cancelCommand(boxRef, cmd.id);
      params.signal?.throwIfAborted();
      throw new Error("Command cancelled");
    };

    if (params.signal?.aborted) await cancelAndThrow();

    if (!COMMAND_TERMINAL_STATES.has(cmd.state)) {
      const deadline = Date.now() + (timeoutSeconds + 30) * 1000;
      let delayMs = 300;
      while (!COMMAND_TERMINAL_STATES.has(cmd.state)) {
        if (params.signal?.aborted) await cancelAndThrow();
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
        await sleepAbortable(delayMs, params.signal);
        if (params.signal?.aborted) await cancelAndThrow();
        delayMs = Math.min(1_500, Math.round(delayMs * 1.4));
        cmd = await this.requestJson<CubicleCommandResult>(
          "GET",
          `/v1/boxes/${encodeURIComponent(boxRef)}/commands/${encodeURIComponent(cmd.id)}`,
          { timeoutMs: 30_000 },
        );
      }
    }

    const [stdout, stderr] = await Promise.all([
      typeof cmd.stdout === "string" ? Promise.resolve(cmd.stdout) : this.readStreamText(boxRef, cmd.id, "stdout"),
      typeof cmd.stderr === "string" ? Promise.resolve(cmd.stderr) : this.readStreamText(boxRef, cmd.id, "stderr"),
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
      `/v1/boxes/${encodeURIComponent(boxRef)}/files?path=${encodeURIComponent(path)}`,
      { timeoutMs: 60_000 },
    );
    if (!res) throw new CubicleError(404, "not_found", `File not found: ${path}`);
    const contentLength = Number(res.headers.get("content-length") ?? "");
    if (maxBytes !== undefined && Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`File ${path} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
    }
    if (maxBytes === undefined || !res.body) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
        throw new Error(`File ${path} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      }
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`File ${path} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  async readFile(boxRef: string, path: string, encoding: "utf8" | "base64" = "utf8"): Promise<string> {
    const bytes = await this.readFileBytes(boxRef, path);
    return Buffer.from(bytes).toString(encoding);
  }

  async writeFile(
    boxRef: string,
    path: string,
    content: string | Uint8Array,
    encoding: "utf8" | "base64" = "utf8",
  ): Promise<void> {
    const bytes =
      typeof content === "string"
        ? Buffer.from(content, encoding)
        : content;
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

  async createPreview(
    boxRef: string,
    params: { port: number; expiresAt?: string },
  ): Promise<CubicleCreatedPreview> {
    return this.requestJson<CubicleCreatedPreview>(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/previews`,
      {
        json: {
          port: params.port,
          ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
        },
        timeoutMs: 30_000,
      },
    );
  }

  async listPreviews(boxRef: string): Promise<CubiclePreview[]> {
    const page = await this.requestJson<{ items: CubiclePreview[] }>(
      "GET",
      `/v1/boxes/${encodeURIComponent(boxRef)}/previews`,
      { timeoutMs: 30_000 },
    );
    return page.items ?? [];
  }

  async deletePreview(boxRef: string, port: number): Promise<void> {
    await this.requestRaw(
      "DELETE",
      `/v1/boxes/${encodeURIComponent(boxRef)}/previews/${port}`,
      { allow404: true, timeoutMs: 30_000 },
    );
  }

  async createSnapshot(
    boxRef: string,
    params: { name: string; includeMemory?: boolean; wait?: boolean; idempotencyKey?: string },
  ): Promise<CubicleSnapshot> {
    return this.requestJson<CubicleSnapshot>(
      "POST",
      `/v1/boxes/${encodeURIComponent(boxRef)}/snapshots`,
      {
        json: {
          name: params.name,
          ...(params.includeMemory !== undefined ? { includeMemory: params.includeMemory } : {}),
          ...(params.wait !== undefined ? { wait: params.wait } : {}),
        },
        idempotencyKey: params.idempotencyKey ?? makeIdempotencyKey("snap"),
        timeoutMs: params.wait ? 90_000 : 30_000,
      },
    );
  }

  async getSnapshot(snapshotId: string): Promise<CubicleSnapshot | null> {
    const res = await this.requestRaw("GET", `/v1/snapshots/${encodeURIComponent(snapshotId)}`, {
      allow404: true,
      timeoutMs: 30_000,
    });
    return res ? ((await res.json()) as CubicleSnapshot) : null;
  }

  async listSnapshots(params?: { box?: string; limit?: number }): Promise<CubicleSnapshot[]> {
    const qs = new URLSearchParams();
    if (params?.box) qs.set("box", params.box);
    qs.set("limit", String(params?.limit ?? 100));
    const page = await this.requestJson<{ items: CubicleSnapshot[] }>(
      "GET",
      `/v1/snapshots?${qs.toString()}`,
      { timeoutMs: 30_000 },
    );
    return page.items ?? [];
  }

  async deleteSnapshot(snapshotId: string): Promise<void> {
    await this.requestRaw("DELETE", `/v1/snapshots/${encodeURIComponent(snapshotId)}`, {
      allow404: true,
      timeoutMs: 30_000,
    });
  }
}
