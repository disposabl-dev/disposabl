import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { jwtVerify } from "jose";
import { callback } from "../convex/connections/callback";
import { checkConvex, verifyTeam } from "../convex/lib/convex";
import { checkGithub } from "../convex/lib/github";

const site = "https://disposabl.test";
const state = crypto.randomUUID();
const save = mock(async () => null);
const ctx = {
  runMutation: (fn, args) => (args.stateHash ? { flowId: "flow", userId: "user" } : save(fn, args)),
};
const installations = [111, 123].map((id) => ({
  id,
  app_slug: "disposabl-dev",
  suspended_at: null,
  account: { type: "Organization", login: "org" + id },
}));
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const config = {
  CONVEX_SITE_URL: site,
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "secret",
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  CONVEX_OAUTH_CLIENT_ID: "client",
  CONVEX_OAUTH_CLIENT_SECRET: "secret",
  CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 254).toString("base64"),
};
const original = { ...process.env };
const originalFetch = globalThis.fetch;

beforeEach(() => Object.assign(process.env, config));

afterEach(() => {
  save.mockClear();
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(config)) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function github(params) {
  const url = `${site}/webhooks/connections/github?${params}`;
  return callback("github")._handler(ctx, new Request(url));
}

test("malformed callbacks cannot exchange a code", async () => {
  const request = mock(() => {
    throw new Error("Unexpected exchange");
  });
  globalThis.fetch = request;
  const query = `code=abc&state=${state}&installation_id=123`;
  expect((await github(query + "&state=other")).status).toBe(400);
  expect((await github(query + "x")).status).toBe(400);
  expect((await github(query + "&error=access_denied")).status).toBe(403);
  expect(request).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test("GitHub update resumes authorization and preserves the selected organization", async () => {
  const redirect = await github(`setup_action=update&installation_id=123&state=${state}`);
  const location = new URL(redirect.headers.get("Location"));
  expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(location.searchParams.has("client_secret")).toBe(false);
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === "/login/oauth/access_token") return Response.json({ access_token: "token" });
    if (path === "/user/installations") return Response.json({ installations, total_count: 2 });
    expect(path).toBe("/user/memberships/orgs/org123");
    return Response.json({ state: "active", role: "admin", user: { id: 12, login: "owner" } });
  };
  expect((await github(`code=abc&state=${state}`)).status).toBe(403);
  const result = await github(`code=abc&state=${location.searchParams.get("state")}`);
  expect(result.status).toBe(200);
  expect(save).toHaveBeenCalledTimes(1);
});

test("GitHub signs an installation read and distinguishes removal from downtime", async () => {
  const connection = { installationId: "123", owner: "org123" };
  globalThis.fetch = async (url) => {
    expect(url).toBe("https://api.github.com/app/installations/123");
    return Response.json(installations[1]);
  };
  const jwt = await checkGithub(connection);
  await jwtVerify(jwt, publicKey, { issuer: "client", algorithms: ["RS256"] });
  expect(await checkGithub({ ...connection, owner: "other" })).toBeNull();
  globalThis.fetch = async () => new Response(null, { status: 404 });
  expect(await checkGithub(connection)).toBeNull();
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await expect(checkGithub(connection)).rejects.toThrow("Retry");
});

test("Convex credentials are bound to the user and team and checked for revocation", async () => {
  const token = "team:my-team|mock";
  globalThis.fetch = async (url, { headers }) => {
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: token });
    expect(headers.Authorization).toBe("Bearer " + token);
    return Response.json({ type: "teamToken", teamId: 12 });
  };
  const connection = await verifyTeam("code", "user");
  expect(await checkConvex("user", connection)).toBe(token);
  globalThis.fetch = async () => Response.json({ type: "teamToken", teamId: 99 });
  expect(await checkConvex("user", connection)).toBeNull();
  await expect(checkConvex("other", connection)).rejects.toThrow();
  globalThis.fetch = async () => new Response(null, { status: 401 });
  expect(await checkConvex("user", connection)).toBeNull();
});
