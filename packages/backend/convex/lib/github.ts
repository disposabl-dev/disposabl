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

function organization(app: Installation, id?: string) {
  if (app.app_slug !== GITHUB_APP_NAME || app.suspended_at != null || !validId(app.id)) return null;
  if (!app.account || !("type" in app.account) || app.account.type !== "Organization" || !app.account.login)
    return null;
  const installationId = String(app.id);
  return id && id !== installationId ? null : { owner: app.account.login, installationId };
}

function githubError(error: unknown): never {
  if (error instanceof ConvexError) throw error;
  if (error instanceof RequestError) {
    const headers = error.response?.headers;
    if (headers?.["retry-after"] || headers?.["x-ratelimit-remaining"] === "0") {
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
    const list = client.rest.apps.listInstallationsForAuthenticatedUser;
    let selected;
    for await (const page of client.paginate.iterator(list, { per_page: 100 })) {
      for (const item of page.data) {
        const org = organization(item, id);
        if (!org) continue;
        if (selected) throw new ConvexError("Select the organization from the GitHub installation link.");
        selected = org;
      }
      if (id && selected) break;
    }
    if (!selected) throw new ConvexError("Install the GitHub App on an organization you own.");
    const member = await organizationOwner(client, selected.owner);
    if (!member) throw new ConvexError("Connect GitHub with an organization owner account.");
    return { ...selected, member };
  } catch (error) {
    return githubError(error);
  }
}

export async function checkGithub({ installationId, owner }: Connection) {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  if (!appId || !key) throw new ConfigurationError("GitHub App credentials are missing.");
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  const app = new GitHub({ authStrategy: createAppAuth, auth: { appId, privateKey } });
  const result = await app.rest.apps
    .getInstallation({ installation_id: Number(installationId) })
    .catch(missingAccess);
  return result && organization(result.data, installationId)?.owner === owner ? app : null;
}

export async function repositoryCreator(app: Octokit, { owner: org, installationId, member }: Connection) {
  const { data } = await app.rest.apps
    .createInstallationAccessToken({
      installation_id: Number(installationId),
      permissions: { administration: "write", members: "read" },
    })
    .catch((error) => {
      if (error instanceof RequestError && error.status === 422) {
        throw new ConvexError(
          `Ask an owner of ${org} to approve the GitHub App’s updated permissions for repository administration (write) and organization members (read).`,
        );
      }
      return githubError(error);
    });
  if (!data.token) throw new ConvexError("GitHub did not grant repository access.");
  const client = new GitHub({ auth: data.token });
  const owner = await organizationOwner(client, org, member.login).catch(missingAccess);
  if (owner?.id !== member.id) return null;

  return async function createGithubRepo(slug: string) {
    try {
      const { data: repo, status } = await client.rest.repos.createInOrg({ org, name: slug, private: true });
      if (
        status !== 201 ||
        !repo.private ||
        repo.name !== slug ||
        repo.owner.login !== org ||
        !validId(repo.id)
      ) {
        throw new ConvexError(`Couldn’t verify the private GitHub repository ${org}/${slug}.`);
      }
      return repo.id;
    } catch (error) {
      if (isNameConflict(error)) return null;
      if (error instanceof RequestError && error.status >= 500) {
        throw new ProviderUnavailable(
          `Check GitHub for ${org}/${slug} before retrying. Repository creation could not be confirmed.`,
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
