import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { v, type Infer } from "convex/values";
import type { DataModel, Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { getOwnedApp } from "../../apps/internal";
import { internalMutation, internalQuery } from "../../functions";
import { ensure } from "../../lib/core";
import { v2ConnectionFlow } from "../../machines";
import schema, { secretTarget, v2AndroidKeystore, v2AppleIosCert, v2AppleMacosCert, v2Convex, v2Github, v2GoogleAuth, v2Play } from "../../schema";
import { oauthProvider } from "../../states";
import { connectionKey, defined } from "./parse";

const EXPIRED_MSG = "Invalid or expired connection link. Request a new link from Disposabl.";
const APP_SLOTS = ["appleServicesId", "googleAuth", "androidKeystore"] as const;
const ACCOUNT_SLOTS = ["github", "convex", "googleAuth", "play", "appleAuth", "apple"] as const;

type FlowCtx = JobCtx<DataModel> & InternalCtx;
type OAuthProvider = Infer<typeof oauthProvider>;

export const disconnectSlot = v.union(
  v.literal("github"), v.literal("convex"), v.literal("appleAuth"), v.literal("googleAuth"),
  v.literal("apple"), v.literal("appleIosCert"), v.literal("appleMacosCert"), v.literal("play"),
);

const applePatchArg = v.object({ issuerId: v.optional(v.string()), keyId: v.optional(v.string()), apiKey: v.optional(v.string()), iosCert: v.optional(v2AppleIosCert), macosCert: v.optional(v2AppleMacosCert) });
const appleAuthPatchArg = v.object({ teamId: v.optional(v.string()), keyId: v.optional(v.string()), defaultServicesId: v.optional(v.union(v.string(), v.null())), privateKey: v.optional(v.string()) });

export async function readAccount(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
}

function slotPatch<K extends string>(updates: Partial<Record<K, unknown>>, keys: readonly K[]) {
  const patch: Record<string, unknown> = {};
  for (const k of keys) if (updates[k] !== undefined) patch[k] = updates[k] === null ? undefined : updates[k];
  return patch;
}

function mergeAppleAuth(prev: Doc<"v2Connections">["appleAuth"], next: Infer<typeof appleAuthPatchArg>) {
  const teamId = next.teamId ?? prev?.teamId, keyId = next.keyId ?? prev?.keyId;
  const privateKey = next.privateKey ?? (prev?.keyId === keyId ? prev?.privateKey : undefined);
  ensure(teamId && keyId && privateKey, "Provide Apple Team ID, Key ID, and .p8 private key.", 400);
  return defined({ teamId, keyId, defaultServicesId: next.defaultServicesId === undefined ? prev?.defaultServicesId : (next.defaultServicesId ?? undefined), privateKey });
}

function mergeApple(prev: Doc<"v2Connections">["apple"], next: Infer<typeof applePatchArg>) {
  const issuerId = next.issuerId ?? prev?.issuerId, keyId = next.keyId ?? prev?.keyId, same = prev?.issuerId === issuerId;
  const apiKey = next.apiKey ?? (same && prev?.keyId === keyId ? prev?.apiKey : undefined);
  ensure(issuerId && keyId && apiKey, "Provide App Store Connect Issuer ID, Key ID, and .p8 API key.", 400);
  return defined({ issuerId, keyId, apiKey, iosCert: next.iosCert ?? (same ? prev?.iosCert : undefined), macosCert: next.macosCert ?? (same ? prev?.macosCert : undefined) });
}

async function supersedeFlows(ctx: FlowCtx, userId: Id<"users">, provider: OAuthProvider) {
  for (const kind of ["pending", "claimed"] as const) {
    const active = await ctx.db.query("v2ConnectionFlows").withIndex("by_userId_and_provider_and_state", (q) => q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind)).collect();
    for (const flow of active) await v2ConnectionFlow.trySend(ctx, flow._id, { type: "SUPERSEDE" });
  }
}

async function findPendingFlow(ctx: QueryCtx, stateHash: string, provider: OAuthProvider) {
  const flow = await ctx.db.query("v2ConnectionFlows").withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash)).unique();
  return flow && flow.provider === provider && flow.state.kind === "pending" ? flow : null;
}

export const getAccount = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(schema.doc("v2Connections"), v.null()),
  handler: (ctx, { userId }) => readAccount(ctx, userId),
});

export const getAppContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(v.object({
    app: schema.doc("apps"), account: v.union(schema.doc("v2Connections"), v.null()),
    appConn: v.union(schema.doc("v2AppConnections"), v.null()), secrets: v.array(schema.doc("v2AppSecrets")),
    legacyConn: v.union(schema.doc("connections"), v.null()), legacyDeployKey: v.union(v.string(), v.null()),
  }), v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [account, appConn, secrets, legacyConn, legacyKey] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
      ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", "CONVEX_DEPLOY_KEY")).unique(),
    ]);
    return { app, account, appConn, secrets, legacyConn, legacyDeployKey: legacyKey?.sealedValue ?? null };
  },
});

export const patchAccount = internalMutation({
  args: {
    userId: v.id("users"), github: v.optional(v.union(v2Github, v.null())), convex: v.optional(v.union(v2Convex, v.null())),
    appleAuth: v.optional(v.union(appleAuthPatchArg, v.null())), googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    apple: v.optional(v.union(applePatchArg, v.null())), play: v.optional(v.union(v2Play, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, apple, appleAuth, ...rest }) => {
    const existing = await readAccount(ctx, userId);
    const patch = slotPatch({
      ...rest,
      ...(appleAuth !== undefined ? { appleAuth: appleAuth === null ? null : mergeAppleAuth(existing?.appleAuth, appleAuth) } : {}),
      ...(apple !== undefined ? { apple: apple === null ? null : mergeApple(existing?.apple, apple) } : {}),
    }, ACCOUNT_SLOTS);
    if (!Object.keys(patch).length) return null;
    if (existing) await ctx.db.patch("v2Connections", existing._id, patch);
    else if (Object.values(patch).some((v) => v !== undefined)) await ctx.db.insert("v2Connections", { userId, ...patch });
    return null;
  },
});

export const disconnectAccount = internalMutation({
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => {
    const saved = await readAccount(ctx, userId);
    if (slot === "github" || slot === "convex") await supersedeFlows(ctx, userId, slot);
    if (!saved) return null;
    const certKey = slot === "appleIosCert" ? "iosCert" : slot === "appleMacosCert" ? "macosCert" : null;
    if (certKey) { if (saved.apple?.[certKey]) await ctx.db.patch("v2Connections", saved._id, { apple: { ...saved.apple, [certKey]: undefined } }); }
    else await ctx.db.patch("v2Connections", saved._id, { [slot]: undefined });
    return null;
  },
});

export const patchApp = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), appleServicesId: v.optional(v.union(v.string(), v.null())), googleAuth: v.optional(v.union(v2GoogleAuth, v.null())), androidKeystore: v.optional(v.union(v2AndroidKeystore, v.null())) },
  returns: v.null(),
  handler: async (ctx, { userId, appId, ...slots }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
    const patch = slotPatch(slots, APP_SLOTS);
    if (!Object.keys(patch).length) return null;
    if (existing) {
      if (APP_SLOTS.every((k) => (k in patch ? patch[k] : existing[k]) === undefined)) await ctx.db.delete("v2AppConnections", existing._id);
      else await ctx.db.patch("v2AppConnections", existing._id, patch);
    } else if (Object.values(patch).some((v) => v !== undefined)) await ctx.db.insert("v2AppConnections", { appId, ...patch });
    return null;
  },
});

export const writeAppSecrets = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), rows: v.array(v.object({ name: v.string(), value: v.union(v.string(), v.null()), target: v.optional(secretTarget) })) },
  returns: v.null(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    for (const row of rows) {
      const existing = await ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name)).unique();
      if (row.value === null) { if (existing) await ctx.db.delete("v2AppSecrets", existing._id); continue; }
      const target = row.target ?? "both";
      if (existing) await ctx.db.patch("v2AppSecrets", existing._id, { value: row.value, target });
      else await ctx.db.insert("v2AppSecrets", { appId, name: row.name, value: row.value, target });
    }
    return null;
  },
});

export const checkPendingFlow = internalQuery({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await findPendingFlow(ctx, stateHash, provider);
    return flow?.state.kind === "pending" ? flow.state.expiresAt : null;
  },
});

export const startFlow = internalMutation({
  args: { userId: v.id("users"), provider: oauthProvider, stateHash: v.string(), expected: v.optional(v.string()) },
  returns: v.id("v2ConnectionFlows"),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    ensure(connectionKey((await readAccount(ctx, userId))?.[provider]) === expected, "Connections changed. Retry connection.");
    await supersedeFlows(ctx, userId, provider);
    return (await v2ConnectionFlow.create(ctx, { userId, provider }, { type: "START", stateHash })).id;
  },
});

export const claimFlow = internalMutation({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.object({ flowId: v.id("v2ConnectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await findPendingFlow(ctx, stateHash, provider);
    ensure(flow && (await ctx.db.get("users", flow.userId)), EXPIRED_MSG);
    ensure((await v2ConnectionFlow.trySend(ctx, flow._id, { type: "CLAIM" })).status === "done", EXPIRED_MSG);
    return { flowId: flow._id, userId: flow.userId };
  },
});

export const saveFlow = internalMutation({
  args: { flowId: v.id("v2ConnectionFlows"), connection: v.union(v.object({ github: v2Github }), v.object({ convex: v2Convex })) },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const flow = await ctx.db.get("v2ConnectionFlows", flowId);
    const provider: OAuthProvider = "github" in connection ? "github" : "convex";
    ensure(flow && flow.provider === provider && flow.state.kind === "claimed" && (await ctx.db.get("users", flow.userId)), EXPIRED_MSG);
    ensure((await v2ConnectionFlow.trySend(ctx, flowId, { type: "COMPLETE", connection })).status === "done", EXPIRED_MSG);
    return null;
  },
});
