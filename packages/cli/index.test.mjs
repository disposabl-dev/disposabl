import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const entry = fileURLToPath(new URL("./index.mjs", import.meta.url));

async function fixture(t, handler, env = {}) {
  const config = mkdtempSync(join(tmpdir(), "disposabl-test-"));
  const server = createServer(async (req, res) => {
    const result = handler(req.url, JSON.parse(await text(req)), req.headers.authorization);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  });
  t.after(() => {
    server.close();
    rmSync(config, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function run(args, input = "") {
    const command = promisify(execFile)(process.execPath, [entry, ...args], {
      env: { XDG_CONFIG_HOME: config, DISPOSABL_API_ORIGIN: origin, ...env },
    });
    command.child.stdin.end(input);
    const { stdout, stderr } = await command;
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  }
  return { run, origin, dir: join(config, "disposabl") };
}

test("CLI maps app, agent and read-only deployment commands to SDK operations", async t => {
  const calls = [];
  const { run } = await fixture(t, (path, args, auth) => {
    assert.equal(auth, "Bearer key");
    calls.push([path, args]);
    return path === "/api/apps/create" ? "app" : null;
  }, { DISPOSABL_API_KEY: "key", GITHUB_TOKEN: "github", CONVEX_ACCESS_TOKEN: "convex" });

  await run(["connections", "save", "--github-owner", "org", "--convex-team-id", "12"]);
  assert.equal(await run(["apps", "create", "--name", "Test app", "--platforms", "web,ios", "--features", "payments"]), "app");
  await run(["agent", "send", "--prompt", "hello"]);
  await run(["agent", "send", "--agent-id", "a", "--prompt", "continue"]);
  await run(["agent", "stop", "--agent-id", "a", "--order", "0"]);
  await run(["previews", "list", "--app-id", "app", "--limit", "2", "--cursor", "next"]);
  await run(["deployments", "list", "--app-id", "app"]);
  await assert.rejects(run(["apps", "delete", "--app-id", "app"]), /--yes/);
  await assert.rejects(run(["previews", "create"]), /unknown command/);
  assert.deepEqual(calls, [
    ["/api/connections/save", { githubOwner: "org", githubToken: "github", convexTeamId: 12, convexToken: "convex" }],
    ["/api/apps/create", { name: "Test app", platforms: ["web", "ios"], features: ["payments"] }],
    ["/api/agents/send", { prompt: "hello" }],
    ["/api/agents/send", { agentId: "a", prompt: "continue" }],
    ["/api/agents/stop", { agentId: "a", order: 0 }],
    ["/api/previews/list", { appId: "app", paginationOpts: { numItems: 2, cursor: "next" } }],
    ["/api/deployments/list", { appId: "app", paginationOpts: { numItems: 25, cursor: null } }],
  ]);
});

test("password login persists a private per-origin session, rotates and signs out", async t => {
  const jwt = exp => `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;
  const fresh = jwt(Date.now() / 1000 + 60);
  const mutations = [];
  const { run, origin, dir } = await fixture(t, (path, body, auth) => {
    if (path === "/api/connections/get") {
      assert.equal(auth, `Bearer ${fresh}`);
      return null;
    }
    if (body.path.startsWith("platformKeys:")) {
      assert.equal(auth, `Bearer ${fresh}`);
      const operations = {
        "/api/action": ["platformKeys:createApiKey", { name: "ci" }, { id: "1", apiKey: "private" }],
        "/api/query": ["platformKeys:listConnections", {}, [{ id: "1", kind: "apiKey" }, { id: "2", kind: "oauth" }]],
        "/api/mutation": ["platformKeys:revokeConnection", { id: "1" }, true],
      };
      const [method, args, value] = operations[path];
      assert.equal(body.path, method);
      assert.deepEqual(body.args, [args]);
      return { status: "success", value };
    }
    assert.equal(path, "/api/mutation");
    mutations.push([body.path, body.args]);
    const values = {
      "auth:signInWithUsernamePassword": { status: "complete", tokens: { accessToken: jwt(0), refreshToken: "first", userId: "user" } },
      "auth:refreshSession": { kind: "rotated", tokens: { accessToken: fresh, refreshToken: "second" } },
      "auth:signOut": null,
    };
    return { status: "success", value: values[body.path] };
  });
  assert.deepEqual(await run(["login", "--username", "name"], "password\n"), { origin, userId: "user" });
  assert.equal(statSync(join(dir, readdirSync(dir)[0])).mode & 0o777, 0o600);
  await assert.rejects(run(["--origin", "https://example.org", "connections", "get"]), /Run disposabl login/);
  await run(["connections", "get"]);
  assert.deepEqual(await run(["keys", "create", "--name", "ci"]), { id: "1", apiKey: "private" });
  assert.deepEqual(await run(["keys", "list"]), [{ id: "1", kind: "apiKey" }]);
  assert.equal(await run(["keys", "revoke", "--id", "1"]), true);
  await run(["logout"]);
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(mutations, [
    ["auth:signInWithUsernamePassword", [{ username: "name", password: "password" }]],
    ["auth:refreshSession", [{ refreshToken: "first" }]],
    ["auth:signOut", [{ refreshToken: "second" }]],
  ]);
});
