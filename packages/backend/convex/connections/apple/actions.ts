"use node";

import { createHash, randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import { env, internalAction } from "../../_generated/server";
import { openConnection, sealConnection } from "../actions/crypto";
import { appleApi, createDistributionIdentity, verifyAppleAccount, type AppleCredentials } from "./appleApi";

const connectionPath = "/dashboard/connections/apple";
const hash = (state: string) => createHash("sha256").update(state).digest("base64url");
const context = (userId: string, issuerId: string) => `${userId}:apple:${issuerId}`;

export function readApple(issuerId: string, encrypted: string, userId: string): AppleCredentials {
  return JSON.parse(openConnection(encrypted, context(userId, issuerId))) as AppleCredentials;
}

export const start = internalAction({
  args: { userId: v.id("users") },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, { userId }): Promise<{ url: string }> => {
    const state = randomBytes(32).toString("base64url");
    await ctx.runMutation(internal.connections.apple.internal.begin, { userId, stateHash: hash(state) });
    const url = new URL(connectionPath, env.CONVEX_SITE_URL);
    url.searchParams.set("state", state);
    return { url: url.href };
  },
});

export const active = internalAction({
  args: { state: v.string() },
  returns: v.boolean(),
  handler: (ctx, { state }): Promise<boolean> =>
    ctx.runQuery(internal.connections.apple.internal.active, { stateHash: hash(state), now: Date.now() }),
});

export const save = internalAction({
  args: { state: v.string(), issuerId: v.string(), keyId: v.string(), privateKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { state, ...key }): Promise<null> => {
    const stateHash = hash(state);
    const { userId, previous } = await ctx.runMutation(internal.connections.apple.internal.consume, { stateHash });
    const request = appleApi(key);
    await verifyAppleAccount(request);
    let signing = previous?.issuerId === key.issuerId ? readApple(previous.issuerId, previous.encrypted, userId) : null;
    if (signing) {
      const existing = await request<{ data: { attributes: { expirationDate: string } } }>(
        `/v1/certificates/${signing.certificateId}`,
      );
      if (Date.parse(existing.data.attributes.expirationDate) <= Date.now()) signing = null;
    }
    const { p12, password, certificateId } = signing ?? await createDistributionIdentity(request);
    if (!p12 || !password || !certificateId) throw new ConvexError("Apple did not issue a distribution identity.");
    const encrypted = sealConnection(JSON.stringify({ ...key, p12, password, certificateId }), context(userId, key.issuerId));
    await ctx.runMutation(internal.connections.apple.internal.finish, { userId, stateHash, account: { issuerId: key.issuerId, encrypted } });
    return null;
  },
});
