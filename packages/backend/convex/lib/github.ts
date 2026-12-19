import { createAppAuth, createOAuthUserAuth } from "@octokit/auth-app";
import { ConvexError } from "convex/values";
import { Octokit, RequestError } from "octokit";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { credentials, ensure, HttpError, positiveId, sealSecret, unsealSecret } from "./core";

type Connection = NonNullable<Doc<"connections">["github"]>;
type SaveTokens = (tokens: { sealedUserToken: string; sealedRefreshToken?: string }) => Promise<void>;

const GitHub = Octokit.defaults({ userAgent: GITHUB_APP_NAME, request: { redirect: "error" }, retry: { enabled: false }, throttle: { enabled: false } });
const login = z.string().check(z.minLength(1)), user = z.object({ id: positiveId, login }), membership = z.object({ state: z.literal("active"), role: z.literal("admin"), user });
const installation = z.object({ id: positiveId, app_slug: z.literal(GITHUB_APP_NAME), suspended_at: z.optional(z.null()), account: z.union([z.extend(user, { type: z.literal("User") }), z.object({ type: z.literal("Organization"), login })]) });
const repoPermissions = { User: { administration: "write", secrets: "write" }, Organization: { administration: "write", members: "read", secrets: "write" } } as const;

export const githubAuthorizationUrl = (state: string) => { const { client_id, redirect_uri } = credentials("github"); return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, state })}`; };
export const githubInstallationUrl = (state: string) => `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?${new URLSearchParams({ state })}`;
export type EligibleInstallation = { id: string; owner: string; type: "User" | "Organization" };
function githubError(error: unknown, fallback = "GitHub unavailable. Retry later."): never {
  ensure(error instanceof RequestError, fallback, 502);
  const h = error.response?.headers;
  if (error.status === 429 || (error.status === 403 && (h?.["retry-after"] || h?.["x-ratelimit-remaining"] === "0" || /secondary rate limit/i.test(error.message)))) throw new HttpError("GitHub rate limit reached. Retry later.", 502);
  ensure([400, 401, 403, 404, 422].includes(error.status), fallback, 502);
  throw new ConvexError("GitHub denied the request. Check your permissions.");
}
const missing = (error: unknown) => (error instanceof RequestError && error.status === 404 ? null : githubError(error));
const deniedOrMissing = (error: unknown) => (error instanceof RequestError && (error.status === 403 || error.status === 404) ? null : githubError(error));
const isOrgAdmin = async (client: Octokit, conn: Connection) => membership.safeParse((await client.rest.orgs.getMembershipForUser({ org: conn.owner, username: conn.member.login }).catch(missing))?.data).data?.user.id === conn.member.id;

async function exchangeGithubCode(code: string) {
  const { client_id, client_secret, redirect_uri } = credentials("github");
  const auth = await createOAuthUserAuth({ clientId: client_id, clientSecret: client_secret, redirectUrl: redirect_uri, clientType: "github-app", code, request: new GitHub().request })().catch(githubError);
  ensure(auth.token, "GitHub authorization failed. Please try again.");
  return auth;
}

export async function listEligibleInstallations(code: string): Promise<EligibleInstallation[]> {
  const auth = await exchangeGithubCode(code);
  const client = new GitHub({ auth: auth.token });
  const active = await client
    .paginate(client.rest.apps.listInstallationsForAuthenticatedUser, { per_page: 100 }, ({ data }) =>
      data.flatMap((a) => installation.safeParse(a).data ?? []),
    )
    .catch(githubError);
  if (active.length === 0) return [];
  const authedUser = active.some((a) => a.account.type === "User")
    ? (await client.rest.users.getAuthenticated().catch(githubError)).data
    : null;
  const checked = await Promise.all(
    active.map(async (item): Promise<EligibleInstallation | null> => {
      if (item.account.type === "User") {
        return authedUser?.id === item.account.id && authedUser.login === item.account.login
          ? { id: String(item.id), owner: item.account.login, type: "User" }
          : null;
      }
      const res = await client.rest.orgs.getMembershipForAuthenticatedUser({ org: item.account.login }).catch(deniedOrMissing);
      return membership.safeParse(res?.data).success
        ? { id: String(item.id), owner: item.account.login, type: "Organization" }
        : null;
    }),
  );
  return checked
    .filter((x): x is EligibleInstallation => x !== null)
    .sort((a, b) => (a.type === b.type ? a.owner.toLowerCase().localeCompare(b.owner.toLowerCase()) : a.type === "User" ? -1 : 1));
}

export async function verifyInstallation(code: string, userId: Id<"users">, id?: string): Promise<Connection> {
  const auth = await exchangeGithubCode(code);
  const client = new GitHub({ auth: auth.token });
  let selected: z.infer<typeof installation> | undefined;
  const active = await client.paginate(client.rest.apps.listInstallationsForAuthenticatedUser, { per_page: 100 }, ({ data }, done) => {
    const page = data.flatMap((a) => installation.safeParse(a).data ?? []);
    selected = page.find((a) => (id ? String(a.id) === id : a.account.type === "User"));
    if (selected) done();
    return page;
  }).catch(githubError);
  const picked = id || selected ? selected : (ensure(active.length <= 1, "Select the organization from the GitHub installation link."), active[0]);
  ensure(picked, "Install the GitHub App on your account or an organization you own.");
  const { account } = picked, owner = account.login, installationId = String(picked.id);
  if (account.type === "User") {
    const { data } = await client.rest.users.getAuthenticated().catch(githubError);
    ensure(data?.id === account.id && data.login === owner, "Connect the GitHub account that owns this installation.");
    const scope = `github:${account.id}`, refresh = "refreshToken" in auth && typeof auth.refreshToken === "string" ? auth.refreshToken : null;
    return { owner, installationId, member: { id: account.id, login: owner }, sealedUserToken: await sealSecret(userId, scope, auth.token), sealedRefreshToken: refresh ? await sealSecret(userId, scope, refresh) : undefined };
  }
  const member = membership.safeParse((await client.rest.orgs.getMembershipForAuthenticatedUser({ org: owner }).catch(githubError)).data).data?.user;
  ensure(member, "Connect GitHub with an organization owner account.");
  return { owner, installationId, member };
}

async function resolvePersonalToken(userId: Id<"users">, conn: Connection, saveTokens?: SaveTokens) {
  if (!conn.sealedUserToken) return null;
  const scope = `github:${conn.member.id}`;
  let token = await unsealSecret(userId, scope, conn.sealedUserToken);
  if (!token) return null;
  const valid = async (t: string) => { try { const { data } = await new GitHub({ auth: t }).rest.users.getAuthenticated(); return data?.id === conn.member.id && data.login === conn.owner; } catch (e) { if (e instanceof RequestError && (e.status === 401 || e.status === 403)) return false; return githubError(e); } };
  if (await valid(token)) return token;
  const refresh = conn.sealedRefreshToken ? await unsealSecret(userId, scope, conn.sealedRefreshToken) : null;
  if (!refresh) return null;
  const { client_id, client_secret } = credentials("github");
  const res = await fetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { Accept: "application/json" }, redirect: "error", body: new URLSearchParams({ client_id, client_secret, grant_type: "refresh_token", refresh_token: refresh }) }).catch(() => null);
  const data = res?.ok ? ((await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string } | null) : null;
  if (!data?.access_token || !(await valid(data.access_token))) return null;
  token = data.access_token;
  if (saveTokens) await saveTokens({ sealedUserToken: await sealSecret(userId, scope, token), sealedRefreshToken: data.refresh_token ? await sealSecret(userId, scope, data.refresh_token) : undefined });
  return token;
}

async function verifiedInstallation(conn: Connection) {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  ensure(appId && key, "GitHub App credentials are missing.", 503);
  const jwt = await createAppAuth({ appId, privateKey: `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----` })({ type: "app" }).catch(() => null);
  ensure(jwt, "Invalid GitHub App private key.", 503);
  const { apps } = new GitHub({ auth: jwt.token }).rest, installation_id = Number(conn.installationId);
  const current = installation.safeParse((await apps.getInstallation({ installation_id }).catch(missing))?.data).data;
  if (!current || String(current.id) !== conn.installationId || current.account.login !== conn.owner) return null;
  const { account } = current, personal = account.type === "User";
  return personal && (account.id !== conn.member.id || conn.owner !== conn.member.login) ? null : { apps, installation_id, account, personal };
}

export async function resolveGithubToken(userId: Id<"users">, conn: Connection, saveTokens?: SaveTokens) {
  if (conn.sealedUserToken) return resolvePersonalToken(userId, conn, saveTokens);
  const verified = await verifiedInstallation(conn);
  const token = verified ? (await verified.apps.createInstallationAccessToken({ installation_id: verified.installation_id }).catch(missing))?.data?.token : null;
  if (!verified || !token || verified.personal) return token ?? null;
  return (await isOrgAdmin(new GitHub({ auth: token }), conn)) ? token : null;
}

export async function checkGithub(userId: Id<"users">, conn: Connection, saveTokens?: SaveTokens) {
  const verified = await verifiedInstallation(conn);
  if (!verified) return null;
  const { apps, installation_id, account, personal } = verified, { owner } = conn;
  const approval = personal ? "Approve repository administration (write) and secrets (write) in the GitHub App." : `Ask an owner of ${owner} to approve repository administration (write), secrets (write) and organization members (read).`;
  const access = await apps.createInstallationAccessToken({ installation_id, permissions: repoPermissions[account.type] }).catch((e) => { ensure(!(e instanceof RequestError) || e.status !== 422, approval); return missing(e); });
  if (!access) return null;
  ensure(access.data?.token, "GitHub did not grant repository access.");
  const client = new GitHub({ auth: access.data.token });
  const repoClient = personal ? await resolvePersonalToken(userId, conn, saveTokens).then((t) => (t ? new GitHub({ auth: t }) : null)) : client;
  if (!repoClient || (!personal && !(await isOrgAdmin(client, conn)))) return null;
  return {
    createRepo: async (name: string) => {
      const warn = `Check GitHub for ${owner}/${name} before retrying.`;
      const req = personal ? repoClient.rest.repos.createForAuthenticatedUser({ name, private: true }) : repoClient.rest.repos.createInOrg({ org: owner, name, private: true });
      const res = await req.catch((e) => {
        const errs = (e?.response?.data as { errors?: Array<{ field?: string; code?: string; message?: string }> } | undefined)?.errors;
        if (e?.status === 422 && errs?.some((x) => x.field === "name" && (x.code === "already_exists" || /name already exists/i.test(x.message ?? "")))) return null;
        return githubError(e, warn);
      });
      if (!res) return null;
      const id = positiveId.safeParse(res.data.id).data;
      ensure(res.status === 201 && res.data.private && res.data.name === name && id && res.data.owner?.login === owner, warn, 502);
      return id;
    },
    deleteRepo: async (repo: string, repository_id: number) => {
      const lookup = await client.request("GET /repositories/{repository_id}", { repository_id }).catch((e) => (e instanceof RequestError && e.status === 404 ? null : githubError(e)));
      if (!lookup) return false;
      const data = lookup.data as { id?: number; name?: string; owner?: { login?: string } };
      ensure(data.id === repository_id && data.name && data.owner?.login, `Could not verify ${owner}/${repo}.`, 502);
      ensure(data.owner.login.toLowerCase() === owner.toLowerCase(), `${owner}/${repo} is now owned by ${data.owner.login}.`);
      return client.rest.repos.delete({ owner: data.owner.login, repo: data.name }).then(() => true).catch((e) => (e instanceof RequestError && e.status === 404 ? false : githubError(e)));
    },
    getRepoPublicKey: async (repo: string) => {
      for (let i = 0; i < 3; i++) {
        try { const { data } = await client.rest.actions.getRepoPublicKey({ owner, repo }); ensure(data.key_id && data.key, "Missing GitHub Actions public key.", 502); return { key_id: data.key_id, key: data.key }; }
        catch (e) { if (i < 2 && e instanceof RequestError && e.status === 404) { await new Promise((r) => setTimeout(r, 400 * (i + 1))); continue; } return githubError(e, "Could not fetch GitHub Actions public key."); }
      }
      throw new ConvexError("Could not fetch GitHub Actions public key.");
    },
    putRepoSecret: (repo: string, secret_name: string, encrypted_value: string, key_id: string) => client.rest.actions.createOrUpdateRepoSecret({ owner, repo, secret_name, encrypted_value, key_id }).catch((e) => githubError(e, `Could not save secret ${secret_name}.`)),
    deleteRepoSecret: (repo: string, secret_name: string) => client.rest.actions.deleteRepoSecret({ owner, repo, secret_name }).catch((e) => (e instanceof RequestError && e.status === 404 ? null : githubError(e, `Could not delete secret ${secret_name}.`))),
  };
}

export async function githubRepoSecretsClient(owner: string, installationId: string) {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  ensure(appId && key, "GitHub App credentials are missing.", 503);
  const jwt = await createAppAuth({ appId, privateKey: `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----` })({ type: "app" }).catch(() => null);
  ensure(jwt, "Invalid GitHub App private key.", 503);
  const { apps } = new GitHub({ auth: jwt.token }).rest;
  const installation_id = Number(installationId);
  ensure(Number.isSafeInteger(installation_id) && installation_id > 0, "Invalid GitHub App installation.", 400);
  const current = installation.safeParse((await apps.getInstallation({ installation_id }).catch(missing))?.data).data;
  ensure(current && current.account.login.toLowerCase() === owner.toLowerCase(), `GitHub App installation for ${owner} is unavailable.`);
  const access = await apps
    .createInstallationAccessToken({ installation_id, permissions: { secrets: "write" } })
    .catch((e) => githubError(e, `Approve Actions secrets (write) permission on ${owner}.`));
  ensure(access.data?.token, "GitHub did not grant Actions secrets access.");
  const client = new GitHub({ auth: access.data.token });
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
        .catch((e) => (e instanceof RequestError && e.status === 404 ? null : githubError(e, `Could not delete secret ${secret_name}.`))),
  };
}
