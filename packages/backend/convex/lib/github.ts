import { ConvexError } from "convex/values";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";

export const githubConnectionUrl = `https://github.com/apps/${GITHUB_APP_NAME}/installations/new`;

function config() {
  const clientId = env.DISPOSABL_GITHUB_CLIENT_ID;
  const clientSecret = env.DISPOSABL_GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new ConvexError("GitHub connections are not configured.");
  return { clientId, clientSecret, redirectUri: new URL("/connections/github", env.CONVEX_SITE_URL).href };
}

export function authorizationUrl(state: string, challenge: string) {
  const { clientId, redirectUri } = config();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}

async function exchangeCode(code: string, verifier: string) {
  const { clientId, clientSecret, redirectUri } = config();
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  const token = response.ok && (await response.json()).access_token;
  if (typeof token !== "string" || !token) throw new ConvexError("GitHub authorization failed. Try again.");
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
  if (!response.ok) {
    throw new ConvexError("Couldn’t verify GitHub access. Check your organization permissions.");
  }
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
    const installation = installations.find((item) => item.id === Number(installationId));
    if (installation) {
      const { account, app_slug, suspended_at } = installation;
      if (app_slug !== GITHUB_APP_NAME || suspended_at !== null) break;
      if (account?.type !== "Organization" || !account.login || !/^[a-z\d-]{1,39}$/i.test(account.login)) {
        throw new ConvexError("Install the GitHub App on an organization you own.");
      }
      return account.login;
    }
    if (installations.length < 100 || page * 100 >= total_count) break;
  }
  throw new ConvexError("This GitHub installation is unavailable for your account.");
}

export async function verifyInstallation(installationId: string, code: string, verifier: string) {
  const token = await exchangeCode(code, verifier);
  const owner = await installationOwner(installationId, token);
  const { state, role, user } = await get<{
    state: string;
    role: string;
    user: { id: number; login: string };
  }>(`/user/memberships/orgs/${owner}`, token);
  if (
    state !== "active" ||
    role !== "admin" ||
    !user?.login ||
    !Number.isSafeInteger(user.id) ||
    user.id < 1
  ) {
    throw new ConvexError("Connect GitHub with an organization owner account.");
  }
  return { owner, installationId, member: { id: user.id, login: user.login } };
}
