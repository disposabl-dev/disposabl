import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { getFunctionName } from "convex/server";
import { jwtVerify } from "jose";
import { create } from "../convex/apps/actions";
import { create as saveApp, nextSlug } from "../convex/apps/internal";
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
const personal = { ...installations[1], account: { type: "User", login: "alice", id: 42 } };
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
  const exchanges = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/login/oauth/access_token") {
      exchanges.push(JSON.parse(init.body).code);
      return Response.json({ access_token: "token", scope: "" });
    }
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
  const result = await github(`code=def&state=${location.searchParams.get("state")}`);
  expect(result.status).toBe(200);
  expect(save).toHaveBeenCalledTimes(1);
  expect(exchanges).toEqual(["abc", "def"]);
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
  globalThis.fetch = async () => new Response(null, { status: 403, headers: { "Retry-After": "60" } });
  await expect(checkGithub(connection)).rejects.toThrow("rate limit");
  globalThis.fetch = async () =>
    Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403 });
  await expect(checkGithub(connection)).rejects.toThrow("rate limit");
  globalThis.fetch = async () =>
    new Response(null, { status: 401, headers: { "X-RateLimit-Remaining": "0" } });
  await expect(checkGithub(connection)).rejects.toThrow("denied");
  globalThis.fetch = async () => new Response(null, { status: 404 });
  expect(await checkGithub(connection)).toBeNull();
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await expect(checkGithub(connection)).rejects.toThrow("Retry");
  process.env.GITHUB_APP_PRIVATE_KEY = "invalid";
  await expect(checkGithub(connection)).rejects.toThrow("private key");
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
  const offline = mock(async () => {
    throw new Error("Unexpected API request");
  });
  globalThis.fetch = offline;
  expect(await checkConvex("other", connection)).toBeNull();
  expect(await checkConvex("user", { ...connection, sealedAccessToken: "invalid!" })).toBeNull();
  process.env.CONNECTIONS_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
  expect(await checkConvex("user", connection)).toBeNull();
  expect(offline).not.toHaveBeenCalled();
  process.env.CONNECTIONS_ENCRYPTION_KEY = config.CONNECTIONS_ENCRYPTION_KEY;
  await expect(checkConvex("user", connection)).rejects.toThrow("Retry");
  globalThis.fetch = async () => new Response(null, { status: 401 });
  expect(await checkConvex("user", connection)).toBeNull();
});

async function provision({
  connection,
  conflict,
  projectStatus = 200,
  tokenStatus = 201,
  beforeSave = () => {},
} = {}) {
  const calls = [];
  const github = connection ?? { owner: "org123", installationId: "123", member: { login: "owner", id: 42 } };
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/oauth/token") return Response.json({ access_token: "team:my-team|mock" });
    if (path === "/v1/token_details") return Response.json({ type: "teamToken", teamId: 7 });
    if (path === "/app/installations/123") return Response.json(connection ? personal : installations[1]);
    if (path.endsWith("/access_tokens")) {
      expect(JSON.parse(init.body).permissions).toEqual(
        connection ? { administration: "write" } : { administration: "write", members: "read" },
      );
      return Response.json({ token: "installation" }, { status: tokenStatus });
    }
    if (!connection && path.endsWith("/memberships/owner"))
      return Response.json({ role: "admin", state: "active", user: github.member });
    const body = JSON.parse(init.body);
    if (path === (connection ? "/user/repos" : "/orgs/org123/repos")) {
      expect(init.headers.authorization).toBe("token installation");
      calls.push(["github", body.name]);
      expect(body.private).toBe(true);
      if (conflict instanceof Error) throw conflict;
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
  const stored = [];
  const db = {
    get: async () => ({ _id: "user" }),
    query: () => ({
      withIndex: (_, match) => {
        const slug = match({ eq: (_, value) => value });
        return {
          unique: () => ({ github, convex }),
          first: () => stored.find((app) => app.slug === slug),
        };
      },
    }),
    insert: async (table, data) => {
      expect(table).toBe("apps");
      expect(data).toMatchObject({ githubRepositoryId: 10, convexProjectId: 20, githubOwner: github.owner });
      stored.push(data);
      calls.push(["save", data.slug]);
      return "app";
    },
  };
  const ctx = {
    runQuery: async (fn, args) => {
      if (getFunctionName(fn) === "connections/internal:get") return structuredClone({ github, convex });
      expect(getFunctionName(fn)).toBe("apps/internal:nextSlug");
      return nextSlug._handler({ db }, args);
    },
    runMutation: async (fn, data) => {
      if (getFunctionName(fn) === "connections/flows:start") {
        expect(data.provider).toBe("github");
        return null;
      }
      expect(getFunctionName(fn)).toBe("apps/internal:create");
      beforeSave(stored, convex, github);
      return saveApp._handler({ db }, data);
    },
  };
  return { run: () => create._handler(ctx, { userId: "user", name: "Demo" }), calls, stored };
}

test("a GitHub collision advances the slug before provisioning Convex and saving the app", async () => {
  const conflict = { field: "name", code: "custom", message: "name already exists on this account" };
  const { run, calls } = await provision({ conflict });
  expect(await run()).toBe("app");
  expect(calls).toEqual([
    ["github", "demo"],
    ["github", "demo-2"],
    ["convex", "demo-2"],
    ["save", "demo-2"],
  ]);
});

test("other GitHub validation errors stop before Convex", async () => {
  const { run, calls } = await provision({ conflict: { field: "name", code: "invalid" } });
  await expect(run()).rejects.toThrow("GitHub");
  expect(calls).toEqual([["github", "demo"]]);
});

test("an ambiguous GitHub write is never retried automatically", async () => {
  const { run, calls } = await provision({ conflict: new Error("Timeout") });
  await expect(run()).rejects.toThrow("org123/demo");
  expect(calls).toEqual([["github", "demo"]]);
});

test("a Convex failure leaves no incomplete app", async () => {
  const { run, calls } = await provision({ projectStatus: 503 });
  await expect(run()).rejects.toThrow("org123/demo");
  expect(calls).toEqual([
    ["github", "demo"],
    ["convex", "demo"],
  ]);
});

test("a racing app gets a new local slug without renaming the repository", async () => {
  const { run, stored } = await provision({ beforeSave: (apps) => apps.push({ slug: "demo" }) });
  await run();
  expect(stored[1]).toMatchObject({ slug: "demo-2", githubRepoName: "demo" });
});

test("a changed team blocks the final insert", async () => {
  const { run, stored } = await provision({
    beforeSave: (_, convex) => {
      convex.teamId = 8;
    },
  });
  await expect(run()).rejects.toThrow(/Connections changed.*org123\/demo.*Convex project demo .*ID 20/);
  expect(stored).toHaveLength(0);
});

test("a different owner on the same installation blocks the final insert", async () => {
  const { run, stored } = await provision({
    beforeSave: (_, __, github) => {
      github.member.id++;
    },
  });
  await expect(run()).rejects.toThrow(/Connections changed.*org123\/demo.*Convex project demo .*ID 20/);
  expect(stored).toHaveLength(0);
});

test("an unapproved GitHub App permission stops provisioning and names the required access", async () => {
  const { run, calls } = await provision({ tokenStatus: 422 });
  await expect(run()).rejects.toThrow(/owner of org123.*repository administration.*write.*members.*read/);
  expect(calls).toHaveLength(0);
});

test("personal installations use the signed-in user and create a private repo without organization access", async () => {
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/login/oauth/access_token") return Response.json({ access_token: "user", scope: "" });
    if (path === "/user/installations") {
      const response = Response.json({ installations: [installations[0], personal], total_count: 2 });
      return Object.defineProperty(response, "url", { value: url });
    }
    expect(path).toBe("/user");
    return Response.json({ login: "alice", id: 42 });
  };
  expect((await github(`code=personal&state=${state}`)).status).toBe(200);
  const connection = save.mock.calls[0][1].connection.github;
  expect(connection).toEqual({ owner: "alice", installationId: "123", member: { login: "alice", id: 42 } });
  const { run, stored } = await provision({ connection });
  expect(await run()).toBe("app");
  expect(stored[0]).toMatchObject({ githubOwner: "alice", githubRepoName: "demo", convexProjectId: 20 });
});

test("a personal installation must belong to the authorizing user", async () => {
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/login/oauth/access_token") return Response.json({ access_token: "user", scope: "" });
    if (path === "/user/installations") {
      const response = Response.json({ installations: [personal], total_count: 1 });
      return Object.defineProperty(response, "url", { value: url });
    }
    return Response.json({ login: "alice", id: 99 });
  };
  expect((await github(`code=mismatch&state=${state}&installation_id=123`)).status).toBe(403);
  expect(save).not.toHaveBeenCalled();
  globalThis.fetch = async () => Response.json(personal);
  expect(
    await checkGithub({ owner: "alice", installationId: "123", member: { login: "alice", id: 99 } }),
  ).toBeNull();
});

test("an installation removed before token issuance returns a new connection link", async () => {
  const { run, calls } = await provision({ tokenStatus: 404 });
  await expect(run()).rejects.toThrow("github.com/apps");
  expect(calls).toHaveLength(0);
});

test("an aborted repository request names the resource to check before a retry", async () => {
  const { run, calls } = await provision({ conflict: new DOMException("Aborted", "AbortError") });
  await expect(run()).rejects.toThrow("org123/demo");
  expect(calls).toHaveLength(1);
});
