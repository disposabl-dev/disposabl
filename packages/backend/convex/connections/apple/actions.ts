"use node";

import { createHash, randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../../_generated/server";
import { openConnection, sealConnection } from "../actions/crypto";
import { acceptMacosCertificate, createMacosRequest, signingTeam } from "./macosIdentity";
import { appleApi, createDistributionIdentity, verifyAppleAccount, type AppleCredentials } from "./appleApi";

const connectionPath = "/dashboard/connections/apple";
const hash = (state: string) => createHash("sha256").update(state).digest("base64url");
const context = (userId: string, issuerId: string) => `${userId}:apple:${issuerId}`;
const setupUrl = (state: string, macos: boolean) => {
  const url = new URL(macos ? `${connectionPath}/macos` : connectionPath, env.CONVEX_SITE_URL);
  url.searchParams.set("state", state);
  return { url: url.href };
};

export function readApple(issuerId: string, encrypted: string, userId: string): AppleCredentials {
  return JSON.parse(openConnection(encrypted, context(userId, issuerId))) as AppleCredentials;
}

async function issueLink(ctx: ActionCtx, userId: Id<"users">, platform?: "ios" | "macos") {
  const state = randomBytes(32).toString("base64url");
  const macos = await ctx.runMutation(internal.connections.apple.internal.begin, { userId, stateHash: hash(state), platform });
  return setupUrl(state, macos);
}

export const start = internalAction({
  args: { userId: v.id("users"), platform: v.optional(v.union(v.literal("ios"), v.literal("macos"))) },
  returns: v.object({ url: v.string() }),
  handler: (ctx, { userId, platform }): Promise<{ url: string }> => issueLink(ctx, userId, platform),
});

export const active = internalAction({
  args: { state: v.string() },
  returns: v.boolean(),
  handler: (ctx, { state }): Promise<boolean> =>
    ctx.runQuery(internal.connections.apple.internal.active, { stateHash: hash(state), now: Date.now() }),
});

export const save = internalAction({
  args: { state: v.string(), issuerId: v.string(), keyId: v.string(), privateKey: v.string() },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, { state, ...key }): Promise<{ url: string }> => {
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
    const macosState = randomBytes(32).toString("base64url");
    await ctx.runMutation(internal.connections.apple.internal.finish, {
      userId, stateHash, macosStateHash: hash(macosState), account: { issuerId: key.issuerId, encrypted },
    });
    return setupUrl(macosState, true);
  },
});

const macosContext = (userId: string, issuerId: string) => `${context(userId, issuerId)}:macos`;
const requestContext = (userId: string, issuerId: string) => `${macosContext(userId, issuerId)}:request`;

export function readMacos(issuerId: string, encrypted: string, userId: string) {
  return JSON.parse(openConnection(encrypted, macosContext(userId, issuerId))) as {
    p12: string;
    password: string;
    identity: string;
  };
}

export const beginMacos = internalAction({
  args: { state: v.string() },
  returns: v.union(v.null(), v.object({ csr: v.string(), expiresAt: v.optional(v.number()) })),
  handler: async (ctx, { state }): Promise<{ csr: string; expiresAt?: number } | null> => {
    const stateHash = hash(state);
    const setup = await ctx.runQuery(internal.connections.apple.internal.macosSetup, { stateHash, now: Date.now() });
    if (!setup) return null;
    const { apple, userId } = setup;
    let request = apple.macosRequest;
    if (!request) {
      const { csr, key } = createMacosRequest();
      request = await ctx.runMutation(internal.connections.apple.internal.saveMacosRequest, {
        stateHash, userId, issuerId: apple.issuerId,
        request: { csr, encrypted: sealConnection(key, requestContext(userId, apple.issuerId)) },
      });
    }
    return { csr: request.csr, expiresAt: apple.macos?.expiresAt };
  },
});

export const saveMacos = internalAction({
  args: { state: v.string(), certificate: v.string() },
  returns: v.null(),
  handler: async (ctx, { state, certificate }): Promise<null> => {
    const stateHash = hash(state);
    const setup = await ctx.runQuery(internal.connections.apple.internal.macosSetup, { stateHash, now: Date.now() });
    if (!setup?.apple.macosRequest) throw new ConvexError("Open a new Apple connection link.");
    const { apple, userId } = setup;
    const request = apple.macosRequest!;
    const { issuerId } = apple;
    const key = openConnection(request.encrypted, requestContext(userId, issuerId));
    const team = signingTeam(readApple(issuerId, apple.encrypted, userId));
    const { expiresAt, ...identity } = await acceptMacosCertificate(certificate, key, team);
    await ctx.runMutation(internal.connections.apple.internal.finishMacos, {
      stateHash, userId, issuerId, expiresAt, expectedRequest: request.encrypted,
      encrypted: sealConnection(JSON.stringify(identity), macosContext(userId, issuerId)),
    });
    return null;
  },
});
