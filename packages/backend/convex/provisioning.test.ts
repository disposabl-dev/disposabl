// @vitest-environment node
/// <reference types="vite/client" />
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import sodium from "libsodium-wrappers";
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { api, components } from "./_generated/api";
import schema from "./schema";

test("app creation provisions once and resumes after an interrupted secret write", async () => {
  vi.useFakeTimers();
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  vi.stubEnv("DISPOSABL_GITHUB_APP_ID", "100");
  vi.stubEnv("DISPOSABL_GITHUB_APP_PRIVATE_KEY", key.export({ type: "pkcs8", format: "pem" }).toString());
  vi.stubEnv("DISPOSABL_GITHUB_OWNER", "example");
  vi.stubEnv("DISPOSABL_GITHUB_INSTALLATION_ID", "123");
  vi.stubEnv("DISPOSABL_CONVEX_TEAM_ID", "45");
  vi.stubEnv("DISPOSABL_CONVEX_ACCESS_TOKEN", "test-management-token");

  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  const base64 = sodium.base64_variants.ORIGINAL;
  const secrets = new Map<string, string>();
  let failPreview = true;
  let repository: { id: number; name: string; owner: { login: string }; description: string; default_branch: string; private: boolean } | undefined;
  let project: { id: number; name: string; slug: string; teamId: number; teamSlug: string } | undefined;
  let seeded = false;

  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const { pathname: path, hostname } = new URL(url);
    const method = init.method ?? "GET";
    const body = JSON.parse((init.body as string | undefined) ?? "{}");
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    const missing = () => json({}, 404);
    if (hostname === "raw.githubusercontent.com") {
      return new Response(readFileSync(new URL("../patches/@convex-dev+static-hosting+0.2.2.patch", import.meta.url), "utf8"));
    }
    if (hostname === "api.convex.dev") {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-management-token");
      if (path.endsWith("/token_details")) return json({ type: "teamToken", teamId: 45 });
      if (path === "/v1/teams/45/projects") return json({ items: project ? [project] : [] });
      if (path.endsWith("/create_project")) {
        expect(project).toBeUndefined();
        project = { id: 67, name: body.projectName, slug: "example-app", teamId: 45, teamSlug: "example" };
        return json({ id: 67 });
      }
      if (path === "/v1/projects/67") return json(project);
      if (path.endsWith("/deployment")) {
        return json({ name: "happy-dingo-23", projectId: 67, deploymentType: "prod", kind: "cloud" });
      }
      if (path.endsWith("/create_deploy_key")) return json({ deployKey: "prod:happy-dingo-23|key-one" });
      if (path.endsWith("/create_preview_deploy_key")) return json({ previewDeployKey: "preview:example:example-app|key-two" });
    }
    if (hostname === "api.github.com") {
      if (path === "/app/installations/123") {
        return json({ id: 123, account: { login: "example", type: "Organization" }, suspended_at: null });
      }
      if (path.endsWith("/access_tokens")) return json({ token: "installation-token" });
      if (path === "/orgs/example/repos") {
        expect(repository).toBeUndefined();
        expect(body).toMatchObject({ private: true, auto_init: true });
        repository = { id: 89, name: body.name, owner: { login: "example" }, description: body.description, default_branch: "main", private: true };
        return json(repository);
      }
      if (/^\/repos\/example\/[^/]+$/.test(path)) return repository ? json(repository) : missing();
      if (path.endsWith("/actions/secrets/public-key")) return json({ key_id: "k", key: sodium.to_base64(keys.publicKey, base64) });
      const secret = path.match(/\/actions\/secrets\/([A-Z_]+)$/)?.[1];
      if (secret && method === "GET") return secrets.has(secret) ? json({ name: secret }) : missing();
      if (secret && method === "PUT") {
        if (secret === "CONVEX_DEPLOY_KEY_PREVIEW" && failPreview) return json({}, 503);
        const value = sodium.crypto_box_seal_open(sodium.from_base64(body.encrypted_value, base64), keys.publicKey, keys.privateKey);
        secrets.set(secret, sodium.to_string(value));
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/git/ref/heads/main")) return json({ object: { sha: "head" } });
      if (path.endsWith("/git/commits/head")) return json({ tree: { sha: "base-tree" } });
      if (path.endsWith("/git/trees/base-tree")) return json({ tree: [{ path: "README.md" }] });
      if (path.endsWith("/git/trees") && method === "POST") {
        expect(secrets.size).toBe(2);
        expect(body.tree).toContainEqual(expect.objectContaining({
          path: ".github/workflows/deploy.yml",
          content: expect.stringContaining("CONVEX_DEPLOY_KEY_PREVIEW"),
        }));
        return json({ sha: "starter-tree" });
      }
      if (path.endsWith("/git/commits") && method === "POST") return json({ sha: "starter" });
      if (path.endsWith("/git/refs/heads/main") && method === "PATCH") {
        expect(body).toEqual({ sha: "starter", force: false });
        seeded = true;
        return json({});
      }
    }
    throw new Error(`Unexpected provider request: ${method} ${hostname}${path}`);
  }));
  try {
    const t = convexTest(schema, import.meta.glob("./**/*.ts"));
    registerCore(t);
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const tokens = await t.mutation(components.auth.public._internal_dangerous_signIn, {
      userId, componentPath: "authPassword",
      claims: { method: "usernamePassword", profile: {} },
      accessTokenTtlSeconds: 60, refreshInactivityTimeoutSeconds: 600, sessionMaxLifetimeSeconds: 600,
    });
    const owner = t.withIdentity(sessionIdentity(tokens));
    const appId = await owner.mutation(api.apps.create, { name: "Example App" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await owner.query(api.apps.get, { appId })).toMatchObject({
      githubRepositoryId: 89, convexProjectId: 67,
      provisioning: { status: "failed", error: expect.stringMatching(/GitHub Actions secrets/) },
    });
    expect(seeded).toBe(false);
    expect(secrets.size).toBe(1);
    await expect(t.mutation(api.apps.retryProvisioning, { appId })).rejects.toThrow("App not found");
    failPreview = false;
    await Promise.all([
      owner.mutation(api.apps.retryProvisioning, { appId }),
      owner.mutation(api.apps.retryProvisioning, { appId }),
    ]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await owner.query(api.apps.get, { appId })).toMatchObject({
      githubRepositoryId: 89, convexProjectId: 67, provisioning: { status: "ready" },
    });
    expect(secrets.get("CONVEX_DEPLOY_KEY")).toBe("prod:happy-dingo-23|key-one");
    expect(secrets.get("CONVEX_DEPLOY_KEY_PREVIEW")).toBe("preview:example:example-app|key-two");
    expect(seeded).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
