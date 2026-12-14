import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "@emulators/core";
import { createAppKeyResolver, getGitHubStore, githubPlugin, seedFromConfig } from "@emulators/github";
import { defineService } from "e2e";
import sodium from "libsodium-wrappers";

const login = "qa-owner";
const org = "qa-studio";
const site = "https://some.convex.site"; // convex-test's HTTP origin
const callback = (provider: string) => site + "/webhooks/connections/" + provider;
const appId = 12345;
const clientSecret = "offline-client";
const teamToken = "team:disposabl-qa|offline-token";
const teamId = 42;

// Emulate 0.15 verifies GitHub App JWTs, issues installation tokens, and owns
// the Git/PR state. Supply the two missing user-scoped installation routes.
function github(privateKey: string, actionsKey: { publicKey: Uint8Array; privateKey: Uint8Array }) {
  const baseUrl = "https://api.github.com";
  const secrets = new Map<string, Record<string, string>>();
  let failNextDelete = false;
  const server = createServer(githubPlugin, {
    baseUrl,
    appKeyResolver: (id) => createAppKeyResolver(server.store)(id),
  });
  const { store, app, tokenMap } = server;
  seedFromConfig(store, baseUrl, {
    users: [{ login }],
    orgs: [{ login: org, members: [{ login, role: "admin" }] }],
    oauth_apps: [
      {
        name: "Disposabl",
        client_id: String(appId),
        client_secret: clientSecret,
        redirect_uris: [callback("github")],
      },
    ],
    apps: [
      {
        name: "Disposabl",
        slug: "disposabl-dev",
        app_id: appId,
        private_key: privateKey,
        permissions: { administration: "write", members: "read", secrets: "write" },
        installations: [
          { installation_id: 101, account: org },
          { installation_id: 102, account: login },
        ],
      },
    ],
  });
  const gh = getGitHubStore(store);
  const user = gh.users.findOneBy("login", login)!;
  const actor = { login, id: user.id, scopes: ["repo", "user"] };
  tokenMap.set("offline-developer", actor);
  app.get("/user/installations", (c) => {
    if (c.get("authUser")?.login !== login) return c.json({}, 401);
    const installations = gh.appInstallations.all().map((i) => ({
      id: i.installation_id,
      app_slug: "disposabl-dev",
      suspended_at: i.suspended_at,
      account: { id: i.account_id, login: i.account_login, type: i.account_type },
    }));
    return c.json({ total_count: installations.length, installations });
  });
  app.get("/user/memberships/orgs/:org", (c) => {
    if (c.get("authUser")?.login !== login || c.req.param("org") !== org) return c.json({}, 401);
    return app.request("/orgs/" + org + "/memberships/" + login, { headers: c.req.header() });
  });

  const handle = async (request: Request) => {
    const path = new URL(request.url).pathname;
    const publicKeyMatch = /^\/repos\/([^/]+)\/([^/]+)\/actions\/secrets\/public-key$/.exec(path);
    if (request.method === "GET" && publicKeyMatch) {
      const token = request.headers.get("authorization")?.split(" ")[1];
      const grant = token && tokenMap.get(token)?.installation;
      assert(grant && grant.permissions.secrets === "write");
      return Response.json({
        key_id: "offline-key-1",
        key: sodium.to_base64(actionsKey.publicKey, sodium.base64_variants.ORIGINAL),
      });
    }
    const secretMatch = /^\/repos\/([^/]+)\/([^/]+)\/actions\/secrets\/([^/]+)$/.exec(path);
    if (request.method === "PUT" && secretMatch) {
      const token = request.headers.get("authorization")?.split(" ")[1];
      const grant = token && tokenMap.get(token)?.installation;
      assert(grant && grant.permissions.secrets === "write");
      const [, repoOwner, repoName, secretName] = secretMatch;
      const body = await request.json();
      assert.equal(body.key_id, "offline-key-1");
      const decrypted = Buffer.from(
        sodium.crypto_box_seal_open(
          sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL),
          actionsKey.publicKey,
          actionsKey.privateKey,
        ),
      ).toString("utf8");
      const key = `${repoOwner}/${repoName}`;
      const existing = secrets.get(key) ?? {};
      existing[secretName] = decrypted;
      secrets.set(key, existing);
      return new Response(null, { status: 201 });
    }
    const repoByIdMatch = /^\/repositories\/(\d+)$/.exec(path);
    if (request.method === "GET" && repoByIdMatch) {
      const token = request.headers.get("authorization")?.split(" ")[1];
      const grant = token && tokenMap.get(token)?.installation;
      assert(grant && grant.permissions.administration === "write");
      request.headers.set("authorization", "Bearer offline-developer");
      return app.fetch(request);
    }
    const deleteRepoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    if (request.method === "DELETE" && deleteRepoMatch) {
      const token = request.headers.get("authorization")?.split(" ")[1];
      const grant = token && tokenMap.get(token)?.installation;
      const [, repoOwner, repoName] = deleteRepoMatch;
      assert(grant && grant.permissions.administration === "write");
      assert.equal(grant.installationId, repoOwner === org ? 101 : 102);
      if (failNextDelete) {
        failNextDelete = false;
        return Response.json({}, { status: 503 });
      }
      request.headers.set("authorization", "Bearer offline-developer");
      const response = await app.fetch(request);
      if (response.status === 204) secrets.delete(`${repoOwner}/${repoName}`);
      return response;
    }
    if (request.method === "POST" && path === "/user/repos") {
      const token = request.headers.get("authorization")?.split(" ")[1];
      // GitHub rejects installation tokens on POST /user/repos; require the user OAuth token.
      const entry = token && tokenMap.get(token);
      assert(entry && !entry.installation && entry.login === login);
      const response = await app.fetch(request);
      if (
        response.status === 422 &&
        (await response.clone().json()).message === "Repository already exists"
      ) {
        return Response.json({ errors: [{ field: "name", code: "already_exists" }] }, { status: 422 });
      }
      return response;
    }
    if (request.method === "POST" && path === "/orgs/" + org + "/repos") {
      const token = request.headers.get("authorization")?.split(" ")[1];
      const grant = token && tokenMap.get(token)?.installation;
      assert(grant && grant.permissions.administration === "write");
      assert.equal(grant.installationId, 101);
      // Emulate's org creator requires a user actor even with a valid install token.
      request.headers.set("authorization", "Bearer offline-developer");
      const response = await app.fetch(request);
      if (
        response.status === 422 &&
        (await response.clone().json()).message === "Repository already exists"
      ) {
        // GitHub includes a structured validation error for this conflict.
        return Response.json({ errors: [{ field: "name", code: "already_exists" }] }, { status: 422 });
      }
      return response;
    }
    const response = await app.fetch(request);
    // In 0.15 a contents commit updates the branch but leaves open PRs on
    // the previous commit. Synchronize from the stored branch, never the test.
    if (request.method === "PUT" && path.includes("/contents/") && response.ok) {
      for (const pr of gh.pullRequests.all()) {
        if (pr.state !== "open") continue;
        const branch = gh.branches.findBy("repo_id", pr.head_repo_id).find((b) => b.name === pr.head_ref);
        if (branch && branch.sha !== pr.head_sha) {
          gh.pullRequests.update(pr.id, { head_sha: branch.sha, commits: pr.commits + 1 });
        }
      }
    }
    return response;
  };
  return {
    handle,
    secrets,
    failNextDelete: () => {
      failNextDelete = true;
    },
  };
}

function convex() {
  const projects: { id: number; name: string }[] = [];
  const codes = new Set<string>();
  let failNext = false;
  let nextProjectId = 1000;
  async function handle(request: Request) {
    const { origin, pathname, searchParams } = new URL(request.url);
    if (origin === "https://dashboard.convex.dev" && pathname === "/oauth/authorize/team") {
      assert.equal(searchParams.get("response_type"), "code");
      assert.equal(searchParams.get("client_id"), "offline-convex");
      assert.equal(searchParams.get("redirect_uri"), callback("convex"));
      const url = new URL(callback("convex"));
      const code = crypto.randomUUID();
      codes.add(code);
      url.searchParams.set("code", code);
      url.searchParams.set("state", searchParams.get("state")!);
      return Response.redirect(url);
    }
    const deployEnvMatch = /^https:\/\/(qa-\d+)\.convex\.cloud$/.exec(origin);
    if (deployEnvMatch && request.method === "POST" && pathname === "/api/v1/update_environment_variables") {
      assert.equal(
        request.headers.get("authorization"),
        `Convex prod:${deployEnvMatch[1]}|offline-prod-key`,
      );
      return Response.json({});
    }
    assert.equal(origin, "https://api.convex.dev");
    if (request.method === "POST" && pathname === "/oauth/token") {
      const form = new URLSearchParams(await request.text());
      assert.equal(form.get("grant_type"), "authorization_code");
      assert.equal(form.get("client_id"), "offline-convex");
      assert.equal(form.get("client_secret"), clientSecret);
      assert.equal(form.get("redirect_uri"), callback("convex"));
      if (!codes.delete(form.get("code")!)) return Response.json({}, { status: 400 });
      return Response.json({ access_token: teamToken, token_type: "bearer" });
    }
    assert.equal(request.headers.get("authorization"), "Bearer " + teamToken);
    if (request.method === "GET" && pathname === "/v1/token_details") {
      return Response.json({ id: 1, type: "teamToken", teamId, name: "QA", createTime: 1 });
    }
    const deployKeyMatch = /^\/v1\/deployments\/(qa-\d+)\/create_deploy_key$/.exec(pathname);
    if (request.method === "POST" && deployKeyMatch) {
      return Response.json({ deployKey: `prod:${deployKeyMatch[1]}|offline-prod-key` });
    }
    const previewKeyMatch = /^\/v1\/projects\/(\d+)\/create_preview_deploy_key$/.exec(pathname);
    if (request.method === "POST" && previewKeyMatch) {
      const proj = projects.find((p) => p.id === Number(previewKeyMatch[1]));
      assert(proj);
      return Response.json({ previewDeployKey: `preview:disposabl-qa:${proj.name}|offline-preview-key` });
    }
    const previewEnvMatch = /^\/v1\/projects\/(\d+)\/update_default_environment_variables$/.exec(pathname);
    if (request.method === "POST" && previewEnvMatch) {
      const proj = projects.find((p) => p.id === Number(previewEnvMatch[1]));
      assert(proj);
      return Response.json({});
    }
    const deleteProjectMatch = /^\/v1\/projects\/(\d+)\/delete$/.exec(pathname);
    if (request.method === "POST" && deleteProjectMatch) {
      const index = projects.findIndex((p) => p.id === Number(deleteProjectMatch[1]));
      if (index === -1) return new Response(null, { status: 404 });
      projects.splice(index, 1);
      return new Response(null, { status: 200 });
    }
    assert.equal(request.method, "POST");
    assert.equal(pathname, "/v1/teams/" + teamId + "/create_project");
    const body = await request.json();
    const { projectName } = body;
    assert.deepEqual(body, { projectName, deploymentType: "prod" });
    assert(typeof projectName === "string" && projectName.length > 0);
    if (failNext) {
      failNext = false;
      return Response.json({}, { status: 503 });
    }
    const project = { id: nextProjectId++, name: projectName };
    projects.push(project);
    const deploymentName = "qa-" + project.id;
    return Response.json({
      id: project.id,
      projectId: project.id,
      slug: project.name,
      deploymentName,
      deploymentUrl: "https://" + deploymentName + ".convex.cloud",
    });
  }
  return {
    handle,
    projects,
    failNextProject: () => {
      failNext = true;
    },
  };
}

// Service calls travel over the runner's IPC. No server binds a port or
// forwards an unrecognized request to the network.
export const providers = defineService({
  async *start() {
    await sodium.ready;
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const actionsKey = sodium.crypto_box_keypair();
    let git: ReturnType<typeof github>;
    let team: ReturnType<typeof convex>;
    yield {
      reset() {
        git = github(privateKey.export({ format: "pem", type: "pkcs8" }).toString(), actionsKey);
        team = convex();
        return {
          CONVEX_SITE_URL: site,
          CONVEX_OAUTH_CLIENT_ID: "offline-convex",
          CONVEX_OAUTH_CLIENT_SECRET: clientSecret,
          CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
          GITHUB_CLIENT_ID: String(appId),
          GITHUB_CLIENT_SECRET: clientSecret,
          GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
          GITHUB_WEBHOOK_SECRET: "offline-webhook",
        };
      },
      projects: () => team.projects,
      secrets: (repo: string) => git.secrets.get(repo) ?? {},
      failNextProject: () => team.failNextProject(),
      failNextRepoDelete: () => git.failNextDelete(),
      async dispatch(url: string, method: string, headers: Record<string, string>, body?: string) {
        const request = new Request(url, { method, headers, body });
        const { origin, pathname } = new URL(url);
        const isGithub = origin === "https://api.github.com" || origin === "https://github.com";
        if (isGithub) {
          assert.equal(
            origin,
            pathname.startsWith("/login/oauth/") ? "https://github.com" : "https://api.github.com",
          );
        }
        const response = await (isGithub ? git.handle(request) : team.handle(request));
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        };
      },
    };
  },
});
