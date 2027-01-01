import { createAppAuth, createOAuthUserAuth } from "@octokit/auth-app";
import { ConvexError } from "convex/values";
import { Octokit, RequestError } from "octokit";
import { z } from "zod/mini";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import {
  base64ToBytes,
  credentials,
  ensure,
  HttpError,
  positiveId,
  sealSecret,
  unsealSecret,
} from "./core";
import { postOAuthToken } from "./oauth";

export type SecretChange = { name: string; value: string | null };
export type GithubErrorCode = "github_auth_revoked" | "github_permission_denied" | "github_error";
export type EligibleInstallation = { id: string; owner: string; type: "User" | "Organization" };
export type CreateGithubRepoResult =
  | { ok: true; repositoryId: number }
  | { ok: false; kind: "slug_taken" }
  | { ok: false; kind: "failed"; errorCode: GithubErrorCode; message: string };
export type VerifyGithubAccessResult =
  | { ok: true; personal: boolean; repositorySelection?: "all" | "selected"; repoClient: Octokit }
  | { ok: false; kind: "failed"; errorCode: GithubErrorCode; message: string };

type GithubConnection = NonNullable<Doc<"connections">["github"]>;
type SaveTokens = (tokens: { userToken: string; refreshToken?: string }) => Promise<void>;
type FailRes = { ok: false; kind: "failed"; errorCode: GithubErrorCode; message: string };

const GitHub = Octokit.defaults({
  userAgent: GITHUB_APP_NAME,
  request: { redirect: "error" },
  retry: { enabled: false },
  throttle: { enabled: false },
});
const login = z.string().check(z.minLength(1)),
  user = z.object({ id: positiveId, login }),
  membership = z.object({ state: z.literal("active"), role: z.literal("admin"), user });
const installation = z.object({
  id: positiveId,
  app_slug: z.literal(GITHUB_APP_NAME),
  suspended_at: z.optional(z.null()),
  repository_selection: z.optional(z.enum(["all", "selected"])),
  account: z.union([
    z.extend(user, { type: z.literal("User") }),
    z.object({ type: z.literal("Organization"), login }),
  ]),
});
const repoPermissions = {
  User: { administration: "write", secrets: "write" },
  Organization: { administration: "write", members: "read", secrets: "write" },
} as const;
const fail = (errorCode: GithubErrorCode, message: string): FailRes => ({
  ok: false,
  kind: "failed",
  errorCode,
  message,
});

export const githubAuthorizationUrl = (state: string) => {
  const { client_id, redirect_uri } = credentials("github");
  return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, state })}`;
};
export const githubInstallationUrl = (state: string) =>
  `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?${new URLSearchParams({ state })}`;
export const githubConnectionKey = (c: Doc<"connections">["github"]) =>
  c ? `${c.installationId}:${c.owner}:${c.member.id}:${c.member.login}` : undefined;
export const githubFlowUrls = (state: string) => ({
  url: githubAuthorizationUrl(state),
  fallbackUrl: githubInstallationUrl(state),
});
export const appGithub = (app: Doc<"apps">) =>
  "github" in app.state ? app.state.github : undefined;
export const appGithubOwner = (app: Pick<Doc<"apps">, "state">) =>
  "githubOwner" in app.state ? app.state.githubOwner : app.state.github.owner;
export function resolveGithubInstallationId(
  gh: { owner: string; installationId: string },
  account: Pick<Doc<"connections">, "github"> | null | undefined,
): string;
export function resolveGithubInstallationId(
  gh: { owner: string; installationId?: string } | null | undefined,
  account: Pick<Doc<"connections">, "github"> | null | undefined,
): string | undefined;
export function resolveGithubInstallationId(
  gh: { owner: string; installationId?: string } | null | undefined,
  account: Pick<Doc<"connections">, "github"> | null | undefined,
): string | undefined {
  return (
    (gh && account?.github?.owner.toLowerCase() === gh.owner.toLowerCase()
      ? account.github.installationId
      : undefined) || gh?.installationId
  );
}
export const githubRepoMarker = (appId: Id<"apps">) => `Managed by Disposabl [app:${appId}]`;

const isRateLimited = (err: RequestError) =>
  err.status === 429 ||
  (err.status === 403 &&
    Boolean(
      err.response?.headers?.["retry-after"] ||
      err.response?.headers?.["x-ratelimit-remaining"] === "0" ||
      /secondary rate limit/i.test(err.message),
    ));

function formatGithubMessage(err: RequestError): string {
  const data = err.response?.data as
    | { message?: string; errors?: Array<{ field?: string; code?: string; message?: string }> }
    | undefined;
  const base = data?.message?.trim() || err.message || `HTTP ${err.status}`;
  const details = data?.errors
    ?.map((e) => e.message?.trim() || [e.field, e.code].filter(Boolean).join(": "))
    .filter(Boolean)
    .join("; ");
  return details ? `${base} (${details})` : base;
}

function githubError(error: unknown, fallback = "GitHub unavailable. Retry later."): never {
  ensure(error instanceof RequestError, fallback, 502);
  if (isRateLimited(error)) throw new HttpError("GitHub rate limit reached. Retry later.", 502);
  ensure([400, 401, 403, 404, 422].includes(error.status), fallback, 502);
  throw new ConvexError("GitHub denied the request. Check your permissions.");
}

const missing = (e: unknown) =>
  e instanceof RequestError && e.status === 404 ? null : githubError(e);
const deniedOrMissing = (e: unknown) =>
  e instanceof RequestError && (e.status === 403 || e.status === 404) ? null : githubError(e);

function mapGithubFailure(err: unknown, context: string): FailRes {
  if (!(err instanceof RequestError))
    throw new HttpError(`GitHub unavailable while ${context}.`, 502);
  const detail = formatGithubMessage(err);
  if (isRateLimited(err) || err.status >= 500)
    throw new HttpError(
      `GitHub rate limit or outage while ${context} (HTTP ${err.status}): ${detail}`,
      502,
    );
  if (err.status === 401)
    return fail(
      "github_auth_revoked",
      `GitHub authorization expired (${detail}). Reconnect GitHub via connections/startFlow.`,
    );
  if (err.status === 403)
    return fail(
      "github_permission_denied",
      `GitHub denied ${context}: ${detail}. Verify GitHub App permissions or organization settings.`,
    );
  return fail("github_error", `GitHub rejected ${context} (HTTP ${err.status}): ${detail}`);
}

async function exchangeGithubCode(code: string) {
  const {
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUrl,
  } = credentials("github");
  const auth = await createOAuthUserAuth({
    clientId,
    clientSecret,
    redirectUrl,
    clientType: "github-app",
    code,
    request: new GitHub().request,
  })().catch(githubError);
  ensure(auth.token, "GitHub authorization failed. Please try again.");
  return auth;
}

export async function listEligibleInstallations(code: string): Promise<EligibleInstallation[]> {
  const auth = await exchangeGithubCode(code),
    client = new GitHub({ auth: auth.token });
  const active = await client
    .paginate(
      client.rest.apps.listInstallationsForAuthenticatedUser,
      { per_page: 100 },
      ({ data }) => data.flatMap((a) => installation.safeParse(a).data ?? []),
    )
    .catch(githubError);
  if (!active.length) return [];
  const authedUser = active.some((a) => a.account.type === "User")
    ? (await client.rest.users.getAuthenticated().catch(githubError)).data
    : null;
  const checked = await Promise.all(
    active.map(async (item): Promise<EligibleInstallation | null> => {
      if (item.account.type === "User")
        return authedUser?.id === item.account.id && authedUser.login === item.account.login
          ? { id: String(item.id), owner: item.account.login, type: "User" }
          : null;
      return membership.safeParse(
        (
          await client.rest.orgs
            .getMembershipForAuthenticatedUser({ org: item.account.login })
            .catch(deniedOrMissing)
        )?.data,
      ).success
        ? { id: String(item.id), owner: item.account.login, type: "Organization" }
        : null;
    }),
  );
  return checked
    .filter((x): x is EligibleInstallation => x !== null)
    .sort((a, b) =>
      a.type === b.type
        ? a.owner.toLowerCase().localeCompare(b.owner.toLowerCase())
        : a.type === "User"
          ? -1
          : 1,
    );
}

export async function verifyInstallation(
  code: string,
  userId: Id<"users">,
  id?: string,
): Promise<GithubConnection> {
  const auth = await exchangeGithubCode(code),
    client = new GitHub({ auth: auth.token });
  let selected: z.infer<typeof installation> | undefined;
  const active = await client
    .paginate(
      client.rest.apps.listInstallationsForAuthenticatedUser,
      { per_page: 100 },
      ({ data }, done) => {
        const page = data.flatMap((a) => installation.safeParse(a).data ?? []);
        selected = page.find((a) => (id ? String(a.id) === id : a.account.type === "User"));
        if (selected) done();
        return page;
      },
    )
    .catch(githubError);
  const picked =
    id || selected
      ? selected
      : (ensure(active.length <= 1, "Select the organization from the GitHub installation link."),
        active[0]);
  ensure(picked, "Install the GitHub App on your account or an organization you own.");
  const { account } = picked,
    owner = account.login,
    installationId = String(picked.id);
  if (account.type === "User") {
    const { data } = await client.rest.users.getAuthenticated().catch(githubError);
    ensure(
      data?.id === account.id && data.login === owner,
      "Connect the GitHub account that owns this installation.",
    );
    const scope = `github:${account.id}`,
      refresh =
        "refreshToken" in auth && typeof auth.refreshToken === "string" ? auth.refreshToken : null;
    return {
      owner,
      installationId,
      member: { id: account.id, login: owner },
      userToken: await sealSecret(userId, scope, auth.token),
      ...(refresh && { refreshToken: await sealSecret(userId, scope, refresh) }),
    };
  }
  const member = membership.safeParse(
    (await client.rest.orgs.getMembershipForAuthenticatedUser({ org: owner }).catch(githubError))
      .data,
  ).data?.user;
  ensure(member, "Connect GitHub with an organization owner account.");
  return { owner, installationId, member };
}

async function resolvePersonalToken(
  userId: Id<"users">,
  conn: GithubConnection,
  saveTokens?: SaveTokens,
): Promise<string | null> {
  if (!conn.userToken) return null;
  const scope = `github:${conn.member.id}`;
  const valid = async (t: string) => {
    try {
      const { data } = await new GitHub({ auth: t }).rest.users.getAuthenticated();
      return data?.id === conn.member.id && data.login === conn.owner;
    } catch (e) {
      if (e instanceof RequestError && !isRateLimited(e) && (e.status === 401 || e.status === 403))
        return false;
      throw new HttpError(
        e instanceof RequestError
          ? `GitHub user verification failed (HTTP ${e.status}): ${formatGithubMessage(e)}`
          : "GitHub user verification unavailable.",
        502,
      );
    }
  };
  const current = await unsealSecret(userId, scope, conn.userToken);
  if (current && (await valid(current))) return current;
  const refresh = conn.refreshToken ? await unsealSecret(userId, scope, conn.refreshToken) : null;
  if (!refresh) return null;
  const { client_id, client_secret } = credentials("github");
  const tokens = await postOAuthToken({
    url: "https://github.com/login/oauth/access_token",
    body: new URLSearchParams({
      client_id,
      client_secret,
      grant_type: "refresh_token",
      refresh_token: refresh,
    }),
    providerLabel: "GitHub",
  });
  if (!tokens || !(await valid(tokens.accessToken))) return null;
  if (saveTokens)
    await saveTokens({
      userToken: await sealSecret(userId, scope, tokens.accessToken),
      ...(tokens.refreshToken && {
        refreshToken: await sealSecret(userId, scope, tokens.refreshToken),
      }),
    });
  return tokens.accessToken;
}

async function createGithubAppAppsClient() {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  ensure(appId && key, "GitHub App credentials are missing.", 503);
  const jwt = await createAppAuth({
    appId,
    privateKey: `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`,
  })({ type: "app" }).catch(() => null);
  ensure(jwt, "Invalid GitHub App private key.", 503);
  return new GitHub({ auth: jwt.token }).rest.apps;
}

const matchesInstallationOwner = (inst: z.infer<typeof installation>, conn: GithubConnection) =>
  String(inst.id) === conn.installationId &&
  inst.account.login === conn.owner &&
  (inst.account.type !== "User" ||
    (inst.account.id === conn.member.id && conn.owner === conn.member.login));

export async function resolveGithubToken(
  userId: Id<"users">,
  conn: GithubConnection,
  saveTokens?: SaveTokens,
): Promise<string | null> {
  if (conn.userToken) return resolvePersonalToken(userId, conn, saveTokens);
  const apps = await createGithubAppAppsClient(),
    installation_id = Number(conn.installationId);
  const current = installation.safeParse(
    (await apps.getInstallation({ installation_id }).catch(missing))?.data,
  ).data;
  if (!current || !matchesInstallationOwner(current, conn)) return null;
  const token =
    (await apps.createInstallationAccessToken({ installation_id }).catch(missing))?.data?.token ??
    null;
  if (!token || current.account.type === "User") return token;
  const member = membership.safeParse(
    (
      await new GitHub({ auth: token }).rest.orgs
        .getMembershipForUser({ org: conn.owner, username: conn.member.login })
        .catch(missing)
    )?.data,
  ).data;
  return member?.user.id === conn.member.id ? token : null;
}

async function resolveGithubRepoAccess(
  userId: Id<"users">,
  conn: GithubConnection,
  saveTokens: SaveTokens,
): Promise<
  | {
      ok: true;
      personal: boolean;
      repositorySelection?: "all" | "selected";
      installClient: Octokit;
      repoClient: Octokit;
      personalToken: string | null;
    }
  | FailRes
> {
  const apps = await createGithubAppAppsClient(),
    installation_id = Number(conn.installationId);
  let instData: unknown;
  try {
    instData = (await apps.getInstallation({ installation_id })).data;
  } catch (err) {
    return err instanceof RequestError && err.status === 404
      ? fail(
          "github_auth_revoked",
          `GitHub App installation for ${conn.owner} was removed or suspended. Reconnect GitHub via connections/startFlow.`,
        )
      : mapGithubFailure(err, "checking GitHub installation");
  }
  const current = installation.safeParse(instData).data;
  if (
    !current ||
    String(current.id) !== conn.installationId ||
    current.account.login !== conn.owner
  )
    return fail(
      "github_auth_revoked",
      `GitHub App installation for ${conn.owner} is no longer active. Reconnect GitHub via connections/startFlow.`,
    );
  const personal = current.account.type === "User";
  if (
    current.account.type === "User" &&
    (current.account.id !== conn.member.id || conn.owner !== conn.member.login)
  )
    return fail(
      "github_auth_revoked",
      `GitHub account ${conn.owner} no longer matches installation owner. Reconnect GitHub via connections/startFlow.`,
    );

  let installToken: string | undefined;
  try {
    installToken = (
      await apps.createInstallationAccessToken({
        installation_id,
        permissions: repoPermissions[current.account.type],
      })
    ).data?.token;
  } catch (err) {
    if (err instanceof RequestError && err.status === 422) {
      return fail(
        "github_permission_denied",
        personal
          ? "Approve repository administration (write) and secrets (write) permissions on the GitHub App, then retry."
          : `Ask an owner of ${conn.owner} to approve repository administration (write), secrets (write), and organization members (read) on the GitHub App, then retry.`,
      );
    }
    return mapGithubFailure(err, "minting GitHub installation token");
  }
  if (!installToken) throw new HttpError("GitHub did not issue an installation access token.", 502);

  const installClient = new GitHub({ auth: installToken });
  if (personal) {
    const personalToken = await resolvePersonalToken(userId, conn, saveTokens);
    return personalToken
      ? {
          ok: true,
          personal,
          repositorySelection: current.repository_selection,
          installClient,
          repoClient: new GitHub({ auth: personalToken }),
          personalToken,
        }
      : fail(
          "github_auth_revoked",
          `GitHub user authorization for ${conn.owner} expired. Reconnect GitHub via connections/startFlow.`,
        );
  }
  try {
    const m = await installClient.rest.orgs.getMembershipForUser({
      org: conn.owner,
      username: conn.member.login,
    });
    if (membership.safeParse(m.data).data?.user.id !== conn.member.id)
      return fail(
        "github_permission_denied",
        `GitHub user ${conn.member.login} is no longer an active admin of organization ${conn.owner}. Reconnect GitHub via connections/startFlow.`,
      );
  } catch (err) {
    if (
      err instanceof RequestError &&
      !isRateLimited(err) &&
      (err.status === 403 || err.status === 404)
    )
      return fail(
        "github_permission_denied",
        `GitHub user ${conn.member.login} does not have admin membership in ${conn.owner}. Reconnect GitHub via connections/startFlow.`,
      );
    return mapGithubFailure(err, `verifying admin membership in ${conn.owner}`);
  }
  return {
    ok: true,
    personal,
    repositorySelection: current.repository_selection,
    installClient,
    repoClient: installClient,
    personalToken: null,
  };
}

export async function verifyGithubAccess(
  userId: Id<"users">,
  conn: GithubConnection,
  saveTokens: SaveTokens,
): Promise<VerifyGithubAccessResult> {
  const res = await resolveGithubRepoAccess(userId, conn, saveTokens);
  return res.ok
    ? {
        ok: true,
        personal: res.personal,
        repositorySelection: res.repositorySelection,
        repoClient: res.repoClient,
      }
    : res;
}

export async function verifyGithubBranchDeleted(
  installationId: number,
  owner: string,
  repo: string,
  branch: string,
): Promise<{ deleted: true; checkedAt: number } | { deleted: false }> {
  const apps = await createGithubAppAppsClient();
  let token: string | undefined;
  try {
    token = (
      await apps.createInstallationAccessToken({
        installation_id: installationId,
        permissions: { contents: "read" },
      })
    ).data?.token;
  } catch (err) {
    if (
      err instanceof RequestError &&
      !isRateLimited(err) &&
      [401, 403, 404, 422].includes(err.status)
    )
      return { deleted: false };
    throw new HttpError(
      err instanceof RequestError
        ? `GitHub token failed (HTTP ${err.status}): ${formatGithubMessage(err)}`
        : "GitHub token unavailable.",
      502,
    );
  }
  if (!token) throw new HttpError("GitHub did not grant contents read access.", 502);
  try {
    await new GitHub({ auth: token }).rest.repos.getBranch({ owner, repo, branch });
    return { deleted: false };
  } catch (err) {
    if (err instanceof RequestError) {
      if (err.status === 404) {
        if (
          (err.response?.data as { message?: unknown } | undefined)?.message !== "Branch not found"
        )
          return { deleted: false };
        const parsed =
          typeof err.response?.headers?.date === "string"
            ? Date.parse(err.response.headers.date)
            : NaN;
        return { deleted: true, checkedAt: Number.isFinite(parsed) ? parsed : Date.now() };
      }
      if (!isRateLimited(err) && [401, 403, 422].includes(err.status)) return { deleted: false };
      throw new HttpError(
        `GitHub branch check failed (HTTP ${err.status}): ${formatGithubMessage(err)}`,
        502,
      );
    }
    throw new HttpError("GitHub branch check unavailable.", 502);
  }
}

export async function checkGithubRepoExists(
  repoClient: Octokit,
  owner: string,
  repo: string,
  reliableNotFound: boolean,
): Promise<boolean | undefined> {
  try {
    await repoClient.rest.repos.get({ owner, repo });
    return true;
  } catch (err) {
    return err instanceof RequestError && err.status === 404
      ? reliableNotFound
        ? false
        : undefined
      : undefined;
  }
}

export async function createGithubRepo(
  userId: Id<"users">,
  conn: GithubConnection,
  slug: string,
  saveTokens: SaveTokens,
  recovery: { appId: Id<"apps">; excludeRepositoryIds: ReadonlySet<number> },
): Promise<CreateGithubRepoResult> {
  const verified = await verifyGithubAccess(userId, conn, saveTokens);
  if (!verified.ok) return verified;
  const { personal, repoClient } = verified,
    description = githubRepoMarker(recovery.appId);
  try {
    const res = personal
      ? await repoClient.rest.repos.createForAuthenticatedUser({
          name: slug,
          private: true,
          description,
        })
      : await repoClient.rest.repos.createInOrg({
          org: conn.owner,
          name: slug,
          private: true,
          description,
        });
    const repositoryId = positiveId.safeParse(res.data.id).data;
    if (
      res.status !== 201 ||
      !res.data.private ||
      res.data.name !== slug ||
      !repositoryId ||
      res.data.owner?.login !== conn.owner
    )
      throw new HttpError(`Unexpected GitHub repository response for ${conn.owner}/${slug}.`, 502);
    return { ok: true, repositoryId };
  } catch (err) {
    const errs =
      err instanceof RequestError && err.status === 422
        ? (
            err.response?.data as
              { errors?: Array<{ field?: string; code?: string; message?: string }> } | undefined
          )?.errors
        : undefined;
    if (
      errs?.some(
        (x) =>
          x.field === "name" &&
          (x.code === "already_exists" || /name already exists/i.test(x.message ?? "")),
      )
    ) {
      try {
        const { data: ex } = await repoClient.rest.repos.get({ owner: conn.owner, repo: slug }),
          exId = positiveId.safeParse(ex.id).data;
        if (
          exId &&
          !recovery.excludeRepositoryIds.has(exId) &&
          ex.private === true &&
          ex.name === slug &&
          ex.owner?.login === conn.owner &&
          ex.description === description
        )
          return { ok: true, repositoryId: exId };
      } catch (getErr) {
        if (!(getErr instanceof RequestError) || isRateLimited(getErr) || getErr.status >= 500)
          return mapGithubFailure(getErr, `inspecting existing repository ${conn.owner}/${slug}`);
      }
      return { ok: false, kind: "slug_taken" };
    }
    return mapGithubFailure(err, `creating repository ${conn.owner}/${slug}`);
  }
}

export async function deleteGithubRepo(
  userId: Id<"users">,
  conn: GithubConnection,
  repoName: string,
  repositoryId: number,
  saveTokens: SaveTokens,
  hooks?: { beforeDelete?: () => Promise<void>; onAmbiguous?: () => Promise<void> },
): Promise<boolean> {
  const access = await resolveGithubRepoAccess(userId, conn, saveTokens);
  if (!access.ok) throw new ConvexError(`[${access.errorCode}] ${access.message}`);
  const { installClient, personalToken, repositorySelection } = access;
  function throwMapped(err: unknown, context: string): never {
    const m = mapGithubFailure(err, context);
    throw new ConvexError(`[${m.errorCode}] ${m.message}`);
  }
  const verifyAbsentOrThrow = async (): Promise<false> => {
    if (personalToken) {
      try {
        await new GitHub({ auth: personalToken }).request("GET /repositories/{repository_id}", {
          repository_id: repositoryId,
        });
      } catch (e) {
        if (e instanceof RequestError && e.status === 404) return false;
        throwMapped(e, `verifying deletion of ${conn.owner}/${repoName}`);
      }
      throw new ConvexError(
        `GitHub App installation for ${conn.owner} no longer has access to ${conn.owner}/${repoName}. Re-grant access in GitHub App settings or reconnect via connections/startFlow, then retry delete.`,
      );
    }
    if (repositorySelection === "all") return false;
    throw new ConvexError(
      `GitHub App installation for ${conn.owner} cannot access ${conn.owner}/${repoName} under selected-repositories scope. Re-grant access to the repository in GitHub App settings or reconnect via connections/startFlow, then retry delete.`,
    );
  };

  let lookup: { id?: number; name?: string; owner?: { login?: string } } | null;
  try {
    lookup = (
      await installClient.request("GET /repositories/{repository_id}", {
        repository_id: repositoryId,
      })
    ).data as typeof lookup;
  } catch (err) {
    if (err instanceof RequestError && err.status === 404) return verifyAbsentOrThrow();
    throwMapped(err, `looking up repository ${conn.owner}/${repoName}`);
  }
  if (!lookup?.id || lookup.id !== repositoryId || !lookup.name || !lookup.owner?.login)
    throw new HttpError(`Could not verify GitHub repository ${conn.owner}/${repoName}.`, 502);
  ensure(
    lookup.owner.login.toLowerCase() === conn.owner.toLowerCase(),
    `${conn.owner}/${repoName} is now owned by ${lookup.owner.login}.`,
  );

  await hooks?.beforeDelete?.();
  try {
    await installClient.rest.repos.delete({ owner: lookup.owner.login, repo: lookup.name });
    return true;
  } catch (err) {
    if (err instanceof RequestError && err.status === 404) {
      try {
        return await verifyAbsentOrThrow();
      } catch (ve) {
        await hooks?.onAmbiguous?.();
        throw ve;
      }
    }
    if (!(err instanceof RequestError) || isRateLimited(err) || err.status >= 500)
      await hooks?.onAmbiguous?.();
    throwMapped(err, `deleting repository ${lookup.owner.login}/${lookup.name}`);
  }
}

async function githubRepoSecretsClient(owner: string, installationId: string) {
  const apps = await createGithubAppAppsClient(),
    installation_id = Number(installationId);
  ensure(
    Number.isSafeInteger(installation_id) && installation_id > 0,
    "Invalid GitHub App installation.",
    400,
  );
  const current = installation.safeParse(
    (await apps.getInstallation({ installation_id }).catch(missing))?.data,
  ).data;
  ensure(
    current && current.account.login.toLowerCase() === owner.toLowerCase(),
    `GitHub App installation for ${owner} is unavailable.`,
  );
  const token = (
    await apps
      .createInstallationAccessToken({ installation_id, permissions: { secrets: "write" } })
      .catch((e) => githubError(e, `Approve Actions secrets (write) permission on ${owner}.`))
  ).data?.token;
  ensure(token, "GitHub did not grant Actions secrets access.");
  const client = new GitHub({ auth: token });
  return {
    getRepoPublicKey: async (repo: string) => {
      for (let i = 0; i < 3; i++) {
        try {
          const { data } = await client.rest.actions.getRepoPublicKey({ owner, repo });
          ensure(data.key_id && data.key, "Missing GitHub Actions public key.", 502);
          return { key_id: data.key_id, key: data.key };
        } catch (e) {
          if (i < 2 && e instanceof RequestError && e.status === 404) {
            await new Promise((r) => setTimeout(r, 400 * (i + 1)));
            continue;
          }
          return githubError(e, "Could not fetch GitHub Actions public key.");
        }
      }
      throw new ConvexError("Could not fetch GitHub Actions public key.");
    },
    putRepoSecret: (repo: string, secret_name: string, encrypted_value: string, key_id: string) =>
      client.rest.actions
        .createOrUpdateRepoSecret({ owner, repo, secret_name, encrypted_value, key_id })
        .catch((e) => githubError(e, `Could not save secret ${secret_name}.`)),
    deleteRepoSecret: (repo: string, secret_name: string) =>
      client.rest.actions
        .deleteRepoSecret({ owner, repo, secret_name })
        .catch((e) =>
          e instanceof RequestError && e.status === 404
            ? null
            : githubError(e, `Could not delete secret ${secret_name}.`),
        ),
  };
}

export async function readGithubDisposablManifest(
  installationId: string,
  owner: string,
  repo: string,
): Promise<{ raw: string } | null> {
  const installation_id = Number(installationId);
  if (!Number.isSafeInteger(installation_id) || installation_id <= 0) return null;
  const apps = await createGithubAppAppsClient().catch(() => null);
  const token = apps
    ? (
        await apps
          .createInstallationAccessToken({ installation_id, permissions: { contents: "read" } })
          .catch(() => null)
      )?.data?.token
    : null;
  if (!token) return null;
  try {
    const { data } = await new GitHub({ auth: token }).rest.repos.getContent({
      owner,
      repo,
      path: "disposabl.json",
    });
    return !Array.isArray(data) && data.type === "file" && typeof data.content === "string"
      ? {
          raw: new TextDecoder().decode(base64ToBytes(data.content.replace(/\s+/g, ""))),
        }
      : null;
  } catch {
    return null;
  }
}

export async function syncGithubSecrets(
  ctx: ActionCtx,
  app: Doc<"apps">,
  account: Doc<"connections"> | null,
  changes: SecretChange[],
  opts?: { onSettled?: (succeeded: ReadonlySet<string>) => Promise<void> },
): Promise<string[]> {
  if (!changes.length) return [];
  const ghInfo = appGithub(app);
  ensure(ghInfo, "App GitHub repository is not provisioned yet.", 400);
  const installationId = resolveGithubInstallationId(ghInfo, account);
  ensure(installationId, `Connect GitHub for ${ghInfo.owner} to sync GitHub secrets.`, 400);
  const gh = await githubRepoSecretsClient(ghInfo.owner, installationId);
  const puts = changes.flatMap((c) => (c.value === null ? [] : [{ name: c.name, value: c.value }])),
    dels = changes.flatMap((c) => (c.value === null ? [c.name] : [])).sort(),
    synced: string[] = [];
  let firstError: Error | null = null;
  const toError = (reason: unknown): Error =>
    reason instanceof Error ? reason : new Error(String(reason));
  if (puts.length) {
    const pk = await gh.getRepoPublicKey(ghInfo.repoName);
    const sealed: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
      internal.lib.secretsNode.sealGithubSecrets,
      { publicKey: pk.key, entries: puts },
    );
    const putResults = await Promise.allSettled(
      sealed.map((s) => gh.putRepoSecret(ghInfo.repoName, s.name, s.encryptedValue, pk.key_id)),
    );
    for (let i = 0; i < putResults.length; i++) {
      const r = putResults[i];
      if (r.status === "fulfilled") synced.push(sealed[i].name);
      else if (firstError === null) firstError = toError(r.reason);
    }
  }
  if (firstError === null && dels.length) {
    const delResults = await Promise.allSettled(
      dels.map((name) => gh.deleteRepoSecret(ghInfo.repoName, name)),
    );
    for (let i = 0; i < delResults.length; i++) {
      const r = delResults[i];
      if (r.status === "fulfilled") synced.push(dels[i]);
      else if (firstError === null) firstError = toError(r.reason);
    }
  }
  if (opts?.onSettled && synced.length) {
    if (firstError !== null) {
      await opts
        .onSettled(new Set(synced))
        .catch((err) => console.error("[github] onSettled failed after partial sync error:", err));
    } else {
      await opts.onSettled(new Set(synced));
    }
  }
  if (firstError !== null) throw firstError;
  return synced;
}
