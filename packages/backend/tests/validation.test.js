import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { checkConvex, verifyTeam } from "../convex/lib/convex";
import { checkGithub } from "../convex/lib/github";

const original = { ...process.env };
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of [
    "GITHUB_CLIENT_ID",
    "GITHUB_APP_PRIVATE_KEY",
    "CONVEX_SITE_URL",
    "CONVEX_OAUTH_CLIENT_ID",
    "CONVEX_OAUTH_CLIENT_SECRET",
    "CONNECTIONS_ENCRYPTION_KEY",
  ]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

test("GitHub signs an installation read and distinguishes removal from downtime", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.GITHUB_CLIENT_ID = "client";
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const connection = { installationId: "123", owner: "org" };
  globalThis.fetch = async (url) => {
    expect(url).toBe("https://api.github.com/app/installations/123");
    return Response.json({
      id: 123,
      app_slug: "disposabl-dev",
      account: { type: "Organization", login: "org" },
      suspended_at: null,
    });
  };
  const jwt = await checkGithub(connection);
  const [header, body, signature] = jwt.split(".");
  expect(
    verify("RSA-SHA256", Buffer.from(header + "." + body), publicKey, Buffer.from(signature, "base64url")),
  ).toBe(true);
  expect(await checkGithub({ ...connection, owner: "other" })).toBeNull();
  globalThis.fetch = async () => new Response(null, { status: 404 });
  expect(await checkGithub(connection)).toBeNull();
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await expect(checkGithub(connection)).rejects.toThrow("Retry");
});

test("Convex credentials are bound to the user and team and checked for revocation", async () => {
  Object.assign(process.env, {
    CONVEX_SITE_URL: "https://disposabl.test",
    CONVEX_OAUTH_CLIENT_ID: "client",
    CONVEX_OAUTH_CLIENT_SECRET: "secret",
    CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64"),
  });
  const token = "team:my-team|mock";
  globalThis.fetch = async (url, { headers }) => {
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: token });
    expect(headers.Authorization).toBe("Bearer " + token);
    return Response.json({ type: "teamToken", teamId: 12 });
  };
  const connection = await verifyTeam("code", "user");
  expect(await checkConvex("user", connection)).toBe(token);
  await expect(checkConvex("other", connection)).rejects.toThrow();
  globalThis.fetch = async () => new Response(null, { status: 401 });
  expect(await checkConvex("user", connection)).toBeNull();
});
