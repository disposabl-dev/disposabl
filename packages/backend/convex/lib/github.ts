"use node";

import { createSign } from "node:crypto";
import { ConvexError } from "convex/values";
import slugify from "slugify";
import { env } from "../_generated/server";
import type { github } from "../schema";
import { RepositoryNameTaken, request } from "./http";
import { slugs } from "./slugs";

type Installation = {
  id: number;
  account: { login: string; type: string } | null;
  suspended_at: string | null;
};

function signGitHubApp() {
  const appId = env.DISPOSABL_GITHUB_APP_ID;
  const key = env.DISPOSABL_GITHUB_APP_PRIVATE_KEY;
  if (!appId || !key) throw new ConvexError("The server's GitHub App is missing its credentials.");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const message = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: now - 60, exp: now + 540 })}`;
  const signature = createSign("RSA-SHA256").update(message).sign(key.replaceAll("\\n", "\n"), "base64url");
  return `${message}.${signature}`;
}

export async function verifyGitHub({ installationId, owner, member }: typeof github.type) {
  if (!/^[a-z0-9-]{1,39}$/i.test(owner) || !/^[1-9]\d*$/.test(installationId)) {
    throw new ConvexError("Reconnect your GitHub organization.");
  }
  const jwt = signGitHubApp();
  const path = `/app/installations/${installationId}`;
  const installation = await request<Installation>("GitHub", jwt, path);
  if (
    String(installation.id) !== installationId ||
    installation.account?.type !== "Organization" ||
    installation.account.login?.toLowerCase() !== owner.toLowerCase() ||
    installation.suspended_at
  ) {
    throw new ConvexError("Connect an active GitHub App installation for this organization.");
  }
  async function installationToken(permissions: object) {
    const { token } = await request<{ token: string }>("GitHub", jwt, `${path}/access_tokens`, {
      permissions,
    });
    if (!token) throw new ConvexError("GitHub did not issue an installation token.");
    return token;
  }
  const read = await installationToken({ members: "read" });
  const membership = await request<{ role: string; state: string; user: { id: number } }>(
    "GitHub",
    read,
    `/orgs/${owner}/memberships/${encodeURIComponent(member.login)}`,
  );
  if (membership.role !== "admin" || membership.state !== "active" || membership.user?.id !== member.id) {
    throw new ConvexError("Reconnect GitHub as an active organization owner.");
  }
  return installationToken({ administration: "write" });
}

type Repository = { id: number; name: string; owner: { login: string }; private: boolean };

export async function createRepository(token: string, owner: string, name: string) {
  const base = slugify(name, { lower: true, strict: true }) || "app";
  for (const slug of slugs(base, 10)) {
    try {
      const repo = await request<Repository>("GitHub", token, `/orgs/${owner}/repos`, {
        name: slug,
        private: true,
        auto_init: true,
      });
      if (
        repo.owner?.login?.toLowerCase() !== owner.toLowerCase() ||
        repo.name !== slug ||
        repo.private !== true ||
        !Number.isSafeInteger(repo.id) ||
        repo.id < 1
      ) {
        throw new ConvexError("GitHub did not confirm the expected private repository.");
      }
      return { githubOwner: repo.owner.login, githubRepoName: repo.name, githubRepositoryId: repo.id };
    } catch (error) {
      if (error instanceof RepositoryNameTaken) continue;
      const reason = error instanceof ConvexError ? error.data : "Could not confirm repository creation.";
      throw new ConvexError(`${reason} Check https://github.com/${owner}/${slug} before retrying.`);
    }
  }
  throw new ConvexError("GitHub repository names are taken. Try a different app name.");
}
