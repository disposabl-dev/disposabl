"use node";

import { createHash, createSign } from "node:crypto";
import { ConvexError } from "convex/values";
import sodium from "libsodium-wrappers";
import slugify from "slugify";
import type { github } from "../schema";
import { env } from "../_generated/server";
import { find, request, ProviderError } from "./http";

type Repo = {
  id: number;
  name: string;
  owner: { login: string };
  default_branch: string;
  private: boolean;
};
type Installation = {
  id: number;
  account: { login: string; type: string } | null;
  suspended_at: string | null;
};

export function signGitHubApp() {
  const appId = env.DISPOSABL_GITHUB_APP_ID;
  const key = env.DISPOSABL_GITHUB_APP_PRIVATE_KEY;
  if (!appId || !key) throw new ConvexError("The server's GitHub App is missing its credentials.");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const message = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: now - 60, exp: now + 540 })}`;
  const signature = createSign("RSA-SHA256").update(message).sign(key.replaceAll("\\n", "\n"), "base64url");
  return `${message}.${signature}`;
}

export async function githubInstallUrl() {
  const { slug } = await request<{ slug: string }>("GitHub", signGitHubApp(), "/app");
  if (!slug || !/^[a-z0-9-]+$/i.test(slug)) throw new ConvexError("GitHub App unavailable.");
  return `https://github.com/apps/${slug}/installations/new`;
}

async function verifyOwner(token: string, path: string) {
  const { role, state, user } = await request<{
    role: string;
    state: string;
    user: { id: number; login: string };
  }>("GitHub", token, path);
  if (role !== "admin" || state !== "active" || !user?.login || !Number.isSafeInteger(user.id)) {
    throw new ConvexError("Connect as an active GitHub organization owner.");
  }
  return { id: user.id, login: user.login };
}

export async function verifyOrganization(org: string, token: string) {
  const member = await verifyOwner(token, `/user/memberships/orgs/${org}`);
  const jwt = signGitHubApp();
  const installation = await request<Installation>("GitHub", jwt, `/orgs/${org}/installation`);
  const owner = installation.account?.login;
  if (
    !owner ||
    owner.toLowerCase() !== org.toLowerCase() ||
    installation.account?.type !== "Organization" ||
    installation.suspended_at ||
    !Number.isSafeInteger(installation.id) ||
    installation.id < 1
  ) {
    throw new ConvexError("Install the Disposabl GitHub App for this organization.");
  }
  await verifyInstallationMember(jwt, installation.id, owner, member);
  return { owner, installationId: String(installation.id), member };
}

async function installationToken(
  jwt: string,
  installationId: number,
  permissions: object,
  repositoryId?: number,
) {
  const response = await request<{ token: string }>(
    "GitHub",
    jwt,
    `/app/installations/${installationId}/access_tokens`,
    "POST",
    {
      permissions,
      repository_ids: repositoryId === undefined ? undefined : [repositoryId],
    },
  );
  if (!response.token) throw new ConvexError("GitHub did not issue an installation token.");
  return response.token;
}

type GitHub = typeof github.type;

// Installation access outlives an individual owner's membership.
async function verifyInstallationMember(jwt: string, id: number, owner: string, member: GitHub["member"]) {
  const read = await installationToken(jwt, id, { members: "read" });
  const current = await verifyOwner(read, `/orgs/${owner}/memberships/${encodeURIComponent(member.login)}`);
  if (current.id !== member.id) throw new ConvexError("Reconnect the GitHub organization owner.");
}

export async function installationFor(jwt: string, connection: GitHub, repositoryId?: number) {
  if (!/^[a-z0-9-]+$/i.test(connection.owner) || !/^[0-9]+$/.test(connection.installationId)) {
    throw new ConvexError("Reconnect the GitHub organization before creating an app.");
  }
  const installation = await request<Installation>(
    "GitHub",
    jwt,
    `/app/installations/${connection.installationId}`,
  );
  const owner = installation.account?.login;
  if (
    installation.account?.type !== "Organization" ||
    !owner ||
    owner.toLowerCase() !== connection.owner.toLowerCase() ||
    installation.suspended_at ||
    String(installation.id) !== connection.installationId
  ) {
    throw new ConvexError("Connect an active GitHub App installation for the target organization.");
  }
  await verifyInstallationMember(jwt, installation.id, owner, connection.member);
  const token =
    repositoryId === undefined
      ? await installationToken(jwt, installation.id, { administration: "write" })
      : await installationToken(jwt, installation.id, { metadata: "read" }, repositoryId);
  return { owner, id: installation.id, token };
}

type InstallationAccess = Awaited<ReturnType<typeof installationFor>>;

function checkRepository(repo: Repo, owner: string, slug: string, expectedId?: number) {
  if (
    repo.owner.login.toLowerCase() !== owner.toLowerCase() ||
    repo.name !== slug ||
    !Number.isSafeInteger(repo.id) ||
    repo.id < 1 ||
    !repo.private ||
    (expectedId !== undefined && repo.id !== expectedId)
  ) {
    throw new ConvexError("The GitHub repository does not match this app.");
  }
}

export async function createGithubRepository({ owner, token }: InstallationAccess, name: string) {
  const base = slugify(name, { lower: true, strict: true }) || "app";
  for (let attempt = 1; attempt <= 10; attempt++) {
    const suffix = attempt === 1 ? "" : `-${attempt}`;
    const slug = base.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    try {
      const repo = await request<Repo>("GitHub", token, `/orgs/${owner}/repos`, "POST", {
        name: slug,
        private: true,
        auto_init: true,
      });
      checkRepository(repo, owner, slug);
      return { slug, githubRepositoryId: repo.id };
    } catch (error) {
      if (!(error instanceof ProviderError && error.nameTaken)) throw error;
    }
  }
  throw new ConvexError("GitHub repository names are taken. Try a different app name.");
}

export async function getRepository(
  { owner, id, token }: InstallationAccess,
  slug: string,
  expectedId: number,
) {
  const path = `/repos/${owner}/${slug}`;
  const repo = await request<Repo>("GitHub", token, path);
  checkRepository(repo, owner, slug, expectedId);
  return { repo, path, installationId: id };
}

type Repository = Awaited<ReturnType<typeof getRepository>>;

export async function actionsSecrets(jwt: string, repository: Repository) {
  const token = await installationToken(
    jwt,
    repository.installationId,
    { secrets: "write" },
    repository.repo.id,
  );
  const path = `${repository.path}/actions/secrets`;
  const publicKey = await request<{ key_id: string; key: string }>("GitHub", token, `${path}/public-key`);
  await sodium.ready;
  const encoding = sodium.base64_variants.ORIGINAL;
  const recipient = sodium.from_base64(publicKey.key, encoding);
  return {
    async has(name: string) {
      return !!(await find(request("GitHub", token, `${path}/${name}`)));
    },
    async set(name: string, value: string) {
      const encrypted = sodium.crypto_box_seal(value, recipient);
      await request("GitHub", token, `${path}/${name}`, "PUT", {
        key_id: publicKey.key_id,
        encrypted_value: sodium.to_base64(encrypted, encoding),
      });
    },
  };
}

// Validate the checkout before writing any secrets. Never force-push over user changes.
export async function prepareSeed(jwt: string, repository: Repository, files: Record<string, Uint8Array>) {
  if (repository.repo.default_branch !== "main") {
    throw new ConvexError("Set the repository's default branch to main and retry setup.");
  }
  const token = await installationToken(
    jwt,
    repository.installationId,
    { contents: "write", workflows: "write" },
    repository.repo.id,
  );
  const path = `${repository.path}/git`;
  const head = await request<{ object: { sha: string } }>("GitHub", token, `${path}/ref/heads/main`);
  const commit = await request<{ tree: { sha: string } }>(
    "GitHub",
    token,
    `${path}/commits/${head.object.sha}`,
  );
  const tree = await request<{ tree: { path: string; sha: string }[]; truncated: boolean }>(
    "GitHub",
    token,
    `${path}/trees/${commit.tree.sha}`,
  );
  const marker = files[".disposabl-app"];
  const blob = createHash("sha1").update(`blob ${marker.length}\0`).update(marker).digest("hex");
  if (tree.tree.some((entry) => entry.path === ".disposabl-app" && entry.sha === blob)) return null;
  if (tree.truncated || tree.tree.some((entry) => entry.path !== "README.md")) {
    throw new ConvexError("The GitHub repository contains files unrelated to app setup.");
  }

  const entries = [];
  for (const [file, bytes] of Object.entries(files)) {
    const entry = { path: file, mode: "100644", type: "blob" };
    const content = Buffer.from(bytes).toString("utf8");
    if (Buffer.from(content).equals(bytes)) {
      entries.push({ ...entry, content });
    } else {
      // The tree API accepts inline UTF-8 only. Upload binary assets as blobs.
      const { sha } = await request<{ sha: string }>("GitHub", token, `${path}/blobs`, "POST", {
        encoding: "base64",
        content: Buffer.from(bytes).toString("base64"),
      });
      entries.push({ ...entry, sha });
    }
  }
  const result = await request<{ sha: string }>("GitHub", token, `${path}/trees`, "POST", { tree: entries });
  const seeded = await request<{ sha: string }>("GitHub", token, `${path}/commits`, "POST", {
    message: "Set up the Disposabl app and Convex deployments",
    parents: [head.object.sha],
    tree: result.sha,
  });
  return () =>
    request("GitHub", token, `${path}/refs/heads/main`, "PATCH", { sha: seeded.sha, force: false });
}
