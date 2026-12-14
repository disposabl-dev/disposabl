import { ConvexError } from "convex/values";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { exchangeCode, get } from "./oauth";

export const githubCallbackPath = "/webhooks/connections/github";
export const githubConnectionUrl = (state: string) =>
  `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;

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

const headers = { "User-Agent": GITHUB_APP_NAME, "X-GitHub-Api-Version": "2026-03-10" };
const api = "https://api.github.com";

async function findInstallation(token: string, id: string) {
  for (let page = 1; ; page++) {
    const url = `${api}/user/installations?per_page=100&page=${page}`;
    const { installations, total_count } = await get<Installations>(url, token, headers);
    const match = installations.find((item) => String(item.id) === id);
    if (match || installations.length < 100 || page * 100 >= total_count) return match;
  }
}

export async function verifyInstallation(code: string, installationId: string) {
  const { GITHUB_CLIENT_ID: client_id, GITHUB_CLIENT_SECRET: client_secret } = env;
  if (!client_id || !client_secret) throw new ConvexError("GitHub connections are not configured.");

  const token = await exchangeCode("https://github.com/login/oauth/access_token", {
    client_id,
    client_secret,
    redirect_uri: new URL(githubCallbackPath, env.CONVEX_SITE_URL).href,
    code,
  });
  const app = await findInstallation(token, installationId);
  if (app?.app_slug !== GITHUB_APP_NAME || app.suspended_at !== null) {
    throw new ConvexError("This installation is unavailable for your GitHub account.");
  }
  if (app.account?.type !== "Organization" || !app.account.login) {
    throw new ConvexError("Install the GitHub App on an organization you own.");
  }

  const owner = app.account.login;
  const url = `${api}/user/memberships/orgs/${encodeURIComponent(owner)}`;
  const { state, role, user } = await get<Membership>(url, token, headers);
  if (state !== "active" || role !== "admin" || !user?.login || !Number.isSafeInteger(user.id)) {
    throw new ConvexError("Connect GitHub with an organization owner account.");
  }
  return { owner, installationId, member: { id: user.id, login: user.login } };
}
