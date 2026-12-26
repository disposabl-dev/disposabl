import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { convexConnectionUrl, resolveProdDeployKeyForProject, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { unsealSecret } from "../../lib/core";
import { SCOPES } from "./crypto";
import type { SecretChange } from "./github";

export const convexConnectionKey = (conn: Doc<"v2Connections">["convex"]) => conn?.accessToken;

export const fromLibConvex = ({
  sealedAccessToken: accessToken,
  ...rest
}: NonNullable<Doc<"connections">["convex"]>) => ({ ...rest, accessToken });

export const convexFlowUrl = (state: string) => ({ url: convexConnectionUrl(state) });

async function resolveDeployKey(
  userId: Id<"users">,
  app: Doc<"apps">,
  account: Doc<"v2Connections"> | null,
  secrets: Doc<"v2AppSecrets">[],
): Promise<string> {
  const keyRow = secrets.find((s) => s.name === "CONVEX_DEPLOY_KEY");
  const fromSecret = keyRow ? await unsealSecret(userId, SCOPES.appSecret(app._id, "CONVEX_DEPLOY_KEY"), keyRow.value) : null;
  if (fromSecret) return fromSecret;

  if (account?.convex) {
    const { accessToken: sealedAccessToken, ...rest } = account.convex;
    const minted = await resolveProdDeployKeyForProject(userId, { ...rest, sealedAccessToken }, app.convexProjectId);
    if (minted) return minted;
  }
  throw new ConvexError("Connect Convex or store CONVEX_DEPLOY_KEY to sync Convex environment variables.");
}

export async function syncConvexEnvVars(
  userId: Id<"users">,
  app: Doc<"apps">,
  account: Doc<"v2Connections"> | null,
  secrets: Doc<"v2AppSecrets">[],
  changes: SecretChange[],
): Promise<string[]> {
  if (!changes.length) return [];
  await updateConvexDeploymentEnvVars(await resolveDeployKey(userId, app, account, secrets), changes);
  return changes.map((c) => c.name);
}
