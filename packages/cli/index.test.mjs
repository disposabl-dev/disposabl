import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compareSemver, shouldAutoUpdate } from "./update.mjs";

const execFileAsync = promisify(execFile);
const cliDir = dirname(fileURLToPath(import.meta.url));
const entry = join(cliDir, "index.mjs");
const versionScript = join(cliDir, "version.mjs");

function makeJwt(expSeconds) {
  return `header.${Buffer.from(JSON.stringify({ exp: Math.floor(expSeconds) })).toString("base64url")}.signature`;
}

async function withServer(handler, fn) {
  const server = createServer(async (req, res) => {
    try {
      const rawBody = req.method === "GET" ? "" : await text(req);
      const body = rawBody ? JSON.parse(rawBody) : null;
      const result = await handler({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      const isHttp = typeof result?.status === "number";
      const status = isHttp ? result.status : 200;
      const payload = isHttp ? result.body : result;
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(
        JSON.stringify({ error: error.message }),
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(origin);
  } finally {
    server.close();
  }
}

async function runBin(binPath, args, { env = {}, input = "", cwd } = {}) {
  const childPromise = execFileAsync(process.execPath, [binPath, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DISPOSABL_NO_AUTO_UPDATE: "1",
      ...env,
    },
  });
  childPromise.child.stdin.end(input);
  return childPromise;
}

function createIsolatedCli(manifestOverrides, pkgOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-cli-pkg-"));
  for (const file of ["index.mjs", "auth.mjs", "commands.mjs", "update.mjs"]) {
    copyFileSync(join(cliDir, file), join(dir, file));
  }
  chmodSync(join(dir, "index.mjs"), 0o755);
  const pkg = {
    name: "@disposabl/cli",
    version: "6.0.0",
    type: "module",
    bin: { disposabl: "./index.mjs" },
    ...pkgOverrides,
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
  const manifest = {
    name: "Disposabl",
    bin: "disposabl",
    scheme: "disposabl",
    operations: [
      {
        path: "users/me",
        name: "users_me",
        command: ["users", "me"],
        aliases: ["", ""],
        method: "GET",
        kind: "query",
        destructive: false,
        description: "View your profile.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
      {
        path: "apps/get",
        name: "apps_get",
        command: ["apps", "get"],
        aliases: ["", ""],
        method: "GET",
        kind: "query",
        destructive: false,
        description: "View your app.",
        inputSchema: {
          type: "object",
          properties: { appId: { type: "string" } },
          required: ["appId"],
          additionalProperties: false,
        },
      },
      {
        path: "apps/actions/create",
        name: "apps_actions_create",
        command: ["apps", "actions", "create"],
        aliases: ["", "", ""],
        method: "POST",
        kind: "action",
        destructive: false,
        description: "Create new apps.",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            platforms: { type: "array", items: { enum: ["web", "ios", "android"] } },
            dryRun: { type: "boolean" },
            retries: { type: "integer" },
          },
          required: ["name"],
          additionalProperties: false,
        },
      },
      {
        path: "agent/sendMessage",
        name: "agent_sendMessage",
        command: ["agent", "send-message"],
        aliases: ["", "sendMessage"],
        method: "POST",
        kind: "mutation",
        destructive: false,
        description: "Send a message.",
        inputSchema: {
          type: "object",
          properties: {
            threadId: { type: "string" },
            message: { type: "string" },
          },
          additionalProperties: false,
        },
      },
      {
        path: "apps/delete",
        name: "apps_delete",
        command: ["apps", "delete"],
        aliases: ["", ""],
        method: "DELETE",
        kind: "mutation",
        destructive: true,
        description: "Delete an app.",
        inputSchema: {
          type: "object",
          properties: { appId: { type: "string" } },
          required: ["appId"],
          additionalProperties: false,
        },
      },
    ],
    ...manifestOverrides,
  };
  writeFileSync(join(dir, "commands.generated.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

test("help and version work with the checked-in CLI", async () => {
  const pkg = JSON.parse(readFileSync(join(cliDir, "package.json"), "utf8"));
  const { stdout: versionOut } = await runBin(entry, ["--version"]);
  assert.equal(versionOut.trim(), pkg.version);

  const { stdout: helpOut } = await runBin(entry, ["--help"]);
  assert.match(helpOut, /Built-in commands:/);
  assert.match(helpOut, /login/);
  assert.match(helpOut, /update/);
  assert.match(helpOut, /users/);
});

test("dynamic commands map GET, POST, DELETE, aliases, JSON input and destructive checks", async () => {
  const pkgDir = createIsolatedCli();
  const binPath = join(pkgDir, "index.mjs");
  const calls = [];
  try {
    await withServer(
      ({ method, url, headers, body }) => {
        assert.equal(headers.authorization, "Bearer test-api-key");
        calls.push({ method, url, body });
        return { ok: true, method, url, body };
      },
      async (origin) => {
        const env = { DISPOSABL_API_ORIGIN: origin, DISPOSABL_API_KEY: "test-api-key" };

        const me = JSON.parse((await runBin(binPath, ["users", "me"], { env })).stdout);
        assert.equal(me.method, "GET");
        assert.equal(me.url, "/api/users/me");

        const getApp = JSON.parse(
          (await runBin(binPath, ["apps", "get", "--app-id", "app_1"], { env })).stdout,
        );
        assert.equal(getApp.method, "GET");
        assert.equal(getApp.url, `/api/apps/get?args=${encodeURIComponent('{"appId":"app_1"}')}`);

        const created = JSON.parse(
          (
            await runBin(
              binPath,
              [
                "apps",
                "actions",
                "create",
                "--name",
                "Field Notes",
                "--platforms",
                "web,ios",
                "--dry-run",
                "--retries",
                "2",
              ],
              { env },
            )
          ).stdout,
        );
        assert.equal(created.method, "POST");
        assert.deepEqual(created.body, {
          name: "Field Notes",
          platforms: ["web", "ios"],
          dryRun: true,
          retries: 2,
        });

        // Both kebab-case and camelCase command aliases work
        const sentKebab = JSON.parse(
          (await runBin(binPath, ["agent", "send-message", "--message", "hi"], { env })).stdout,
        );
        assert.deepEqual(sentKebab.body, { message: "hi" });

        const sentCamel = JSON.parse(
          (
            await runBin(binPath, ["agent", "sendMessage", "--input", "-"], {
              env,
              input: JSON.stringify({ threadId: "t1", message: "from stdin" }),
            })
          ).stdout,
        );
        assert.deepEqual(sentCamel.body, { threadId: "t1", message: "from stdin" });

        // Destructive operations require --yes
        await assert.rejects(
          runBin(binPath, ["apps", "delete", "--app-id", "app_1"], { env }),
          /--yes/,
        );
        const deleted = JSON.parse(
          (await runBin(binPath, ["apps", "delete", "--app-id", "app_1", "--yes"], { env })).stdout,
        );
        assert.equal(deleted.method, "DELETE");
        assert.deepEqual(deleted.body, { appId: "app_1" });

        // Missing required flag fails before network call
        await assert.rejects(runBin(binPath, ["apps", "get"], { env }), /--app-id/);
      },
    );
    assert.equal(calls.length, 6);
  } finally {
    rmSync(pkgDir, { recursive: true, force: true });
  }
});

test("password login mints a CLI key, rotates stale scopes, manages keys and revokes on logout", async () => {
  const pkgDir = createIsolatedCli();
  const binPath = join(pkgDir, "index.mjs");
  const configHome = mkdtempSync(join(tmpdir(), "disposabl-cli-cfg-"));
  const freshJwt = makeJwt(Date.now() / 1000 + 300);
  const expiredJwt = makeJwt(10);
  let keyCounter = 0;
  let forceInsufficientScopeOnce = true;
  const rpcCalls = [];

  try {
    await withServer(
      ({ method, url, headers, body }) => {
        if (url === "/api/users/me") {
          assert.equal(method, "GET");
          if (forceInsufficientScopeOnce) {
            forceInsufficientScopeOnce = false;
            assert.equal(headers.authorization, "Bearer cli-key-1");
            return { status: 403, body: { error: "Insufficient scope" } };
          }
          assert.equal(headers.authorization, "Bearer cli-key-2");
          return { userId: "user_1", username: "alice", label: "alice" };
        }
        rpcCalls.push({ url, path: body.path, args: body.args, auth: headers.authorization });
        if (body.path === "auth:signInWithUsernamePassword") {
          return {
            status: "success",
            value: {
              status: "complete",
              tokens: { accessToken: expiredJwt, refreshToken: "refresh-1", userId: "user_1" },
            },
          };
        }
        if (body.path === "auth:refreshSession") {
          return {
            status: "success",
            value: {
              kind: "rotated",
              tokens: { accessToken: freshJwt, refreshToken: "refresh-2" },
            },
          };
        }
        if (body.path === "platformKeys:createApiKey") {
          keyCounter += 1;
          return {
            status: "success",
            value: { id: `key_${keyCounter}`, apiKey: `cli-key-${keyCounter}` },
          };
        }
        if (body.path === "platformKeys:listConnections") {
          return {
            status: "success",
            value: [
              { id: "key_2", kind: "apiKey" },
              { id: "oauth_1", kind: "oauth" },
            ],
          };
        }
        if (body.path === "platformKeys:revokeConnection") {
          return { status: "success", value: true };
        }
        if (body.path === "auth:signOut") {
          return { status: "success", value: null };
        }
        throw new Error(`Unexpected RPC: ${body.path}`);
      },
      async (origin) => {
        const env = { XDG_CONFIG_HOME: configHome, DISPOSABL_API_ORIGIN: origin };

        const loginRes = JSON.parse(
          (await runBin(binPath, ["login", "--username", "alice"], { env, input: "secret-pass\n" }))
            .stdout,
        );
        assert.deepEqual(loginRes, { origin, userId: "user_1" });

        const sessionDir = join(configHome, "disposabl");
        const sessionFiles = readdirSync(sessionDir);
        assert.equal(sessionFiles.length, 1);
        assert.equal(statSync(join(sessionDir, sessionFiles[0])).mode & 0o777, 0o600);

        // whoami hits 403 Insufficient scope with cli-key-1, rotates JWT + mints cli-key-2 + revokes key_1, and succeeds
        const me = JSON.parse((await runBin(binPath, ["whoami"], { env })).stdout);
        assert.deepEqual(me, { userId: "user_1", username: "alice", label: "alice" });

        const keysList = JSON.parse((await runBin(binPath, ["keys", "list"], { env })).stdout);
        assert.deepEqual(keysList, [{ id: "key_2", kind: "apiKey" }]);

        const createdKey = JSON.parse(
          (await runBin(binPath, ["keys", "create", "--name", "ci", "--scopes", "users_me"], { env }))
            .stdout,
        );
        assert.equal(createdKey.id, "key_3");

        const revoked = JSON.parse(
          (await runBin(binPath, ["keys", "revoke", "--id", "key_3"], { env })).stdout,
        );
        assert.equal(revoked, true);

        const out = JSON.parse((await runBin(binPath, ["logout"], { env })).stdout);
        assert.deepEqual(out, { origin, signedOut: true });
        assert.deepEqual(readdirSync(sessionDir), []);
      },
    );
    assert.ok(rpcCalls.some((c) => c.path === "platformKeys:revokeConnection" && c.args[0].id === "key_1"));
    assert.ok(rpcCalls.some((c) => c.path === "platformKeys:revokeConnection" && c.args[0].id === "key_2"));
    assert.ok(rpcCalls.some((c) => c.path === "auth:signOut" && c.args[0].refreshToken === "refresh-2"));
  } finally {
    rmSync(pkgDir, { recursive: true, force: true });
    rmSync(configHome, { recursive: true, force: true });
  }
});

test("browser device login encrypts and decrypts the session using RSA-OAEP", async () => {
  const pkgDir = createIsolatedCli();
  const binPath = join(pkgDir, "index.mjs");
  const configHome = mkdtempSync(join(tmpdir(), "disposabl-cli-browser-"));
  const freshJwt = makeJwt(Date.now() / 1000 + 300);
  let capturedPublicKey;

  try {
    await withServer(
      async ({ body }) => {
        if (body.path === "auth:startDesktop") {
          const spki = Buffer.from(body.args[0].publicKey.$bytes, "base64");
          assert.equal(spki.byteLength, 294);
          capturedPublicKey = spki;
          return {
            status: "success",
            value: {
              id: "req_123",
              proof: "p".repeat(44),
              code: "ABCD1234",
              expiresAt: Date.now() + 60_000,
            },
          };
        }
        if (body.path === "auth:desktopStatus") {
          return {
            status: "success",
            value: { id: "req_123", approved: true },
          };
        }
        if (body.path === "auth:takeDesktop") {
          assert.equal(body.args[0].cancel, false);
          const key = await globalThis.crypto.subtle.importKey(
            "spki",
            capturedPublicKey,
            { name: "RSA-OAEP", hash: "SHA-256" },
            false,
            ["encrypt"],
          );
          const sealed = await globalThis.crypto.subtle.encrypt(
            { name: "RSA-OAEP", hash: "SHA-256" },
            key,
            new TextEncoder().encode("desktop-refresh-token"),
          );
          return {
            status: "success",
            value: {
              userId: "user_desktop",
              sealed: { $bytes: Buffer.from(sealed).toString("base64") },
            },
          };
        }
        if (body.path === "auth:refreshSession") {
          assert.equal(body.args[0].refreshToken, "desktop-refresh-token");
          return {
            status: "success",
            value: {
              kind: "rotated",
              tokens: { accessToken: freshJwt, refreshToken: "rotated-refresh" },
            },
          };
        }
        if (body.path === "platformKeys:createApiKey") {
          return {
            status: "success",
            value: { id: "key_browser", apiKey: "browser-api-key" },
          };
        }
        throw new Error(`Unexpected RPC: ${body.path}`);
      },
      async (origin) => {
        const { stdout, stderr } = await runBin(binPath, ["login", "--no-browser"], {
          env: { XDG_CONFIG_HOME: configHome, DISPOSABL_API_ORIGIN: origin },
        });
        assert.match(stderr, /\/device\?request=req_123/);
        assert.match(stderr, /ABCD-1234/);
        assert.deepEqual(JSON.parse(stdout), { origin, userId: "user_desktop" });
      },
    );
  } finally {
    rmSync(pkgDir, { recursive: true, force: true });
    rmSync(configHome, { recursive: true, force: true });
  }
});

test("semver comparison and self-update guards behave accurately", () => {
  assert.equal(compareSemver("7.0.0", "6.0.0"), 1);
  assert.equal(compareSemver("6.1.0", "6.0.9"), 1);
  assert.equal(compareSemver("6.0.0", "6.0.0"), 0);
  assert.equal(compareSemver("6.0.0-alpha.1", "6.0.0"), -1);
  assert.equal(compareSemver("6.0.0", "6.0.0-alpha.1"), 1);

  assert.equal(shouldAutoUpdate({ pkg: { private: true }, pkgDir: "/tmp/x", env: {} }), false);
  assert.equal(shouldAutoUpdate({ pkg: { private: false }, pkgDir: "/tmp/x", env: { CI: "1" } }), false);
  assert.equal(
    shouldAutoUpdate({ pkg: { private: false }, pkgDir: "/tmp/x", env: { DISPOSABL_UPDATED: "1" } }),
    false,
  );
  assert.equal(
    shouldAutoUpdate({ pkg: { private: false }, pkgDir: "/tmp/x", env: {}, flags: { noUpdate: true } }),
    false,
  );
  assert.equal(shouldAutoUpdate({ pkg: { private: false }, pkgDir: "/tmp/x", env: {} }), true);
});

test("CLI self-updates on run, writes update notice to stderr, and keeps stdout pure JSON", async () => {
  const pkgDir = createIsolatedCli({}, { version: "6.0.0", private: false });
  const binPath = join(pkgDir, "index.mjs");
  const tmpHelperDir = mkdtempSync(join(tmpdir(), "disposabl-cli-upd-"));
  const installMarker = join(tmpHelperDir, "installed.txt");
  const fakeInstaller = join(tmpHelperDir, "install.mjs");
  writeFileSync(
    fakeInstaller,
    `import { readFileSync, writeFileSync } from "node:fs";
const spec = process.argv[2];
writeFileSync(${JSON.stringify(installMarker)}, spec);
const pkgFile = ${JSON.stringify(join(pkgDir, "package.json"))};
const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
pkg.version = spec.split("@").pop();
writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
`,
  );

  try {
    await withServer(
      ({ url }) => {
        if (url === "/%40disposabl%2Fcli/latest") {
          return { name: "@disposabl/cli", version: "7.1.0" };
        }
        if (url === "/api/users/me") {
          return { userId: "user_after_update", label: "updated" };
        }
        return { status: 404, body: { error: "not found" } };
      },
      async (origin) => {
        const { stdout, stderr } = await runBin(binPath, ["users", "me"], {
          env: {
            DISPOSABL_NO_AUTO_UPDATE: "",
            DISPOSABL_UPDATE_REGISTRY: origin,
            DISPOSABL_UPDATE_COMMAND: JSON.stringify([process.execPath, fakeInstaller]),
            DISPOSABL_API_ORIGIN: origin,
            DISPOSABL_API_KEY: "test-key",
          },
        });
        assert.match(stderr, /Updating @disposabl\/cli 6\.0\.0 -> 7\.1\.0/);
        assert.deepEqual(JSON.parse(stdout), { userId: "user_after_update", label: "updated" });
        assert.equal(readFileSync(installMarker, "utf8"), "@disposabl/cli@7.1.0");
        assert.equal(JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version, "7.1.0");

        // Explicit update command reports already up-to-date
        const upToDate = JSON.parse(
          (
            await runBin(binPath, ["update"], {
              env: {
                DISPOSABL_NO_AUTO_UPDATE: "",
                DISPOSABL_UPDATE_REGISTRY: origin,
              },
            })
          ).stdout,
        );
        assert.deepEqual(upToDate, { updated: false, current: "7.1.0", latest: "7.1.0" });
      },
    );
  } finally {
    rmSync(pkgDir, { recursive: true, force: true });
    rmSync(tmpHelperDir, { recursive: true, force: true });
  }
});

test("version.mjs computes semantic versions from conventional commits and legacy history", () => {
  const repo = mkdtempSync(join(tmpdir(), "disposabl-cli-ver-"));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    }).trim();

  const runVersion = (published) =>
    execFileSync(process.execPath, [versionScript], {
      cwd: join(repo, "packages/cli"),
      input: published ? JSON.stringify(published) : "",
      encoding: "utf8",
    }).trim();

  try {
    git("init", "-q", "-b", "main");
    mkdirSync(join(repo, "packages/cli"), { recursive: true });
    writeFileSync(
      join(repo, "packages/cli/package.json"),
      JSON.stringify({ name: "@disposabl/cli", version: "6.0.0" }, null, 2) + "\n",
    );
    git("add", ".");
    git("commit", "-qm", "feat: initial cli");
    const firstHead = git("rev-parse", "HEAD");

    // 1. Legacy non-ancestor gitHead -> major bump 6.0.0 -> v7.0.0
    assert.equal(runVersion({ version: "6.0.0", gitHead: "0".repeat(40) }), "v7.0.0");

    // Reset package.json working tree
    git("checkout", "--", "packages/cli/package.json");

    // 2. Same gitHead -> no release
    assert.equal(runVersion({ version: "7.0.0", gitHead: firstHead }), "");

    // 3. Unrelated file outside CLI paths -> no release
    writeFileSync(join(repo, "README.md"), "docs\n");
    git("add", "README.md");
    git("commit", "-qm", "feat: unrelated docs");
    assert.equal(runVersion({ version: "7.0.0", gitHead: firstHead }), "");

    // 4. Patch commit in packages/cli -> 7.0.1
    writeFileSync(join(repo, "packages/cli/note.txt"), "fix\n");
    git("add", "packages/cli/note.txt");
    git("commit", "-qm", "fix: handle edge case");
    assert.equal(runVersion({ version: "7.0.0", gitHead: firstHead }), "v7.0.1");
    git("checkout", "--", "packages/cli/package.json");

    // 5. Minor commit in packages/cli -> 7.1.0
    writeFileSync(join(repo, "packages/cli/note.txt"), "feat\n");
    git("add", "packages/cli/note.txt");
    git("commit", "-qm", "feat(cli): add new command");
    assert.equal(runVersion({ version: "7.0.0", gitHead: firstHead }), "v7.1.0");
    git("checkout", "--", "packages/cli/package.json");

    // 6. Breaking commit in packages/cli -> 8.0.0
    writeFileSync(join(repo, "packages/cli/note.txt"), "breaking\n");
    git("add", "packages/cli/note.txt");
    git("commit", "-qm", "feat!: change output format");
    assert.equal(runVersion({ version: "7.0.0", gitHead: firstHead }), "v8.0.0");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
