import { createAppAuth, createOAuthUserAuth } from "@octokit/auth-app";
import { ConvexError } from "convex/values";
import { Octokit, RequestError } from "octokit";
import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { ConfigurationError, ProviderUnavailable, validId } from "./oauth";

export const githubCallbackPath = "/webhooks/connections/github";
const GitHub = Octokit.defaults({
  userAgent: GITHUB_APP_NAME,
  request: { redirect: "error" },
  retry: { enabled: false },
  throttle: { enabled: false },
});

type Connection = NonNullable<Doc<"connections">["github"]>;
type Installation = Awaited<ReturnType<Octokit["rest"]["apps"]["getInstallation"]>>["data"];

function config() {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret } = env;
  if (!clientId || !clientSecret) throw new ConfigurationError("GitHub connections are not configured.");
  return { clientId, clientSecret, redirectUrl: new URL(githubCallbackPath, env.CONVEX_SITE_URL).href };
}

export function githubAuthorizationUrl(state: string) {
  const { clientId, redirectUrl } = config();
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUrl, state });
  return `https://github.com/login/oauth/authorize?${params}`;
}

export function githubConnectionUrl(state: string) {
  config();
  return `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;
}

function installation(app: Installation, id?: string) {
  const { account } = app;
  if (app.app_slug !== GITHUB_APP_NAME || app.suspended_at != null || !validId(app.id)) return null;
  if (!account || !("type" in account) || !account.login) return null;
  if (account.type !== "User" && account.type !== "Organization") return null;
  if (account.type === "User" && !validId(account.id)) return null;
  const installationId = String(app.id);
  if (id && id !== installationId) return null;
  return { owner: account.login, installationId, personalId: account.type === "User" ? account.id : null };
}

async function selectInstallation(client: Octokit, id?: string) {
  const list = client.rest.apps.listInstallationsForAuthenticatedUser;
  let selected;
  let ambiguous = false;
  for await (const page of client.paginate.iterator(list, { per_page: 100 })) {
    for (const item of page.data) {
      const candidate = installation(item, id);
      if (!candidate) continue;
      if (id || candidate.personalId) return candidate;
      if (selected) ambiguous = true;
      selected = candidate;
    }
  }
  if (ambiguous) throw new ConvexError("Select the organization from the GitHub installation link.");
  if (!selected) throw new ConvexError("Install the GitHub App on your account or an organization you own.");
  return selected;
}

function githubError(error: unknown): never {
  if (error instanceof ConvexError) throw error;
  if (error instanceof RequestError) {
    const headers = error.response?.headers;
    if (
      error.status === 429 ||
      (error.status === 403 &&
        (headers?.["retry-after"] ||
          headers?.["x-ratelimit-remaining"] === "0" ||
          /secondary rate limit/i.test(error.message)))
    ) {
      throw new ProviderUnavailable("GitHub rate limit reached. Retry later.");
    }
    if ([400, 401, 403, 404, 422].includes(error.status)) {
      throw new ConvexError("GitHub denied the request. Check your permissions.");
    }
  }
  throw new ProviderUnavailable("GitHub unavailable. Retry later.");
}

function missingAccess(error: unknown) {
  if (error instanceof RequestError && error.status === 404) return null;
  return githubError(error);
}

async function organizationOwner(client: Octokit, org: string, username?: string) {
  const { orgs } = client.rest;
  const { data } = username
    ? await orgs.getMembershipForUser({ org, username })
    : await orgs.getMembershipForAuthenticatedUser({ org });
  const { state, role, user } = data;
  if (state !== "active" || role !== "admin" || !user?.login || !validId(user.id)) return null;
  return { id: user.id, login: user.login };
}

export async function verifyInstallation(code: string, id?: string) {
  const authorize = createOAuthUserAuth({
    ...config(),
    clientType: "github-app",
    code,
    request: new GitHub().request,
  });
  try {
    const { token } = await authorize();
    if (!token) throw new ConvexError("GitHub authorization failed. Please try again.");
    const client = new GitHub({ auth: token });
    const { owner, installationId, personalId } = await selectInstallation(client, id);
    if (personalId) {
      const { data: user } = await client.rest.users.getAuthenticated();
      if (user.id !== personalId || user.login !== owner || !validId(user.id)) {
        throw new ConvexError("Connect the GitHub account that owns this installation.");
      }
      return { owner, installationId, member: { id: user.id, login: user.login } };
    }
    const member = await organizationOwner(client, owner);
    if (!member) throw new ConvexError("Connect GitHub with an organization owner account.");
    return { owner, installationId, member };
  } catch (error) {
    return githubError(error);
  }
}

type Access = { app: Octokit; personal: boolean };

export async function checkGithub({ installationId, owner, member }: Connection): Promise<Access | null> {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  if (!appId || !key) throw new ConfigurationError("GitHub App credentials are missing.");
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  const sign = createAppAuth({ appId, privateKey });
  const { token } = await sign({ type: "app" }).catch(() => {
    throw new ConfigurationError("Invalid GitHub App private key.");
  });
  const app = new GitHub({ auth: token });
  const result = await app.rest.apps
    .getInstallation({ installation_id: Number(installationId) })
    .catch(missingAccess);
  const current = result && installation(result.data, installationId);
  if (!current || current.owner !== owner) return null;
  if (current.personalId && (current.personalId !== member.id || owner !== member.login)) return null;
  return { app, personal: current.personalId !== null };
}

export async function repositoryCreator(
  { app, personal }: Access,
  { owner, installationId, member }: Connection,
) {
  const result = await app.rest.apps
    .createInstallationAccessToken({
      installation_id: Number(installationId),
      permissions: personal ? { administration: "write" } : { administration: "write", members: "read" },
    })
    .catch((error) => {
      if (error instanceof RequestError && error.status === 422) {
        const approval = personal ? "Approve" : `Ask an owner of ${owner} to approve`;
        throw new ConvexError(
          `${approval} the GitHub App’s updated permissions for repository administration (write)${personal ? "" : " and organization members (read)"}.`,
        );
      }
      return missingAccess(error);
    });
  if (!result) return null;
  if (!result.data.token) throw new ConvexError("GitHub did not grant repository access.");
  const client = new GitHub({ auth: result.data.token });
  if (!personal) {
    const admin = await organizationOwner(client, owner, member.login).catch(missingAccess);
    if (admin?.id !== member.id) return null;
  }

  return async function createGithubRepo(slug: string) {
    try {
      const options = { name: slug, private: true };
      const { data: repo, status } = personal
        ? await client.rest.repos.createForAuthenticatedUser(options)
        : await client.rest.repos.createInOrg({ org: owner, ...options });
      if (
        status !== 201 ||
        !repo?.private ||
        repo.name !== slug ||
        repo.owner?.login !== owner ||
        !validId(repo.id)
      ) {
        throw new ConvexError(`Couldn’t verify the private GitHub repository ${owner}/${slug}.`);
      }
      return repo.id;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      if (isNameConflict(error)) return null;
      if (!(error instanceof RequestError) || error.status >= 500) {
        throw new ProviderUnavailable(
          `Check GitHub for ${owner}/${slug} before retrying. Repository creation could not be confirmed.`,
        );
      }
      return githubError(error);
    }
  };
}

function isNameConflict(error: unknown) {
  if (!(error instanceof RequestError) || error.status !== 422) return false;
  const data = error.response?.data;
  if (!data || typeof data !== "object" || !("errors" in data) || !Array.isArray(data.errors)) return false;
  return data.errors.some(
    (item) =>
      item?.field === "name" &&
      (item.code === "already_exists" || /name already exists/i.test(item.message ?? "")),
  );
}
