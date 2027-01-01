import type { Infer } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { readAccount } from "../lib/account";
import { ensure } from "../lib/core";
import type { appAccessLevel, appMemberRole, appVisibility } from "../states";

export type AppVisibility = Infer<typeof appVisibility>;
export type AppMemberRole = Infer<typeof appMemberRole>;
export type AppAccessLevel = Infer<typeof appAccessLevel>;
export type ResolvedAppAccess =
  | { kind: "owner" }
  | { kind: "write"; member: Doc<"appMembers"> }
  | { kind: "read"; member?: Doc<"appMembers"> }
  | { kind: "invite_gate" }
  | { kind: "none" };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInviteEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  ensure(
    email.length >= 3 && email.length <= 254 && EMAIL_RE.test(email),
    "Enter a valid email address.",
    400,
  );
  return email;
}

export async function getOwnedApp(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const app = await ctx.db.get("apps", appId);
  return app && app.userId === userId && app.state.kind !== "deleting" ? app : null;
}

export const readAppConn = (ctx: { db: Pick<QueryCtx["db"], "query"> }, appId: Id<"apps">) =>
  ctx.db
    .query("appConnections")
    .withIndex("by_appId", (q) => q.eq("appId", appId))
    .unique();

export const readAppSecrets = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">) =>
  ctx.db
    .query("appSecrets")
    .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
    .collect();

export const readAppSecret = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">, name: string) =>
  ctx.db
    .query("appSecrets")
    .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name))
    .unique();

export async function hasCustomGoogleServices(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
): Promise<boolean> {
  const secret = await readAppSecret(ctx, appId, "GOOGLE_SERVICES_JSON");
  return Boolean(secret && secret.target !== "convex");
}

export async function upsertAppConn(
  ctx: {
    db: Pick<QueryCtx["db"], "query"> & {
      patch: (
        table: "appConnections",
        id: Id<"appConnections">,
        value: Partial<Doc<"appConnections">>,
      ) => Promise<void>;
      insert: (
        table: "appConnections",
        value: Omit<Doc<"appConnections">, "_id" | "_creationTime">,
      ) => Promise<Id<"appConnections">>;
    };
  },
  appId: Id<"apps">,
  patch: Partial<Omit<Doc<"appConnections">, "_id" | "_creationTime" | "appId">>,
  existing?: Doc<"appConnections"> | null,
) {
  const current = existing === undefined ? await readAppConn(ctx, appId) : existing;
  if (current) await ctx.db.patch("appConnections", current._id, patch);
  else await ctx.db.insert("appConnections", { appId, ...patch });
}

export async function loadAppBundle(
  ctx: Pick<QueryCtx, "db">,
  app: Pick<Doc<"apps">, "_id" | "userId">,
) {
  const [account, appConn, secrets] = await Promise.all([
    readAccount(ctx, app.userId),
    readAppConn(ctx, app._id),
    readAppSecrets(ctx, app._id),
  ]);
  return { account, appConn, secrets };
}

export function resolveLinkedStores(
  appConn: Pick<Doc<"appConnections">, "appleStore" | "playStore"> | null,
  publishStores: ReadonlyArray<Pick<Doc<"publishStores">, "store" | "state">>,
): { apple: boolean; play: boolean } {
  const verifiedExternalId = (store: "apple" | "play"): string | undefined => {
    const row = publishStores.find((r) => r.store === store);
    if (!row) return undefined;
    return row.state.kind === "connected" || row.state.kind === "error"
      ? row.state.externalId?.trim() || undefined
      : undefined;
  };
  const hasRow = (store: "apple" | "play") => publishStores.some((r) => r.store === store);
  const appleExt = appConn?.appleStore?.externalId?.trim();
  const playPkg = appConn?.playStore?.packageName?.trim();
  const appleRowExt = verifiedExternalId("apple");
  const playRowExt = verifiedExternalId("play");
  return {
    apple: Boolean(appleExt && (!hasRow("apple") || appleRowExt === appleExt)),
    play: Boolean(playPkg && playRowExt === playPkg),
  };
}

export async function readLinkedStores(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  appConn: Pick<Doc<"appConnections">, "appleStore" | "playStore"> | null,
): Promise<{ apple: boolean; play: boolean }> {
  const publishStores = await ctx.db
    .query("publishStores")
    .withIndex("by_app_store", (q) => q.eq("appId", appId))
    .collect();
  return resolveLinkedStores(appConn, publishStores);
}

export async function resolveVerifiedUserEmail(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<string | null> {
  const user = await ctx.db.get("users", userId);
  if (!user) return null;
  const primary = user.provider
    ? null
    : await ctx
        .runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId })
        .catch(() => null);
  const resolved = (primary ?? user.verifiedEmail ?? null)?.trim().toLowerCase() ?? null;
  return resolved && EMAIL_RE.test(resolved) ? resolved : null;
}

export async function resolveAppAccess(
  ctx: QueryCtx,
  app: Doc<"apps">,
  userId: Id<"users"> | null,
): Promise<ResolvedAppAccess> {
  if (userId && app.userId === userId) return { kind: "owner" };
  if (app.state.kind === "deleting") return { kind: "none" };
  if (userId) {
    const email = await resolveVerifiedUserEmail(ctx, userId);
    if (email) {
      const member = await ctx.db
        .query("appMembers")
        .withIndex("by_appId_and_email", (q) => q.eq("appId", app._id).eq("email", email))
        .unique();
      if (member)
        return member.role === "write" ? { kind: "write", member } : { kind: "read", member };
    }
  }
  if ((app.visibility === "public" || app.visibility === "unlisted") && app.state.kind === "ready")
    return { kind: "read" };
  if (
    app.visibility === "private" &&
    !userId &&
    (await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", app._id))
      .first())
  )
    return { kind: "invite_gate" };
  return { kind: "none" };
}
