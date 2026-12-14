import { ConvexError } from "convex/values";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { ConfigurationError, exchangeCode, get } from "./oauth";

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

type Installations = {
  total_count: number;
  installations: {
    id: number;
    app_slug: string;
    suspended_at: string | null;
    account: { type: string; login: string } | null;
  }[];
};
type Membership = { state: string; role: string; user: { id: number; login: string } };

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": GITHUB_APP_NAME,
  "X-GitHub-Api-Version": "2026-03-10",
};
const api = "https://api.github.com";

async function findInstallation(token: string, id?: string) {
  let candidate: Installations["installations"][number] | undefined;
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
