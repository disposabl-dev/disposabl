import { ConvexError } from "convex/values";
import { importPKCS8, SignJWT } from "jose";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { ConfigurationError, exchangeCode, get, validId } from "./oauth";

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
type Organization = { owner: string; installationId: string };
type Membership = { state: string; role: string; user: { id: number; login: string } };

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": GITHUB_APP_NAME,
  "X-GitHub-Api-Version": "2026-03-10",
};
const api = "https://api.github.com";

function organization(app: Installation | null, id?: string): Organization | null {
  if (!app || app.app_slug !== GITHUB_APP_NAME || app.suspended_at != null) return null;
  if (app.account?.type !== "Organization" || !app.account.login) return null;
  const installationId = String(app.id);
  if (!validId(app.id) || (id && id !== installationId)) return null;
  return { owner: app.account.login, installationId };
}

async function findInstallation(token: string, id?: string) {
  let candidate: Organization | null = null;
  for (let page = 1; ; page++) {
    const url = `${api}/user/installations?per_page=100&page=${page}`;
    const result = await get<Installations>(url, token, { headers });
    if (!result) return null;
    for (const item of result.installations) {
      const org = organization(item, id);
      if (!org) continue;
      if (id) return org;
      if (candidate) throw new ConvexError("Select the organization from the GitHub installation link.");
      candidate = org;
    }
    if (result.installations.length < 100 || page * 100 >= result.total_count) return candidate;
  }
}

export async function verifyInstallation(code: string, id?: string) {
  const token = await exchangeCode("https://github.com/login/oauth/access_token", { ...config(), code });
  const org = await findInstallation(token, id);
  if (!org) throw new ConvexError("Install the GitHub App on an organization you own.");
  const url = `${api}/user/memberships/orgs/${encodeURIComponent(org.owner)}`;
  const { state, role, user } = (await get<Membership>(url, token, { headers })) ?? {};
  if (state !== "active" || role !== "admin" || !user?.login || !validId(user.id)) {
    throw new ConvexError("Connect GitHub with an organization owner account.");
  }
  return { ...org, member: { id: user.id, login: user.login } };
}

export async function checkGithub({ installationId, owner }: Organization) {
  const { GITHUB_CLIENT_ID: iss, GITHUB_APP_PRIVATE_KEY: key } = env;
  if (!iss || !key) throw new ConfigurationError("GitHub App credentials are missing.");
  const pem = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ iss, iat: now - 60, exp: now + 540 })
    .setProtectedHeader({ alg: "RS256" })
    .sign(await importPKCS8(pem, "RS256"));
  const url = `${api}/app/installations/${installationId}`;
  const app = await get<Installation>(url, token, { headers, revoked: [404] });
  return organization(app, installationId)?.owner === owner ? token : null;
}
