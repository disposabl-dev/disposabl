"use node";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, internalAction } from "../_generated/server";
import { verifyTeam } from "../apps/actions/convexProject";
import { verifyOrganization } from "../apps/actions/githubRepo";
import { requiredConvexConnection } from "../apps/connections";
import { credentials } from "./internal";

function encryptionKey() {
  const key = Buffer.from(env.CONNECTIONS_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new ConvexError("The server cannot access saved Convex connections.");
  return key;
}

const binding = (userId: string, teamId: number) => Buffer.from(`${userId}:convex:${teamId}`);

export function convexCredential(app: Doc<"apps">, connection: Doc<"connections"> | null) {
  const { teamId, sealedAccessToken } = requiredConvexConnection(connection, app);
  const key = encryptionKey();
  try {
    const packed = Buffer.from(sealedAccessToken, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    decipher.setAAD(binding(app.userId, teamId));
    decipher.setAuthTag(packed.subarray(-16));
    const token = Buffer.concat([decipher.update(packed.subarray(12, -16)), decipher.final()]).toString("utf8");
    return { teamId, token };
  } catch {
    throw new ConvexError("Reconnect Convex before retrying app setup.");
  }
}

export const save = internalAction({
  args: credentials,
  returns: v.null(),
  handler: async (ctx, { userId, githubOwner, githubToken, convexToken, convexTeamId: teamId }): Promise<null> => {
    if (!Number.isSafeInteger(teamId) || teamId < 1 || !/^[a-zA-Z0-9-]{1,39}$/.test(githubOwner) ||
        !githubToken.trim() || !convexToken.trim()) throw new ConvexError("Invalid provider credentials.");
    const [github] = await Promise.all([
      verifyOrganization(githubOwner, githubToken),
      verifyTeam(convexToken, teamId),
    ]);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
    cipher.setAAD(binding(userId, teamId));
    const sealedAccessToken = Buffer.concat([
      iv, cipher.update(convexToken, "utf8"), cipher.final(), cipher.getAuthTag(),
    ]).toString("base64url");
    return ctx.runMutation(internal.connections.internal.store, {
      userId, github, convex: { teamId, sealedAccessToken },
    });
  },
});
