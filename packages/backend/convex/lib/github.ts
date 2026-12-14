import { ConvexError } from "convex/values";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";

export const githubCallbackPath = "/webhooks/connections/github";

export function githubConnectionUrl(state: string) {
  return `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;
}

async function exchangeCode(code: string) {
  const { GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, CONVEX_SITE_URL } = env;
  if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
    throw new ConvexError("GitHub connections are not configured.");
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: GITHUB_CLIENT_ID,
      client_secret: GITHUB_CLIENT_SECRET,
      redirect_uri: new URL(githubCallbackPath, CONVEX_SITE_URL).href,
      code,
    }),
  });
  const token = response.ok && (await response.json()).access_token;
  if (!token || typeof token !== "string") throw new ConvexError("GitHub authorization failed.");
  return token;
}

async function get<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": GITHUB_APP_NAME,
      "X-GitHub-Api-Version": "2026-03-10",
    },
  });
  if (!response.ok) throw new ConvexError("Couldn’t verify GitHub access.");
  return response.json();
}

type Installation = {
  id: number;
  app_slug: string;
  suspended_at: string | null;
  account: { type: string; login: string } | null;
};

async function installationOwner(installationId: string, token: string) {
  for (let page = 1; ; page++) {
    const { installations, total_count } = await get<{ installations: Installation[]; total_count: number }>(
      `/user/installations?per_page=100&page=${page}`,
      token,
    );
    const app = installations.find((item) => String(item.id) === installationId);
    if (app) {
      if (app.app_slug !== GITHUB_APP_NAME || app.suspended_at !== null) break;
      if (app.account?.type !== "Organization" || !app.account.login) {
        throw new ConvexError("Install the GitHub App on an organization you own.");
      }
      return app.account.login;
    }
    if (installations.length < 100 || page * 100 >= total_count) break;
  }
  throw new ConvexError("This installation is unavailable for your GitHub account.");
}

export async function verifyInstallation(installationId: string, code: string) {
  const token = await exchangeCode(code);
  const owner = await installationOwner(installationId, token);
  const { state, role, user } = await get<{
    state: string;
    role: string;
    user: { id: number; login: string };
  }>(`/user/memberships/orgs/${encodeURIComponent(owner)}`, token);
  if (state !== "active" || role !== "admin" || !user?.login || !Number.isSafeInteger(user.id)) {
    throw new ConvexError("Connect GitHub with an organization owner account.");
  }
  return { owner, installationId, member: { id: user.id, login: user.login } };
}
