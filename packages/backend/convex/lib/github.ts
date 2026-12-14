import { createAppAuth, createOAuthUserAuth } from "@octokit/auth-app";
import { Octokit, RequestError } from "octokit";
import { z } from "zod";
import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { ConnectionError, credentials, ensure, positiveId } from "./oauth";

type Connection = NonNullable<Doc<"connections">["github"]>;
const GitHub = Octokit.defaults({
  userAgent: GITHUB_APP_NAME,
  request: { redirect: "error" },
  retry: { enabled: false },
  throttle: { enabled: false },
});

const login = z.string().min(1);
const user = z.object({ id: positiveId, login });
const membership = z.object({ state: z.literal("active"), role: z.literal("admin"), user });
const installation = z.object({
  id: positiveId,
  app_slug: z.literal(GITHUB_APP_NAME),
  suspended_at: z.null().optional(),
  account: z.union([
    user.extend({ type: z.literal("User") }),
    z.object({ type: z.literal("Organization"), login }),
  ]),
});

export function githubAuthorizationUrl(state: string) {
  const { clientId, redirectUrl } = credentials("github");
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUrl, state });
  return `https://github.com/login/oauth/authorize?${params}`;
}

function githubError(error: unknown): never {
  ensure(error instanceof RequestError && error.status < 500, "GitHub unavailable. Retry later.", 502);
  const headers = error.response?.headers;
  const limited =
    headers?.["retry-after"] ||
    headers?.["x-ratelimit-remaining"] === "0" ||
    /secondary rate limit/i.test(error.message);
  if (error.status === 429 || (error.status === 403 && limited))
    throw new ConnectionError("GitHub rate limit reached. Retry later.", 502);
  throw new ConnectionError("GitHub denied the request. Check your permissions.");
}

function missingAccess(error: unknown) {
  if (error instanceof RequestError && error.status === 404) return null;
  return githubError(error);
}

async function selectInstallation(client: Octokit, id?: string) {
  const list = client.rest.apps.listInstallationsForAuthenticatedUser;
  const apps = await client.paginate(list, { per_page: 100 }).catch(githubError);
  const active = apps.flatMap((app) => installation.safeParse(app).data ?? []);
  if (id) return active.find((app) => String(app.id) === id);
  const personal = active.find((app) => app.account.type === "User");
  ensure(personal || active.length <= 1, "Select the organization from the GitHub installation link.");
  return personal ?? active[0];
}

export async function verifyInstallation(code: string, id?: string): Promise<Connection> {
  const authorize = createOAuthUserAuth({
    ...credentials("github"),
    clientType: "github-app",
    code,
    request: new GitHub().request,
  });
  const { token } = await authorize().catch(githubError);
  ensure(token, "GitHub authorization failed. Please try again.");
  const client = new GitHub({ auth: token });
  const selected = await selectInstallation(client, id);
  ensure(selected, "Install the GitHub App on your account or an organization you own.");
  const { account, id: installationId } = selected;
  const owner = account.login;
  if (account.type === "User") {
    const { data } = await client.rest.users.getAuthenticated().catch(githubError);
    ensure(
      data.id === account.id && data.login === owner,
      "Connect the GitHub account that owns this installation.",
    );
    return { owner, installationId: String(installationId), member: { id: account.id, login: owner } };
  }
  const { data } = await client.rest.orgs
    .getMembershipForAuthenticatedUser({ org: owner })
    .catch(githubError);
  const member = membership.safeParse(data).data?.user;
  ensure(member, "Connect GitHub with an organization owner account.");
  return { owner, installationId: String(installationId), member };
}

export async function checkGithub({ installationId, owner, member }: Connection) {
  const { GITHUB_CLIENT_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = env;
  ensure(appId && key, "GitHub App credentials are missing.", 503);
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  const sign = createAppAuth({ appId, privateKey });
  const jwt = await sign({ type: "app" }).catch(() => null);
  ensure(jwt, "Invalid GitHub App private key.", 503);
  const app = new GitHub({ auth: jwt.token });
  const result = await app.rest.apps
    .getInstallation({ installation_id: Number(installationId) })
    .catch(missingAccess);
  const current = installation.safeParse(result?.data).data;
  if (!current || String(current.id) !== installationId || current.account.login !== owner) return null;
  const { account } = current;
  const personal = account.type === "User";
  if (personal && (account.id !== member.id || owner !== member.login)) return null;
  return { app, personal };
}

type Access = NonNullable<Awaited<ReturnType<typeof checkGithub>>>;

export async function repositoryCreator(
  { app, personal }: Access,
  { owner, installationId, member }: Connection,
) {
  const permissions = personal
    ? ({ administration: "write" } as const)
    : ({ administration: "write", members: "read" } as const);
  const approval = personal
    ? "Approve repository administration (write) in the GitHub App."
    : `Ask an owner of ${owner} to approve repository administration (write) and organization members (read).`;
  const result = await app.rest.apps
    .createInstallationAccessToken({ installation_id: Number(installationId), permissions })
    .catch((error) => {
      ensure(!(error instanceof RequestError) || error.status !== 422, approval);
      return missingAccess(error);
    });
  if (!result) return null;
  ensure(result.data.token, "GitHub did not grant repository access.");
  const client = new GitHub({ auth: result.data.token });
  const create = (slug: string) => createRepo(client, owner, personal, slug);
  if (personal) return create;
  const admin = await client.rest.orgs
    .getMembershipForUser({ org: owner, username: member.login })
    .catch(missingAccess);
  return membership.safeParse(admin?.data).data?.user.id === member.id ? create : null;
}

const conflict = z
  .object({ field: z.literal("name"), code: z.string().optional(), message: z.string().optional() })
  .refine((item) => item.code === "already_exists" || /name already exists/i.test(item.message ?? ""));
const nameTaken = z.object({
  errors: z.array(z.unknown()).refine((items) => items.some((item) => conflict.safeParse(item).success)),
});

async function createRepo(client: Octokit, owner: string, personal: boolean, name: string) {
  const options = { name, private: true };
  const { createForAuthenticatedUser, createInOrg } = client.rest.repos;
  const request = personal ? createForAuthenticatedUser(options) : createInOrg({ org: owner, ...options });
  const warning = `Check GitHub for ${owner}/${name} before retrying. Repository creation could not be confirmed.`;
  const response = await request.catch((error) => {
    if (!(error instanceof RequestError) || error.status >= 500) throw new ConnectionError(warning, 502);
    if (error.status === 422 && nameTaken.safeParse(error.response?.data).success) return null;
    return githubError(error);
  });
  if (!response) return null;
  const { data: repo, status } = response;
  const id = positiveId.safeParse(repo?.id).data;
  ensure(
    id && status === 201 && repo.private && repo.name === name && repo.owner?.login === owner,
    warning,
    502,
  );
  return id;
}
