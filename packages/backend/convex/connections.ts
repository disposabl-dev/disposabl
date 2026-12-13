"use node";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, env } from "./_generated/server";
import { verifyTeam } from "./lib/convex";
import { githubInstallUrl, verifyOrganization } from "./lib/github";
import { convex, provider } from "./schema";

const digest = (state: string) => createHash("sha256").update(state).digest("hex");
const binding = (userId: string, teamId: number) => Buffer.from(`${userId}:convex:${teamId}`);

function encryptionKey() {
  const key = Buffer.from(env.CONNECTIONS_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new ConvexError("The server cannot access saved Convex connections.");
  return key;
}

function seal(userId: Id<"users">, teamId: number, token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(binding(userId, teamId));
  return Buffer.concat([iv, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]).toString(
    "base64url",
  );
}

export function convexToken(userId: Id<"users">, { teamId, sealedAccessToken }: typeof convex.type) {
  const key = encryptionKey();
  try {
    const packed = Buffer.from(sealedAccessToken, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    decipher.setAAD(binding(userId, teamId));
    decipher.setAuthTag(packed.subarray(-16));
    return Buffer.concat([decipher.update(packed.subarray(12, -16)), decipher.final()]).toString("utf8");
  } catch {
    throw new ConvexError("Reconnect Convex before retrying app setup.");
  }
}

export const installationUrl = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    await requireUserId(ctx);
    return githubInstallUrl();
  },
});

export const start = action({
  args: { provider },
  returns: v.string(),
  handler: async (ctx, { provider }): Promise<string> => {
    const userId = await requireUserId(ctx);
    const state = randomBytes(32).toString("base64url");
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash: digest(state) });
    return state;
  },
});

// Only a signed-in client can submit credentials. Never register these actions as MCP tools.
export const complete = action({
  args: {
    state: v.string(),
    account: v.union(
      v.object({ provider: v.literal("github"), owner: v.string(), token: v.string() }),
      v.object({ provider: v.literal("convex"), teamId: v.optional(v.number()), token: v.string() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { state, account }): Promise<null> => {
    const userId = await requireUserId(ctx);
    const stateHash = digest(state);
    const token = account.token.trim();
    if (!token || /\s/.test(token)) throw new ConvexError("Invalid provider token.");
    await ctx.runMutation(internal.connections.flows.check, {
      userId,
      stateHash,
      provider: account.provider,
    });
    if (account.provider === "github") {
      if (!/^[a-zA-Z0-9-]{1,39}$/.test(account.owner)) throw new ConvexError("Invalid GitHub organization.");
      const github = await verifyOrganization(account.owner, token);
      return ctx.runMutation(internal.connections.flows.finish, {
        userId,
        stateHash,
        connection: { github },
      });
    }
    const teamId = await verifyTeam(token, account.teamId);
    return ctx.runMutation(internal.connections.flows.finish, {
      userId,
      stateHash,
      connection: { convex: { teamId, sealedAccessToken: seal(userId, teamId, token) } },
    });
  },
});
