import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { getFunctionName } from "convex/server";
import { create } from "../convex/apps/actions";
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
    if (path === "/login/oauth/access_token") return Response.json({ access_token: "token", scope: "" });
    if (path === "/user/installations") {
      const next = url + "&page=2";
      const page = new URL(url).searchParams.has("page") ? 1 : 0;
      const response = Response.json({ installations: [installations[page]], total_count: 2 });
      if (!page) response.headers.set("Link", `<${next}>; rel="next"`);
      return Object.defineProperty(response, "url", { value: url });
    }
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
  let token;
  globalThis.fetch = async (url, { headers }) => {
    token = headers.authorization.split(" ")[1];
    expect(url).toBe("https://api.github.com/app/installations/123");
    return Response.json(installations[1]);
  };
  expect(await checkGithub(connection)).toBeTruthy();
  await jwtVerify(token, publicKey, { issuer: "client", algorithms: ["RS256"] });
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

async function provision(conflict, projectStatus = 200) {
  const calls = [];
  const github = { owner: "org123", installationId: "123", member: { login: "owner", id: 42 } };
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/oauth/token") return Response.json({ access_token: "team:my-team|mock" });
    if (path === "/v1/token_details") return Response.json({ type: "teamToken", teamId: 7 });
    if (path === "/app/installations/123") return Response.json(installations[1]);
    if (path.endsWith("/access_tokens")) return Response.json({ token: "installation" });
    if (path.endsWith("/memberships/owner"))
      return Response.json({ role: "admin", state: "active", user: github.member });
    const body = JSON.parse(init.body);
    if (path === "/orgs/org123/repos") {
      calls.push(["github", body.name]);
      expect(body.private).toBe(true);
      if (conflict && body.name === "demo") return Response.json({ errors: [conflict] }, { status: 422 });
      return Response.json(
        { name: body.name, private: true, id: 10, owner: { login: github.owner } },
        { status: 201 },
      );
    }
    expect(path).toBe("/v1/teams/7/create_project");
    calls.push(["convex", body.projectName]);
    return Response.json({ id: 20 }, { status: projectStatus });
  };
  const convex = await verifyTeam("code", "user");
  const ctx = {
    runQuery: async (fn, { from }) => {
      if (getFunctionName(fn) === "connections/internal:get") return { github, convex };
      expect(getFunctionName(fn)).toBe("apps/internal:nextSlug");
      return { slug: from === 1 ? "demo" : "demo-2", next: from + 1 };
    },
    runMutation: async (fn, data) => {
      expect(getFunctionName(fn)).toBe("apps/internal:create");
      expect(data).toMatchObject({ githubRepositoryId: 10, convexProjectId: 20, githubOwner: "org123" });
      calls.push(["save", data.slug]);
      return "app";
    },
  };
  return { run: () => create._handler(ctx, { userId: "user", name: "Demo" }), calls };
}

test("a GitHub collision advances the slug before provisioning Convex and saving the app", async () => {
  const { run, calls } = await provision({
    field: "name",
    code: "custom",
    message: "name already exists on this account",
  });
  expect(await run()).toBe("app");
  expect(calls).toEqual([
    ["github", "demo"],
    ["github", "demo-2"],
    ["convex", "demo-2"],
    ["save", "demo-2"],
  ]);
});

test("other GitHub validation errors stop before Convex", async () => {
  const { run, calls } = await provision({ field: "name", code: "invalid" });
  await expect(run()).rejects.toThrow("GitHub");
  expect(calls).toEqual([["github", "demo"]]);
});

test("a Convex failure leaves no incomplete app", async () => {
  const { run, calls } = await provision(null, 503);
  await expect(run()).rejects.toThrow("demo");
  expect(calls).toEqual([
    ["github", "demo"],
    ["convex", "demo"],
  ]);
});
