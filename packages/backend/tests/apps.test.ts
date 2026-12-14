import { afterEach, beforeEach, expect, test } from "bun:test";
import { createCipheriv, generateKeyPairSync, randomBytes } from "node:crypto";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const key = randomBytes(32);
const settings = {
  CONVEX_SITE_URL: "https://test.convex.site",
  DISPOSABL_GITHUB_APP_ID: "1",
  DISPOSABL_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }),
  CONNECTIONS_ENCRYPTION_KEY: key.toString("base64"),
};
const previous = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

beforeEach(() => {
  Object.assign(process.env, settings);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function seal(userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${userId}:convex:7`));
  return Buffer.concat([iv, cipher.update("team-token"), cipher.final(), cipher.getAuthTag()]).toString(
    "base64url",
  );
}

async function setup() {
  const t = convexTest(schema, {
    "./_generated/api.js": () => import("../convex/_generated/api"),
    "./apps/index.ts": () => import("../convex/apps/index"),
    "./apps/internal.ts": () => import("../convex/apps/internal"),
    "./apps/actions.ts": () => import("../convex/apps/actions"),
    "./apps/resources.ts": () => import("../convex/apps/resources"),
    "./http.ts": () => import("../convex/http"),
  });
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: (_, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const user = t.withIdentity({ subject: userId });
  const github = { owner: "example", installationId: "9", member: { id: 2, login: "member" } };
  const convex = { teamId: 7, teamName: "My Team", sealedAccessToken: seal(userId) };
  const connection = await t.run(({ db }) => db.insert("connections", { userId, github, convex }));

  const state = {
    teamId: 7,
    memberId: 2,
    repoError: "",
    privateRepo: true,
    projectFailed: false,
    repos: [] as string[],
    projects: [] as string[],
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(String(init.body));
    const auth = new Headers(init.headers).get("Authorization");
    switch (url) {
      case "https://api.github.com/app/installations/9":
        return Response.json({
          id: 9,
          account: { login: "example", type: "Organization" },
          suspended_at: null,
        });
      case "https://api.github.com/app/installations/9/access_tokens":
        return Response.json({ token: body.permissions.members ? "read" : "admin" });
      case "https://api.github.com/orgs/example/memberships/member":
        expect(auth).toBe("Bearer read");
        return Response.json({ role: "admin", state: "active", user: { id: state.memberId } });
      case "https://api.convex.dev/v1/token_details":
        expect(auth).toBe("Bearer team-token");
        return Response.json({ type: "teamToken", teamId: state.teamId });
      case "https://api.github.com/orgs/example/repos":
        expect(auth).toBe("Bearer admin");
        expect(init.method).toBe("POST");
        expect(body.private).toBe(true);
        state.repos.push(body.name);
        if (state.repoError && state.repos.length === 1) {
          return Response.json({ errors: [{ field: "name", code: state.repoError }] }, { status: 422 });
        }
        return Response.json({ ...body, private: state.privateRepo, id: 42, owner: { login: github.owner } });
      case "https://api.convex.dev/v1/teams/7/create_project":
        expect(auth).toBe("Bearer team-token");
        expect(init.method).toBe("POST");
        expect(body.deploymentType).toBe("prod");
        state.projects.push(body.projectName);
        if (state.projectFailed) return new Response("sensitive provider error", { status: 503 });
        return Response.json({ id: 17 });
      default:
        throw new Error(`Unexpected request to ${url}`);
    }
  }) as typeof fetch;
  return { t, user, userId, state, connection, convex };
}

test("the signed-in action saves the verified resources and only the requested features", async () => {
  const { t, user, userId, state } = await setup();
  const platforms = [
    "ios",
    "android",
    "macos",
    "api",
    "mcp",
    "cli",
    "sdk",
    "claude-plugin",
    "codex-plugin",
  ] as const;
  const appId = await user.action(api.apps.index.create, {
    name: "  My App  ",
    platforms: [...platforms, "web", "ios"],
    features: ["authentication", "authentication"],
  });
  expect(state.repos).toEqual(["my-app"]);
  expect(state.projects).toEqual(["my-app"]);
  expect(await t.run(({ db }) => db.get("apps", appId))).toEqual({
    _id: appId,
    _creationTime: expect.any(Number),
    userId,
    name: "My App",
    slug: "my-app",
    platforms: ["web", ...platforms],
    features: ["authentication"],
    githubOwner: "example",
    githubRepoName: "my-app",
    githubRepositoryId: 42,
    convexProjectId: 17,
  });
});

test("authentication, name and connection checks run before resource creation", async () => {
  const { t, user, connection, state } = await setup();
  const args = { name: "Example" };
  await expect(t.action(api.apps.index.create, args)).rejects.toThrow("Sign in required");
  await expect(user.action(api.apps.index.create, { name: "  ! " })).rejects.toThrow("Use a name");
  const other = await t.run(({ db }) => db.insert("users", {}));
  await expect(t.action(internal.apps.actions.create, { userId: other, ...args })).rejects.toThrow(
    "Connect your GitHub",
  );
  await t.run(({ db }) => db.patch("connections", connection, { convex: undefined }));
  await expect(user.action(api.apps.index.create, args)).rejects.toThrow("Connect your Convex");
  expect(state.repos).toEqual([]);
});

test("rejects a revoked owner, a changed team and a token sealed for someone else", async () => {
  const { t, user, state, connection, convex } = await setup();
  const create = () => user.action(api.apps.index.create, { name: "Example" });
  state.memberId = 3;
  await expect(create()).rejects.toThrow("active organization owner");
  state.memberId = 2;
  state.teamId = 11;
  await expect(create()).rejects.toThrow("selected team");
  await t.run(({ db }) =>
    db.patch("connections", connection, { convex: { ...convex, sealedAccessToken: seal("other") } }),
  );
  await expect(create()).rejects.toThrow("Reconnect Convex");
  expect(state.repos).toEqual([]);
  expect(state.projects).toEqual([]);
});

test("only a GitHub name conflict retries, and the final name is used for the project", async () => {
  const { t, userId, state } = await setup();
  state.repoError = "already_exists";
  const id = await t.action(internal.apps.actions.create, { userId, name: "Example" });
  expect(state.repos).toEqual(["example", "example-2"]);
  expect(state.projects).toEqual(["example-2"]);
  const app = await t.run(({ db }) => db.get("apps", id));
  expect(app?.platforms).toEqual(["web"]);
  expect(app?.features).toBeUndefined();
  expect(app?.githubRepoName).toBe("example-2");
});

test("other GitHub errors stop before creating a Convex project", async () => {
  const { user, state } = await setup();
  state.repoError = "invalid";
  await expect(user.action(api.apps.index.create, { name: "Example" })).rejects.toThrow("HTTP 422");
  expect(state.repos).toEqual(["example"]);
  expect(state.projects).toEqual([]);
});

test("a repository that GitHub did not confirm as private cannot be linked", async () => {
  const { t, user, state } = await setup();
  state.privateRepo = false;
  await expect(user.action(api.apps.index.create, { name: "Example" })).rejects.toThrow("private repository");
  expect(state.projects).toEqual([]);
  expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
});

test("project failure reports the created repository without saving an app or leaking provider data", async () => {
  const { t, user, state } = await setup();
  state.projectFailed = true;
  await expect(user.action(api.apps.index.create, { name: "Example" })).rejects.toThrow(
    /^(?!.*sensitive).*github.com\/example\/example/s,
  );
  expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
});

test("HTTP and MCP expose only apps_create and take the user from the credential", async () => {
  const { t, userId, state } = await setup();
  const scopes: string[] = [];
  t.registerComponent("mcp", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./tokens.ts": async () => ({
      verify: queryGeneric({
        args: { hash: v.string(), now: v.number() },
        handler: () => ({ userId, scopes, resource: `${settings.CONVEX_SITE_URL}/mcp` }),
      }),
    }),
  });
  const post = (path: string, body: object) =>
    t.fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const path = "/api/apps/create";
  expect((await post(path, { name: "Example" })).status).toBe(403);
  scopes.push("apps_create");
  expect((await post(path, { name: "Example", userId })).status).toBe(400);
  const list = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const { result } = await list.json();
  expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(["apps_create"]);
  expect(Object.keys(result.tools[0].inputSchema.properties).sort()).toEqual([
    "features",
    "name",
    "platforms",
  ]);
  expect(state.repos).toEqual([]);
  const response = await post(path, { name: "Example" });
  expect(response.status).toBe(200);
  const appId = await response.json();
  expect((await t.run(({ db }) => db.get("apps", appId)))?.userId).toBe(userId);
});

test("identically named repositories in different organizations get distinct app slugs", async () => {
  const { t, user, userId } = await setup();
  await t.run(({ db }) =>
    db.insert("apps", {
      userId,
      name: "Example",
      slug: "example",
      platforms: ["web"],
      githubOwner: "another",
    }),
  );
  const id = await user.action(api.apps.index.create, { name: "Example", features: [] });
  const app = await t.run(({ db }) => db.get("apps", id));
  expect(app).toMatchObject({ slug: "example-2", githubRepoName: "example", features: [] });
});
