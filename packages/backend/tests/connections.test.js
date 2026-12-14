import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { defineTestApp } from "convex-test";
import { httpRouter } from "convex/server";
import * as actions from "../convex/apps/actions";
import * as apps from "../convex/apps/internal";
import { callback } from "../convex/connections/callback";
import * as flows from "../convex/connections/flows";
import * as connections from "../convex/connections/internal";
import { checkConvex } from "../convex/lib/convex";
import { callbackPath } from "../convex/lib/oauth";
import schema from "../convex/schema";

const router = httpRouter();
for (const provider of ["github", "convex"]) {
  router.route({ path: callbackPath(provider), method: "GET", handler: callback(provider) });
}
const { internal, createTest } = defineTestApp({ schema }).defineModules({
  "apps/actions": actions,
  "apps/internal": apps,
  "connections/flows": flows,
  "connections/internal": connections,
  http: { default: router },
});

const env = {
  CONVEX_SITE_URL: "https://some.convex.site", // Origin used by convex-test.
  GITHUB_CLIENT_ID: "Iv1.test",
  GITHUB_CLIENT_SECRET: "test",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
  CONVEX_OAUTH_CLIENT_ID: "test",
  CONVEX_OAUTH_CLIENT_SECRET: "test",
  CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
const replies = new Map();
const calls = [];
beforeEach(() => {
  Object.assign(process.env, env);
  replies.clear();
  calls.length = 0;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    const key = `${request.method} ${host}${pathname}`;
    calls.push(key);
    if (!replies.has(key)) throw new Error(`Unexpected provider call: ${key}`);
    const [status, body = {}] = replies.get(key);
    // Octokit's pagination uses the final URL even for a single page.
    return Object.defineProperty(Response.json(body, { status }), "url", { value: request.url });
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(env)) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  expect(calls.filter((key) => !replies.has(key))).toEqual([]);
});

const member = { login: "owner", id: 22 };
const github = { owner: "org", installationId: "42", member };
const installation = {
  id: 42,
  app_slug: "disposabl-dev",
  account: { type: "Organization", login: "org" },
};
const teamDetails = "GET api.convex.dev/v1/token_details";
const getInstallation = "GET api.github.com/app/installations/42";
const issueToken = "POST api.github.com/app/installations/42/access_tokens";

async function setup() {
  const t = createTest({ transactionLimits: true });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const saved = () => t.query(internal.connections.internal.get, { userId });
  const pending = () => t.run(({ db }) => db.query("connectionFlows").unique());
  async function start(provider = "github") {
    const state = crypto.randomUUID();
    await t.mutation(internal.connections.flows.start, {
      userId,
      provider,
      stateHash: await flows.hashState(state),
      expected: connections.connectionKey((await saved())?.[provider]),
    });
    return state;
  }
  const finish = (state, params = "", provider = "github") =>
    t.fetch(`${callbackPath(provider)}?code=test&state=${state}${params}`);
  return { t, userId, start, finish, saved, pending };
}

test("cancelled, malformed, forged and cross-provider callbacks cannot claim a link", async () => {
  const { start, finish, pending, saved } = await setup();
  const state = await start();
  const flow = await pending();
  expect(flow.stateHash).toBe(await flows.hashState(state));
  expect((await finish(state, "&error=access_denied")).status).toBe(403);
  expect((await finish(state, "&setup_action=request")).status).toBe(403);
  for (const params of [
    "&code=duplicate",
    "&state=duplicate",
    ".42&installation_id=43",
    "&installation_id=-1",
  ]) {
    expect((await finish(state, params)).status).toBe(400);
  }
  expect((await finish(crypto.randomUUID())).status).toBe(403);
  expect((await finish(state, "", "convex")).status).toBe(403);
  expect(await pending()).toEqual(flow);
  expect(await saved()).toBeNull();
  expect(calls).toEqual([]);
});

test("expired and superseded links cannot save, even if OAuth was already in progress", async () => {
  const { t, start, finish, pending, saved } = await setup();
  const first = await start();
  const { flowId } = await t.mutation(internal.connections.flows.claim, {
    provider: "github",
    stateHash: await flows.hashState(first),
  });
  const second = await start();
  await expect(
    t.mutation(internal.connections.flows.save, { flowId, connection: { github } }),
  ).rejects.toThrow(/Invalid or expired/);
  expect((await finish(first)).status).toBe(403);
  const current = await pending();
  await t.run(({ db }) => db.patch("connectionFlows", current._id, { expiresAt: 0 }));
  expect((await finish(second)).status).toBe(403);
  expect(await saved()).toBeNull();
  expect(calls).toEqual([]);
});

test("GitHub verifies installation access, owner roles and personal account IDs before saving", async () => {
  const { start, finish, saved } = await setup();
  replies.set("POST github.com/login/oauth/access_token", [
    200,
    { access_token: "ghu_test", token_type: "bearer", scope: "" },
  ]);
  const personal = { ...installation, id: 43, account: { ...member, type: "User" } };
  replies.set("GET api.github.com/user/installations", [
    200,
    { total_count: 2, installations: [installation, personal] },
  ]);
  replies.set("GET api.github.com/user", [200, { ...member, id: 99 }]);
  replies.set("GET api.github.com/user/memberships/orgs/org", [
    200,
    { state: "active", role: "member", user: member },
  ]);
  const forged = await finish(await start(), "&installation_id=77");
  expect(forged.status).toBe(403);
  expect(await forged.text()).toContain("Install the GitHub App");
  const mismatch = await finish(await start(), "&installation_id=43");
  expect(mismatch.status).toBe(403);
  expect(await mismatch.text()).toContain("owns this installation");
  const state = await start();
  const denied = await finish(state, "&installation_id=42");
  expect(denied.status).toBe(403);
  expect(await denied.text()).toContain("organization owner");
  const count = calls.length;
  const replay = await finish(state, "&installation_id=42");
  expect(replay.status).toBe(403);
  expect(await replay.text()).toContain("Invalid or expired");
  expect(calls).toHaveLength(count);
  expect(await saved()).toBeNull();
});

async function connected() {
  const { t, userId, start, finish, saved, pending } = await setup();
  await t.run(({ db }) => db.insert("connections", { userId, github }));
  replies.set("POST api.convex.dev/oauth/token", [200, { access_token: "team:test|private-token" }]);
  replies.set(teamDetails, [200, { teamId: 123, type: "teamToken" }]);
  const state = await start("convex");
  expect((await finish(state, "", "convex")).status).toBe(200);
  const initial = await saved();
  expect(initial.github).toEqual(github);
  expect(JSON.stringify(initial)).not.toContain("private-token");
  const create = () => t.action(internal.apps.actions.create, { userId, name: "Test app" });
  return { t, userId, start, finish, saved, pending, initial, create };
}

test("a rejected Convex team renewal cannot overwrite the saved team or reuse the link", async () => {
  const { start, finish, initial, saved } = await connected();
  const state = await start("convex");
  replies.set(teamDetails, [503]);
  const rejected = await finish(state, "", "convex");
  expect(rejected.status).toBe(502);
  expect(await rejected.text()).toContain("Convex unavailable");
  const count = calls.length;
  expect((await finish(state, "", "convex")).status).toBe(403);
  expect(calls).toHaveLength(count);
  expect(await saved()).toEqual(initial);
});

test("team credentials are bound to user and team, and stale connection requests cannot replace them", async () => {
  const { t, userId, saved, pending, initial } = await connected();
  const other = await t.run(({ db }) => db.insert("users", {}));
  const count = calls.length;
  expect(await checkConvex(other, initial.convex)).toBeNull();
  expect(await checkConvex(userId, { ...initial.convex, teamId: 456 })).toBeNull();
  expect(calls).toHaveLength(count);
  await expect(
    t.mutation(internal.connections.flows.start, { userId, provider: "convex", stateHash: "stale" }),
  ).rejects.toThrow(/Connections changed/);
  expect(await pending()).toBeNull();
  expect(await saved()).toEqual(initial);
});

for (const [reason, endpoint, status, message, reconnect] of [
  ["revoked installation", getInstallation, 404, /Connect your GitHub/, "github"],
  ["permission approval required", issueToken, 422, /approve repository administration/, null],
  ["temporary GitHub outage", getInstallation, 503, /GitHub unavailable/, null],
  ["revoked team token", teamDetails, 401, /Connect your personal or shared Convex team/, "convex"],
]) {
  test(`${reason} preserves saved connections and blocks provisioning`, async () => {
    const { t, saved, pending, initial, create } = await connected();
    replies.set(getInstallation, [200, installation]);
    replies.set(issueToken, [201, { token: "ghs_test" }]);
    replies.set("GET api.github.com/orgs/org/memberships/owner", [
      200,
      { state: "active", role: "admin", user: member },
    ]);
    replies.set(endpoint, [status]);
    await expect(create()).rejects.toThrow(message);
    expect((await pending())?.provider ?? null).toBe(reconnect);
    expect(await saved()).toEqual(initial);
    expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
  });
}
