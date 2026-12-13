import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { convexTest } from "convex-test";
import { zipSync } from "fflate";
import forge from "node-forge";
import sodium from "libsodium-wrappers";
import { api, internal } from "../convex/_generated/api";
import { convexToken } from "../convex/connections";
import schema from "../convex/schema";

const settings = {
  CONVEX_SITE_URL: "https://test.convex.site",
  DISPOSABL_GITHUB_APP_ID: "1",
  DISPOSABL_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }),
  CONNECTIONS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};
const previous = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
beforeEach(() => {
  Object.assign(process.env, settings);
});
afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = originalFetch;
});

const github = { provider: "github", owner: "example", token: "user-token" } as const;
const convex = { provider: "convex", teamId: 7, token: "team-token" } as const;

async function setup() {
  const t = convexTest(schema, {
    "./_generated/api.js": () => import("../convex/_generated/api"),
    "./apps/index.ts": () => import("../convex/apps/index"),
    "./apps/internal.ts": () => import("../convex/apps/internal"),
    "./apps/actions.ts": () => import("../convex/apps/actions"),
    "./connections/internal.ts": () => import("../convex/connections/internal"),
    "./apps/provision.ts": () => import("../convex/apps/provision"),
    "./connections.ts": () => import("../convex/connections"),
    "./connections/flows.ts": () => import("../convex/connections/flows"),
  });
  // Only the Auth component is stubbed. Test session subjects map to user ids.
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        returns: v.object({ userId: v.string() }),
        handler: (_, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const otherId = await t.run(({ db }) => db.insert("users", {}));
  const user = t.withIdentity({ subject: userId });
  const other = t.withIdentity({ subject: otherId });
  const connect = async (account: typeof github | typeof convex) => {
    const state = await user.action(api.connections.start, { provider: account.provider });
    await user.action(api.connections.complete, { state, account });
  };
  return { t, user, userId, other, otherId, connect };
}

const originalFetch = globalThis.fetch;
async function providers() {
  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  const owner = { role: "admin", state: "active", user: { id: 2, login: "member" } };
  const installation = { id: 9, account: { login: "example", type: "Organization" }, suspended_at: null };
  const prod = "prod:happy-otter-123|production-secret";
  const preview = "preview:team:project|preview-secret";
  const secrets = new Map<string, string>();
  const writes: string[] = [];
  const requests: string[] = [];
  const data = {
    member: owner,
    failPreview: false,
    seeded: false,
    losePublishResponse: false,
    failPublish: false,
    repoCollision: false,
    invalidRepo: false,
    failProject: false,
    failKeystore: false,
    repoNames: [] as string[],
    files: [] as { path: string; content?: string; sha?: string }[],
    repo: null as null | { id: number; name: string; private: boolean },
    project: null as null | {
      id: number;
      name: string;
      teamId: number;
      slug: string;
      teamSlug: string;
    },
    secrets,
    writes,
    requests,
    prod,
    preview,
  };
  const missing = () => new Response(null, { status: 404 });
  const mockFetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    const { hostname, pathname: path } = new URL(String(url));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const method = init?.method ?? "GET";
    requests.push(`${method} ${path}`);
    if (hostname === "codeload.github.com") {
      const root = "create-disposabl-app-" + path.split("/").at(-1);
      return new Response(
        Buffer.from(
          zipSync({
            [root]: {
              "disposabl.json": Buffer.from("{}"),
              ".github/workflows/pipeline.yml": Buffer.from("name: Pipeline"),
              ".github/workflows/create-disposabl-app.yml": Buffer.from("omit"),
              "packages/create-disposabl-app/index.mjs": Buffer.from("omit"),
              "app-icon.png": new Uint8Array([137, 80, 78, 71]),
            },
          }),
        ),
      );
    }
    switch (path) {
      case "/app":
        return Response.json({ slug: "test-app" });
      case "/user/memberships/orgs/example":
        return Response.json(owner);
      case "/orgs/example/installation":
      case "/app/installations/9":
        return Response.json(installation);
      case "/orgs/example/memberships/member":
        return Response.json(data.member);
      case "/app/installations/9/access_tokens":
        if ((body.permissions.secrets || body.permissions.contents) && body.repository_ids?.[0] !== 42)
          throw new Error("Expected a repository-scoped token");
        return Response.json({ token: "installation-token" });
      case "/orgs/example/repos":
        data.repoNames.push(body.name);
        if (data.repoCollision && data.repoNames.length === 1) {
          return Response.json(
            { errors: [{ field: "name", code: "custom", message: "name already exists on this account" }] },
            { status: 422 },
          );
        }
        if (data.invalidRepo)
          return Response.json({ errors: [{ field: "name", code: "invalid" }] }, { status: 422 });
        data.repo = { ...body, id: 42, owner: { login: "example" }, default_branch: "main" };
        return Response.json(data.repo);
      case "/v1/token_details":
        return Response.json({ type: "teamToken", teamId: 7 });
      case "/v1/teams/7/create_project":
        if (!data.repo || body.projectName !== data.repo.name || body.deploymentType !== "prod")
          throw new Error("Project name must match the created repository");
        if (data.failProject) return new Response("sensitive provider body", { status: 503 });
        data.project = {
          id: 17,
          name: body.projectName,
          teamId: 7,
          slug: "project",
          teamSlug: "team",
        };
        return Response.json({ id: 17 });
      case "/v1/projects/17":
        return Response.json(data.project);
      case "/v1/projects/17/deployment":
        return Response.json({
          projectId: 17,
          deploymentType: "prod",
          kind: "cloud",
          name: "happy-otter-123",
        });
      case "/v1/deployments/happy-otter-123/create_deploy_key":
        return Response.json({ deployKey: prod });
      case "/v1/projects/17/create_preview_deploy_key":
        if (data.failPreview) return new Response("sensitive provider body", { status: 503 });
        return Response.json({ previewDeployKey: preview });
    }
    if (path.startsWith("/repos/example/")) {
      if (!data.repo) return missing();
      const subpath = path.slice(`/repos/example/${data.repo.name}`.length);
      switch (subpath) {
        case "":
          return Response.json(data.repo);
        case "/git/ref/heads/main":
          return Response.json({ object: { sha: "first" } });
        case "/git/commits/first":
          return Response.json({ tree: { sha: "original" } });
        case "/git/trees/original": {
          if (!data.seeded) return Response.json({ tree: [{ path: "README.md" }] });
          const marker = data.files.find((f) => f.path === ".disposabl-app")!.content!;
          const sha = createHash("sha1").update(`blob ${marker.length}\0${marker}`).digest("hex");
          return Response.json({ tree: [{ path: ".disposabl-app", sha }] });
        }
        case "/git/blobs":
          return Response.json({ sha: body.content });
        case "/git/trees":
          data.files = body.tree;
          return Response.json({ sha: "tree" });
        case "/git/commits":
          return Response.json({ sha: "seed" });
        case "/git/refs/heads/main":
          if (body.force !== false) throw new Error("Refusing force push");
          if (data.failPublish) return new Response(null, { status: 503 });
          writes.push("main");
          data.seeded = true;
          if (data.losePublishResponse) throw new Error("Connection closed after push");
          return Response.json({});
        case "/actions/secrets/public-key":
          return Response.json({ key_id: "key", key: Buffer.from(keys.publicKey).toString("base64") });
      }
      if (subpath.startsWith("/actions/secrets/")) {
        const name = subpath.split("/").at(-1)!;
        if (method === "GET") return secrets.has(name) ? Response.json({ name }) : missing();
        if (method === "PUT" && body.key_id === "key") {
          if (name === "ANDROID_KEYSTORE_BASE64" && data.failKeystore)
            return new Response(null, { status: 503 });
          const plaintext = sodium.crypto_box_seal_open(
            Buffer.from(body.encrypted_value, "base64"),
            keys.publicKey,
            keys.privateKey,
          );
          secrets.set(name, Buffer.from(plaintext).toString());
          writes.push(name);
          return new Response(null, { status: 201 });
        }
      }
    }
    throw new Error("Unexpected request " + path);
  };
  globalThis.fetch = Object.assign(mockFetch, { preconnect: originalFetch.preconnect });
  return data;
}

test("requires authentication, a valid name and both connected providers before reserving an app", async () => {
  const { t, user, connect } = await setup();
  const provider = await providers();
  await expect(t.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow("Sign in");
  await expect(t.action(api.connections.start, { provider: "github" })).rejects.toThrow("Sign in");
  await expect(user.action(api.apps.index.create, { name: " !!! " })).rejects.toThrow("name");
  await expect(user.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow(
    "https://test.convex.site/connections?provider=github",
  );
  expect(await user.action(api.connections.installationUrl, {})).toBe(
    "https://github.com/apps/test-app/installations/new",
  );
  await connect(github);
  await expect(user.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow(
    "https://test.convex.site/connections?provider=convex",
  );
  expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
  expect(provider.repo).toBeNull();
});

test("flows are single-use, owner-bound, provider-bound, superseded and expiring", async () => {
  const { t, user, other } = await setup();
  const { requests } = await providers();
  const start = () => user.action(api.connections.start, { provider: "convex" });
  const first = await start();
  const state = await start();
  const pending = await t.run(({ db }) => db.query("connectionFlows").unique());
  expect(JSON.stringify(pending)).not.toContain(state);
  await expect(user.action(api.connections.complete, { state: first, account: convex })).rejects.toThrow(
    "expired",
  );
  await expect(other.action(api.connections.complete, { state, account: convex })).rejects.toThrow("expired");
  await expect(user.action(api.connections.complete, { state, account: github })).rejects.toThrow("expired");
  expect(requests).toHaveLength(0);
  await expect(
    user.action(api.connections.complete, { state, account: { ...convex, teamId: 8 } }),
  ).rejects.toThrow("team");
  await user.action(api.connections.complete, {
    state,
    account: { provider: "convex", token: convex.token },
  });
  expect((await t.run(({ db }) => db.query("connections").unique()))?.convex?.teamId).toBe(7);
  await expect(user.action(api.connections.complete, { state, account: convex })).rejects.toThrow("expired");
  const expired = await start();
  const id = await t.run(async ({ db }) => {
    const row = await db.query("connectionFlows").unique();
    await db.patch("connectionFlows", row!._id, { expiresAt: 0 });
    return row!._id;
  });
  await expect(user.action(api.connections.complete, { state: expired, account: convex })).rejects.toThrow(
    "expired",
  );
  await t.mutation(internal.connections.flows.expire, { id });
  expect(await t.run(({ db }) => db.query("connectionFlows").first())).toBeNull();
});

test("create returns both IDs before scheduling all five encrypted secrets and publishing main", async () => {
  const { t, user, userId, other, otherId, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  const row = await t.run(({ db }) => db.query("connections").unique());
  expect(JSON.stringify(row)).not.toContain("-token");
  expect(convexToken(userId, row!.convex!)).toBe(convex.token);
  expect(() => convexToken(otherId, row!.convex!)).toThrow("Reconnect");
  expect(() => convexToken(userId, { ...row!.convex!, teamId: 8 })).toThrow("Reconnect");
  const appId = await user.action(api.apps.index.create, {
    name: "  My Notes  ",
    platforms: ["ios", "ios"],
  });
  expect(p.repo?.name).toBe("my-notes");
  expect(p.project?.name).toBe("my-notes");
  expect(p.writes).toHaveLength(0);
  expect(await user.query(api.apps.index.get, { appId })).toMatchObject({
    githubRepositoryId: 42,
    convexProjectId: 17,
  });
  await t.finishAllScheduledFunctions(() => {});
  const app = await user.query(api.apps.index.get, { appId });
  expect(app).toMatchObject({
    name: "My Notes",
    slug: "my-notes",
    platforms: ["web", "ios"],
    githubOwner: "example",
    githubRepositoryId: 42,
    convexProjectId: 17,
    provisioning: { status: "ready" },
  });
  expect(app!.slug).toBe(p.project!.name);
  expect(p.repo!.private).toBe(true);
  expect(p.secrets.get("CONVEX_DEPLOY_KEY")).toBe(p.prod);
  expect(p.secrets.get("CONVEX_DEPLOY_KEY_PREVIEW")).toBe(p.preview);
  const key = createPrivateKey(p.secrets.get("OTA_SIGNING_KEY_PEM")!);
  expect(key.asymmetricKeyType).toBe("ed25519");
  const manifest = Buffer.from("OTA manifest");
  expect(verify(null, manifest, key, sign(null, manifest, key))).toBe(true);
  checkKeystore(p.secrets);
  expect(p.secrets.size).toBe(5);
  expect(p.writes.at(-1)).toBe("main");
  expect(JSON.stringify(app)).not.toMatch(/token|secret/i);
  expect(p.files.find((f) => f.path === "app-icon.png")?.sha).toBe("iVBORw==");
  expect(p.files.some((f) => f.path.includes("create-disposabl-app"))).toBe(false);
  expect(JSON.parse(p.files.find((f) => f.path === "disposabl.json")!.content!)).toMatchObject({
    name: "My Notes",
    platforms: ["web", "ios"],
  });
  expect(await other.query(api.apps.index.get, { appId })).toBeNull();
  expect(await t.query(api.apps.index.get, { appId })).toBeNull();
  await expect(t.query(internal.apps.internal.get, { userId, appId: otherId })).rejects.toThrow(
    "Invalid app ID",
  );
  expect(await t.query(internal.apps.internal.get, { userId: otherId, appId })).toBeNull();
  await expect(other.mutation(api.apps.index.retryProvisioning, { appId })).rejects.toThrow("not found");
  const before = p.requests.length;
  await t.action(internal.apps.provision.setup, { appId });
  expect(p.requests).toHaveLength(before);
});

test("a failed preview key leaves main untouched and retries only missing setup", async () => {
  const { t, user, userId, connect } = await setup();
  const p = await providers();
  await connect(convex);
  await connect(github);
  p.failPreview = true;
  const appId = await t.action(internal.apps.actions.create, { userId, name: "Notes" });
  await t.finishAllScheduledFunctions(() => {});
  const failed = await user.query(api.apps.index.get, { appId });
  expect(failed?.provisioning.status).toBe("failed");
  expect(failed?.provisioning.error).toContain("503");
  expect(failed?.provisioning.error).not.toContain("sensitive");
  expect(p.writes).toEqual(["CONVEX_DEPLOY_KEY"]);
  p.failPreview = false;
  await user.mutation(api.apps.index.retryProvisioning, { appId });
  await t.finishAllScheduledFunctions(() => {});
  expect((await user.query(api.apps.index.get, { appId }))?.provisioning.status).toBe("ready");
  expect(p.writes).toEqual([
    "CONVEX_DEPLOY_KEY",
    "CONVEX_DEPLOY_KEY_PREVIEW",
    "OTA_SIGNING_KEY_PEM",
    "ONE_ANDROID_KEYSTORE_PASSWORD",
    "ANDROID_KEYSTORE_BASE64",
    "main",
  ]);
  expect(p.requests.filter((r) => r === "POST /orgs/example/repos")).toHaveLength(1);
  expect(p.requests.filter((r) => r.endsWith("/create_project"))).toHaveLength(1);
  expect(p.requests.filter((r) => r.endsWith("/create_deploy_key"))).toHaveLength(1);
});

test("rechecks GitHub membership and will not silently retry against another team", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.member = { ...p.member, role: "member" };
  await expect(user.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow("owner");
  expect(p.repo).toBeNull();
  expect(p.project).toBeNull();
  p.member = { ...p.member, role: "admin" };
  p.failPreview = true;
  const appId = await user.action(api.apps.index.create, { name: "Notes" });
  await t.finishAllScheduledFunctions(() => {});
  await t.run(async ({ db }) => {
    const row = await db.query("connections").unique();
    await db.patch("connections", row!._id, { convex: { ...row!.convex!, teamId: 8 } });
  });
  await expect(user.mutation(api.apps.index.retryProvisioning, { appId })).rejects.toThrow("original");
  expect(p.writes).toEqual(["CONVEX_DEPLOY_KEY"]);
});

test("only a GitHub name collision retries and the winning slug is shared by both providers", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.repoCollision = true;
  const appId = await user.action(api.apps.index.create, { name: "My Notes", platforms: ["web"] });
  expect(p.repoNames).toEqual(["my-notes", "my-notes-2"]);
  expect(p.project!.name).toBe("my-notes-2");
  await t.finishAllScheduledFunctions(() => {});
  expect(await user.query(api.apps.index.get, { appId })).toMatchObject({
    slug: "my-notes-2",
    platforms: ["web"],
    provisioning: { status: "ready" },
  });
  expect(p.secrets.size).toBe(5);
});

test("other GitHub errors and failed Convex creation leave no app or scheduled secret writes", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.invalidRepo = true;
  await expect(user.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow("422");
  expect(p.repoNames).toEqual(["notes"]);
  expect(p.project).toBeNull();
  p.invalidRepo = false;
  p.failProject = true;
  await expect(user.action(api.apps.index.create, { name: "Notes" })).rejects.toThrow(
    "https://github.com/example/notes",
  );
  expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
  await t.finishAllScheduledFunctions(() => {});
  expect(p.writes).toHaveLength(0);
});

function checkKeystore(secrets: Map<string, string>) {
  const der = forge.util.decode64(secrets.get("ANDROID_KEYSTORE_BASE64")!);
  const store = forge.pkcs12.pkcs12FromAsn1(
    forge.asn1.fromDer(der),
    secrets.get("ONE_ANDROID_KEYSTORE_PASSWORD")!,
  );
  const bags = store.safeContents.flatMap((contents) => contents.safeBags);
  expect(bags.filter((bag) => bag.key)).toHaveLength(1);
  expect(bags.filter((bag) => bag.cert)).toHaveLength(1);
}

test("a failed Android write retries the pair without rotating OTA or deploy keys", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.failKeystore = true;
  const appId = await user.action(api.apps.index.create, { name: "Notes", platforms: ["web"] });
  await t.finishAllScheduledFunctions(() => {});
  expect(p.seeded).toBe(false);
  expect(p.secrets.has("ONE_ANDROID_KEYSTORE_PASSWORD")).toBe(true);
  const ota = p.secrets.get("OTA_SIGNING_KEY_PEM");
  p.failKeystore = false;
  await user.mutation(api.apps.index.retryProvisioning, { appId });
  await t.finishAllScheduledFunctions(() => {});
  expect(p.secrets.get("OTA_SIGNING_KEY_PEM")).toBe(ota);
  expect(p.seeded).toBe(true);
  checkKeystore(p.secrets);
});

test("a failed push preserves all five secrets and refuses to seed a replacement repository", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.failPublish = true;
  const appId = await user.action(api.apps.index.create, { name: "Notes" });
  await t.finishAllScheduledFunctions(() => {});
  const saved = new Map(p.secrets);
  expect(saved.size).toBe(5);
  expect(p.seeded).toBe(false);
  p.failPublish = false;
  p.repo!.id = 99;
  await user.mutation(api.apps.index.retryProvisioning, { appId });
  await t.finishAllScheduledFunctions(() => {});
  expect((await user.query(api.apps.index.get, { appId }))?.provisioning.error).toContain("repository");
  expect(p.seeded).toBe(false);
  p.repo!.id = 42;
  await user.mutation(api.apps.index.retryProvisioning, { appId });
  await t.finishAllScheduledFunctions(() => {});
  expect(p.seeded).toBe(true);
  expect(p.secrets).toEqual(saved);
  expect(p.writes).toHaveLength(6);
});

test("a lost response after publishing main recovers without another push or secret write", async () => {
  const { t, user, connect } = await setup();
  const p = await providers();
  await connect(github);
  await connect(convex);
  p.losePublishResponse = true;
  const appId = await user.action(api.apps.index.create, { name: "Notes" });
  await t.finishAllScheduledFunctions(() => {});
  expect((await user.query(api.apps.index.get, { appId }))?.provisioning.status).toBe("failed");
  expect(p.writes).toHaveLength(6);
  await user.mutation(api.apps.index.retryProvisioning, { appId });
  await t.finishAllScheduledFunctions(() => {});
  expect((await user.query(api.apps.index.get, { appId }))?.provisioning.status).toBe("ready");
  expect(p.writes).toHaveLength(6);
});
