export type Page<T> = { page: T[]; isDone: boolean; continueCursor: string };
export type PageOptions = { cursor?: string | null; limit?: number };
type Document = { _id: string; _creationTime: number };
type AppId = { appId: string };
type AgentId = { agentId: string };

export type AppOptions = { name: string; platforms?: string[]; features?: string[] };
export type App = Document & AppOptions & {
  userId: string;
  slug: string;
  githubOwner?: string;
  githubRepoName?: string;
  githubRepositoryId?: number;
  convexProjectId?: number;
  provisioning?: {
    status: "pending" | "running" | "ready" | "failed" | "deleting" | "deleteFailed";
    updatedAt: number;
    error?: string;
    convexTeamId?: number;
    githubInstallationId?: string;
    providersStarted?: boolean;
  };
};

export type Connections = { githubOwner?: string; convexTeamId?: number };
export type Preview = Document & AppId & {
  previewSlug: string;
  prNumber?: number;
  status: "pending" | "published" | "archived";
};
export type Deployment = Document & AppId & {
  environment: "preview" | "production";
  previewId?: string;
  platform: "web" | "ios" | "android" | "macos" | "api" | "mcp" | "cli" | "sdk" | "claude-plugin" | "codex-plugin";
  status: "building" | "success" | "error" | "failed";
  commitSha: string;
  type?: "ota" | "native";
  url?: string;
  updatedAt: number;
  reportOrder?: { workflow: string; run: number; attempt: number; issuedAt: number };
};

export type Agent = Document & {
  title?: string;
  summary?: string;
  status: "active" | "archived";
  userId?: string;
};
export type Message = {
  id: string;
  key: string;
  _creationTime: number;
  role: "user" | "assistant" | "system";
  text: string;
  parts: unknown[];
  metadata?: unknown;
  agentName?: string;
  userId?: string;
  order: number;
  stepOrder: number;
  status: "pending" | "success" | "failed" | "streaming";
};

export class DisposablError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "DisposablError";
  }
}

export function apiOrigin(baseUrl = "https://patient-giraffe-483.convex.site") {
  const url = new URL(baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || !/^\/(api\/?)?$/.test(url.pathname)) {
    throw new Error("Expected an HTTPS origin or loopback HTTP URL, optionally ending in /api.");
  }
  return url.origin;
}

function pagination({ limit = 25, cursor = null }: PageOptions) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("Use a limit of 1–100.");
  return { numItems: limit, cursor };
}

export function createClient({ baseUrl, auth }: { baseUrl?: string; auth: string }) {
  const origin = apiOrigin(baseUrl);
  if (!auth?.trim()) throw new Error("A Disposabl API key or access token is required.");

  async function post<T>(path: string, input: object): Promise<T> {
    const response = await fetch(`${origin}/api/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    const result = await response.json().catch(() => undefined);
    if (!response.ok || result === undefined) {
      const message = typeof result?.error === "string" ? result.error : `Invalid ${path} response (HTTP ${response.status}).`;
      throw new DisposablError(message, response.status);
    }
    return result;
  }

  return {
    connections: {
      get: () => post<Connections | null>("connections/get", {}),
      save: (input: Required<Connections> & { githubToken: string; convexToken: string }) =>
        post<null>("connections/save", input),
    },
    apps: {
      create: (input: AppOptions) => post<string>("apps/create", input),
      get: (input: AppId) => post<App | null>("apps/get", input),
      list: (options: PageOptions = {}) => post<Page<App>>("apps/list", { paginationOpts: pagination(options) }),
      retryProvisioning: (input: AppId) => post<null>("apps/retryProvisioning", input),
      delete: (input: AppId) => post<null>("apps/delete", input),
    },
    previews: {
      get: (input: { previewId: string }) => post<Preview | null>("previews/get", input),
      list: ({ appId, ...options }: AppId & PageOptions) =>
        post<Page<Preview>>("previews/list", { appId, paginationOpts: pagination(options) }),
    },
    deployments: {
      get: (input: { deploymentId: string }) => post<Deployment | null>("deployments/get", input),
      list: ({ appId, ...options }: AppId & PageOptions) =>
        post<Page<Deployment>>("deployments/list", { appId, paginationOpts: pagination(options) }),
    },
    agents: {
      send: (input: { prompt: string; agentId?: string }) =>
        post<AgentId & { messageId: string; order: number }>("agents/send", input),
      get: (input: AgentId) => post<Agent | null>("agents/get", input),
      list: (options: PageOptions = {}) => post<Page<Agent>>("agents/list", { paginationOpts: pagination(options) }),
      messages: ({ agentId, ...options }: AgentId & PageOptions) =>
        post<Page<Message>>("agents/messages", { agentId, paginationOpts: pagination(options) }),
      stop: (input: AgentId & { order: number }) => post<boolean>("agents/stop", input),
    },
  };
}
