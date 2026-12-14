import { createAppAuth, createOAuthUserAuth } from "@octokit/auth-app";
import { ConvexError } from "convex/values";
import { Octokit, RequestError } from "octokit";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { sealSecret, unsealSecret } from "./crypto";
import { ensure, HttpError } from "./errors";
import { credentials, positiveId } from "./oauth";

type Connection = NonNullable<Doc<"connections">["github"]>;
const GitHub = Octokit.defaults({
  userAgent: GITHUB_APP_NAME,
  request: { redirect: "error" },
  retry: { enabled: false },
  throttle: { enabled: false },
});

const login = z.string().check(z.minLength(1));
const user = z.object({ id: positiveId, login });
const membership = z.object({ state: z.literal("active"), role: z.literal("admin"), user });
const installation = z.object({
  id: positiveId,
  app_slug: z.literal(GITHUB_APP_NAME),
  suspended_at: z.optional(z.null()),
  account: z.union([
    z.extend(user, { type: z.literal("User") }),
    z.object({ type: z.literal("Organization"), login }),
  ]),
});

export function githubAuthorizationUrl(state: string) {
  const { client_id, redirect_uri } = credentials("github");
  const params = new URLSearchParams({ client_id, redirect_uri, state });
  return `https://github.com/login/oauth/authorize?${params}`;
}

function githubError(error: unknown, fallback = "GitHub unavailable. Retry later."): never {
  ensure(error instanceof RequestError, fallback, 502);
  const headers = error.response?.headers;
  const limited =
    headers?.["retry-after"] ||
    headers?.["x-ratelimit-remaining"] === "0" ||
    /secondary rate limit/i.test(error.message);
  if (error.status === 429 || (error.status === 403 && limited))
    throw new HttpError("GitHub rate limit reached. Retry later.", 502);
  ensure([400, 401, 403, 404, 422].includes(error.status), fallback, 502);
  throw new ConvexError("GitHub denied the request. Check your permissions.");
}

function missingAccess(error: unknown) {
  if (error instanceof RequestError && error.status === 404) return null;
  return githubError(error);
}

async function selectInstallation(client: Octokit, id?: string) {
  const list = client.rest.apps.listInstallationsForAuthenticatedUser;
  let selected: z.infer<typeof installation> | undefined;
  const active = await client
    .paginate(list, { per_page: 100 }, ({ data }, done) => {
      const page = data.flatMap((app) => installation.safeParse(app).data ?? []);
      selected = page.find((app) => (id ? String(app.id) === id : app.account.type === "User"));
      if (selected) done();
      return page;
    })
    .catch(githubError);
  if (id || selected) return selected;
  ensure(active.length <= 1, "Select the organization from the GitHub installation link.");
  return active[0];
}

export async function verifyInstallation(
  code: string,
  userId: Id<"users">,
  id?: string,
): Promise<Connection> {
  const { client_id, client_secret, redirect_uri } = credentials("github");
  const authorize = createOAuthUserAuth({
    clientId: client_id,
    clientSecret: client_secret,
    redirectUrl: redirect_uri,
    clientType: "github-app",
    code,
    request: new GitHub().request,
  });
  const auth = await authorize().catch(githubError);
  const { token } = auth;
  ensure(token, "GitHub authorization failed. Please try again.");
  const client = new GitHub({ auth: token });
  const selected = await selectInstallation(client, id);
  ensure(selected, "Install the GitHub App on your account or an organization you own.");
  const { account } = selected;
  const owner = account.login;
  const installationId = String(selected.id);
  if (account.type === "User") {
    const { data } = await client.rest.users.getAuthenticated().catch(githubError);
    const matches = data?.id === account.id && data.login === owner;
    ensure(matches, "Connect the GitHub account that owns this installation.");
    // GitHub forbids POST /user/repos with installation tokens; keep the encrypted user token for personal accounts.
    const scope = `github:${account.id}`;
    const sealedUserToken = await sealSecret(userId, scope, token);
    const refresh = "refreshToken" in auth && typeof auth.refreshToken === "string" ? auth.refreshToken : null;
    const sealedRefreshToken = refresh ? await sealSecret(userId, scope, refresh) : undefined;
    return {
      owner,
      installationId,
      member: { id: account.id, login: owner },
      sealedUserToken,
      sealedRefreshToken,
    };
  }
  const { orgs } = client.rest;
  const { data } = await orgs.getMembershipForAuthenticatedUser({ org: owner }).catch(githubError);
  const member = membership.safeParse(data).data?.user;
  ensure(member, "Connect GitHub with an organization owner account.");
  return { owner, installationId, member };
}

async function refreshUserToken(refreshToken: string) {
  const { client_id, client_secret } = credentials("github");
  const body = new URLSearchParams({
    client_id,
    client_secret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body,
    redirect: "error",
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
  } | null;
  if (!data?.access_token) return null;
  return { token: data.access_token, refreshToken: data.refresh_token };
}

async function resolvePersonalToken(
  userId: Id<"users">,
  connection: Connection,
  saveTokens?: (tokens: { sealedUserToken: string; sealedRefreshToken?: string }) => Promise<void>,
) {
  if (!connection.sealedUserToken) return null;
  const scope = `github:${connection.member.id}`;
  let token = await unsealSecret(userId, scope, connection.sealedUserToken);
  if (!token) return null;
  const check = async (candidate: string) => {
    const client = new GitHub({ auth: candidate });
    try {
      const { data } = await client.rest.users.getAuthenticated();
      return data?.id === connection.member.id && data.login === connection.owner;
    } catch (error) {
      if (error instanceof RequestError && (error.status === 401 || error.status === 403)) return false;
      return githubError(error);
    }
  };
  if (await check(token)) return token;
  if (!connection.sealedRefreshToken) return null;
  const refresh = await unsealSecret(userId, scope, connection.sealedRefreshToken);
  if (!refresh) return null;
  const rotated = await refreshUserToken(refresh);
  if (!rotated) return null;
  token = rotated.token;
  if (!(await check(token))) return null;
  if (saveTokens) {
    const sealedUserToken = await sealSecret(userId, scope, rotated.token);
    const sealedRefreshToken = rotated.refreshToken
      ? await sealSecret(userId, scope, rotated.refreshToken)
      : undefined;
    await saveTokens({ sealedUserToken, sealedRefreshToken });
  }
  return token;
}

async function verifyPersonalToken(
  userId: Id<"users">,
  connection: Connection,
  saveTokens?: (tokens: { sealedUserToken: string; sealedRefreshToken?: string }) => Promise<void>,
) {
  const token = await resolvePersonalToken(userId, connection, saveTokens);
  return token ? new GitHub({ auth: token }) : null;
}

const repoPermissions = {
  User: { administration: "write", secrets: "write" },
  Organization: { administration: "write", members: "read", secrets: "write" },
} as const;

async function verifiedInstallation(connection: Connection) {
  const { installationId, owner, member } = connection;
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  ensure(appId && key, "GitHub App credentials are missing.", 503);
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  const sign = createAppAuth({ appId, privateKey });
  const jwt = await sign({ type: "app" }).catch(() => null);
  ensure(jwt, "Invalid GitHub App private key.", 503);
  const { apps } = new GitHub({ auth: jwt.token }).rest;
  const installation_id = Number(installationId);
  const result = await apps.getInstallation({ installation_id }).catch(missingAccess);
  const current = installation.safeParse(result?.data).data;
  if (!current || String(current.id) !== installationId || current.account.login !== owner) return null;
  const { account } = current;
  const personal = account.type === "User";
  if (personal && (account.id !== member.id || owner !== member.login)) return null;
  return { apps, installation_id, account, personal };
}

export async function resolveGithubToken(
  userId: Id<"users">,
  connection: Connection,
  saveTokens?: (tokens: { sealedUserToken: string; sealedRefreshToken?: string }) => Promise<void>,
) {
  if (connection.sealedUserToken) return resolvePersonalToken(userId, connection, saveTokens);
  const verified = await verifiedInstallation(connection);
  if (!verified) return null;
  const { apps, installation_id, personal } = verified;
  const access = await apps.createInstallationAccessToken({ installation_id }).catch(missingAccess);
  const token = access?.data?.token;
  if (!token) return null;
  if (personal) return token;
  const client = new GitHub({ auth: token });
  const admin = await client.rest.orgs
    .getMembershipForUser({ org: connection.owner, username: connection.member.login })
    .catch(missingAccess);
  return membership.safeParse(admin?.data).data?.user.id === connection.member.id ? token : null;
}

export async function checkGithub(
  userId: Id<"users">,
  connection: Connection,
  saveTokens?: (tokens: { sealedUserToken: string; sealedRefreshToken?: string }) => Promise<void>,
) {
  const { owner, member } = connection;
  const verified = await verifiedInstallation(connection);
  if (!verified) return null;
  const { apps, installation_id, account, personal } = verified;

  const permissions = repoPermissions[account.type];
  const approval = personal
    ? "Approve repository administration (write) and secrets (write) in the GitHub App."
    : `Ask an owner of ${owner} to approve repository administration (write), secrets (write) and organization members (read).`;
  const access = await apps.createInstallationAccessToken({ installation_id, permissions }).catch((error) => {
    ensure(!(error instanceof RequestError) || error.status !== 422, approval);
    return missingAccess(error);
  });
  if (!access) return null;
  ensure(access.data?.token, "GitHub did not grant repository access.");
  const client = new GitHub({ auth: access.data.token });
  if (personal) {
    const userClient = await verifyPersonalToken(userId, connection, saveTokens);
    if (!userClient) return null;
    return {
      createRepo: (slug: string) => createRepo(userClient, owner, true, slug),
      deleteRepo: (repo: string, repositoryId: number) => deleteRepo(client, owner, repo, repositoryId),
      getRepoPublicKey: (repo: string) => getRepoPublicKey(client, owner, repo),
      putRepoSecret: (repo: string, name: string, encryptedValue: string, keyId: string) =>
        putRepoSecret(client, owner, repo, name, encryptedValue, keyId),
    };
  }
  const admin = await client.rest.orgs
    .getMembershipForUser({ org: owner, username: member.login })
    .catch(missingAccess);
  return membership.safeParse(admin?.data).data?.user.id === member.id
    ? {
        createRepo: (slug: string) => createRepo(client, owner, false, slug),
        deleteRepo: (repo: string, repositoryId: number) => deleteRepo(client, owner, repo, repositoryId),
        getRepoPublicKey: (repo: string) => getRepoPublicKey(client, owner, repo),
        putRepoSecret: (repo: string, name: string, encryptedValue: string, keyId: string) =>
          putRepoSecret(client, owner, repo, name, encryptedValue, keyId),
      }
    : null;
}

const nameConflict = z.union([
  z.object({ field: z.literal("name"), code: z.literal("already_exists") }),
  z.object({ field: z.literal("name"), message: z.string().check(z.regex(/name already exists/i)) }),
]);
const validationError = z.object({ errors: z.array(z.unknown()) });

async function createRepo(client: Octokit, owner: string, personal: boolean, name: string) {
  const options = { name, private: true };
  const { createForAuthenticatedUser, createInOrg } = client.rest.repos;
  const request = personal ? createForAuthenticatedUser(options) : createInOrg({ org: owner, ...options });
  const warning = `Check GitHub for ${owner}/${name} before retrying. Repository creation could not be confirmed.`;
  const response = await request.catch((error) => {
    const errors = validationError.safeParse(error?.response?.data).data?.errors;
    if (error?.status === 422 && errors?.some((item) => nameConflict.safeParse(item).success)) return null;
    return githubError(error, warning);
  });
  if (!response) return null;
  const { data: repo, status } = response;
  ensure(status === 201 && repo?.private && repo.name === name, warning, 502);
  const id = positiveId.safeParse(repo.id).data;
  ensure(id && repo.owner?.login === owner, warning, 502);
  return id;
}

const repoDetails = z.object({
  id: positiveId,
  name: login,
  owner: z.object({ login }),
});

async function deleteRepo(client: Octokit, owner: string, repo: string, repositoryId: number) {
  const lookup = await client
    .request("GET /repositories/{repository_id}", { repository_id: repositoryId })
    .catch((error) => {
      if (error instanceof RequestError && error.status === 404) return null;
      return githubError(error, `Could not look up GitHub repository ${owner}/${repo}.`);
    });
  if (!lookup) return false;
  const parsed = repoDetails.safeParse(lookup.data).data;
  ensure(parsed && parsed.id === repositoryId, `Could not verify GitHub repository ${owner}/${repo}.`, 502);
  ensure(
    parsed.owner.login.toLowerCase() === owner.toLowerCase(),
    `GitHub repository ${owner}/${repo} is now owned by ${parsed.owner.login} and cannot be deleted.`,
  );
  return client.rest.repos
    .delete({ owner: parsed.owner.login, repo: parsed.name })
    .then(() => true)
    .catch((error) => {
      if (error instanceof RequestError && error.status === 404) return false;
      return githubError(error, `Could not delete GitHub repository ${parsed.owner.login}/${parsed.name}.`);
    });
}

const publicKeySchema = z.object({
  key_id: z.string().check(z.minLength(1)),
  key: z.string().check(z.minLength(1)),
});

async function getRepoPublicKey(client: Octokit, owner: string, repo: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { data } = await client.rest.actions.getRepoPublicKey({ owner, repo });
      const parsed = publicKeySchema.safeParse(data).data;
      ensure(parsed, "GitHub did not return a repository Actions public key.", 502);
      return parsed;
    } catch (error) {
      if (attempt < 2 && error instanceof RequestError && error.status === 404) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        continue;
      }
      return githubError(error, "Could not fetch GitHub Actions public key.");
    }
  }
  throw new ConvexError("Could not fetch GitHub Actions public key.");
}

async function putRepoSecret(
  client: Octokit,
  owner: string,
  repo: string,
  secret_name: string,
  encrypted_value: string,
  key_id: string,
) {
  await client.rest.actions
    .createOrUpdateRepoSecret({ owner, repo, secret_name, encrypted_value, key_id })
    .catch((error) => githubError(error, `Could not save GitHub Actions secret ${secret_name}.`));
}
