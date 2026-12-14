import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { base64url, ConfigurationError, decodeBase64, exchangeCode, get, post, readAccess } from "./oauth";

export const githubCallbackPath = "/webhooks/connections/github";
function config() {
  const { GITHUB_CLIENT_ID: client_id, GITHUB_CLIENT_SECRET: client_secret } = env;
  if (!client_id || !client_secret) throw new ConfigurationError("GitHub connections are not configured.");
  return { client_id, client_secret, redirect_uri: new URL(githubCallbackPath, env.CONVEX_SITE_URL).href };
}

export function githubAuthorizationUrl(state: string) {
  const { client_id, redirect_uri } = config();
  return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, state })}`;
}

export function githubConnectionUrl(state: string) {
  config();
  return `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;
}

type Installation = {
  id: number;
  app_slug: string;
  suspended_at: string | null;
  account: { type: string; login: string } | null;
};
type Installations = { total_count: number; installations: Installation[] };
type GitHub = NonNullable<Doc<"connections">["github"]>;
type Membership = { state: string; role: string; user: { id: number; login: string } };

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": GITHUB_APP_NAME,
  "X-GitHub-Api-Version": "2026-03-10",
};
const api = "https://api.github.com";

async function findInstallation(token: string, id?: string) {
  let candidate: Installation | undefined;
  for (let page = 1; ; page++) {
    const url = `${api}/user/installations?per_page=100&page=${page}`;
    const { installations, total_count } = await get<Installations>(url, token, headers);
    for (const item of installations) {
      if (item.app_slug !== GITHUB_APP_NAME || item.suspended_at != null) continue;
      if (id && String(item.id) === id) return item;
      if (id || item.account?.type !== "Organization") continue;
      if (candidate) throw new ConvexError("Select the organization from the GitHub installation link.");
      candidate = item;
    }
    if (installations.length < 100 || page * 100 >= total_count) return candidate;
  }
}

export async function verifyInstallation(code: string, id?: string) {
  const token = await exchangeCode("https://github.com/login/oauth/access_token", { ...config(), code });
  const app = await findInstallation(token, id);
  if (!app || !Number.isSafeInteger(app.id) || app.id < 1) {
    throw new ConvexError("This installation is unavailable for your GitHub account.");
  }
  if (app.account?.type !== "Organization" || !app.account.login) {
    throw new ConvexError("Install the GitHub App on an organization you own.");
  }

  const owner = app.account.login;
  const url = `${api}/user/memberships/orgs/${encodeURIComponent(owner)}`;
  const { state, role, user } = await get<Membership>(url, token, headers);
  if (
    state !== "active" ||
    role !== "admin" ||
    !user?.login ||
    !Number.isSafeInteger(user.id) ||
    user.id < 1
  ) {
    throw new ConvexError("Connect GitHub with an organization owner account.");
  }
  return { owner, installationId: String(app.id), member: { id: user.id, login: user.login } };
}

async function appToken() {
  const { GITHUB_CLIENT_ID: iss, GITHUB_APP_PRIVATE_KEY: key } = env;
  if (!iss || !key) throw new ConfigurationError("GitHub App credentials are missing.");
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const signer = await crypto.subtle.importKey("pkcs8", decodeBase64(key), algorithm, false, ["sign"]);
  const encoder = new TextEncoder();
  const encode = (value: object) => base64url(encoder.encode(JSON.stringify(value)));
  const now = Math.floor(Date.now() / 1000);
  const message = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss, iat: now - 60, exp: now + 540 })}`;
  const signature = await crypto.subtle.sign(algorithm, signer, encoder.encode(message));
  return `${message}.${base64url(new Uint8Array(signature))}`;
}

export async function checkGithub({ installationId, owner }: GitHub) {
  const token = await appToken();
  const app = await readAccess<Installation>(
    `${api}/app/installations/${installationId}`,
    token,
    [404],
    headers,
  );
  if (
    !app ||
    String(app.id) !== installationId ||
    app.app_slug !== GITHUB_APP_NAME ||
    app.suspended_at != null ||
    app.account?.type !== "Organization" ||
    app.account.login !== owner
  ) {
    return null;
  }
  return token;
}

export async function repositoryCreator(github: GitHub, appToken: string) {
  const { owner, installationId, member } = github;
  const response = await post(
    `${api}/app/installations/${installationId}/access_tokens`,
    appToken,
    {
      permissions: { administration: "write", members: "read" },
    },
    headers,
  );
  const token = response.ok && (await response.json()).token;
  if (!token) throw new ConvexError("GitHub requires repository administration and member access.");

  const org = `${api}/orgs/${encodeURIComponent(owner)}`;
  const membership = await readAccess<Membership>(
    `${org}/memberships/${encodeURIComponent(member.login)}`,
    token,
    [404],
    headers,
  );
  if (membership?.state !== "active" || membership.role !== "admin" || membership.user?.id !== member.id) {
    return null;
  }

  async function verifyRepository(slug: string, id: number) {
    const repo = await get<{ id: number; private: boolean }>(
      `${api}/repos/${encodeURIComponent(owner)}/${slug}`,
      token,
      headers,
    );
    if (repo.id !== id || !repo.private) throw new ConvexError("The saved GitHub repository has changed.");
  }

  async function createGithubRepo(slug: string): Promise<number | null> {
    const response = await post(`${org}/repos`, token, { name: slug, private: true }, headers);
    const repo = await response.json().catch(() => null);
    if (response.status === 422 && Array.isArray(repo?.errors) && repo.errors.some(isNameConflict))
      return null;
    if (
      response.status !== 201 ||
      !repo?.private ||
      repo.name !== slug ||
      repo.owner?.login !== owner ||
      !Number.isSafeInteger(repo.id) ||
      repo.id < 1
    ) {
      throw new ConvexError(`Couldn’t create the private GitHub repository ${owner}/${slug}.`);
    }
    return repo.id;
  }
  return { createGithubRepo, verifyRepository };
}

function isNameConflict(error: { field?: string; code?: string; message?: string }) {
  return (
    error.field === "name" &&
    (error.code === "already_exists" || /name already exists/i.test(error.message ?? ""))
  );
}
