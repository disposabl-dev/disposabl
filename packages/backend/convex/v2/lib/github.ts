import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { ensure } from "../../lib/core";
import { githubAuthorizationUrl, githubInstallationUrl, githubRepoSecretsClient } from "../../lib/github";
import { defined } from "./crypto";

export type SecretChange = { name: string; value: string | null };

export const githubConnectionKey = (conn: Doc<"v2Connections">["github"]) =>
  conn ? `${conn.installationId}:${conn.owner}:${conn.member.id}:${conn.member.login}` : undefined;

export const fromLibGithub = ({
  sealedUserToken: userToken,
  sealedRefreshToken: refreshToken,
  ...rest
}: NonNullable<Doc<"connections">["github"]>) =>
  defined({ ...rest, userToken, refreshToken }) as NonNullable<Doc<"v2Connections">["github"]>;

export const githubFlowUrls = (state: string) => ({
  url: githubAuthorizationUrl(state),
  fallbackUrl: githubInstallationUrl(state),
});

export async function syncGithubSecrets(
  ctx: ActionCtx,
  app: Doc<"apps">,
  account: Doc<"v2Connections"> | null,
  changes: SecretChange[],
): Promise<string[]> {
  if (!changes.length) return [];
  const owner = app.githubOwner.toLowerCase();
  const installationId =
    app.githubInstallationId ??
    (account?.github?.owner.toLowerCase() === owner ? account.github.installationId : undefined);
  ensure(installationId, `Connect GitHub for ${app.githubOwner} to sync GitHub secrets.`, 400);

  const gh = await githubRepoSecretsClient(app.githubOwner, installationId);
  const puts = changes.flatMap((c) => (c.value === null ? [] : [{ name: c.name, value: c.value }]));
  const dels = changes.flatMap((c) => (c.value === null ? [c.name] : [])).sort();
  const synced: string[] = [];

  if (puts.length) {
    const pk = await gh.getRepoPublicKey(app.githubRepoName);
    const sealed: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
      internal.lib.secretsNode.sealGithubSecrets,
      { publicKey: pk.key, entries: puts },
    );
    await Promise.all(sealed.map((s) => gh.putRepoSecret(app.githubRepoName, s.name, s.encryptedValue, pk.key_id)));
    synced.push(...sealed.map((s) => s.name));
  }
  if (dels.length) {
    await Promise.all(dels.map((name) => gh.deleteRepoSecret(app.githubRepoName, name)));
    synced.push(...dels);
  }
  return synced;
}
