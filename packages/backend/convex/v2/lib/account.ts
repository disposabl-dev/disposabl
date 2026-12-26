import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../../_generated/server";
import { ensure } from "./core";
import { SCOPES, unsealOrThrow } from "./crypto";

export async function readAccount(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
}

export async function resolveStorePublishingCredentials(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{
  apple?: { issuerId: string; keyId: string; privateKey: string };
  play?: { clientEmail: string; serviceAccountJson: string };
}> {
  const saved: Doc<"v2Connections"> | null = await ctx.runQuery(internal.v2.connections.internal.getAccountRow, { userId });
  if (!saved) return {};
  const result: {
    apple?: { issuerId: string; keyId: string; privateKey: string };
    play?: { clientEmail: string; serviceAccountJson: string };
  } = {};
  if (saved.apple) {
    result.apple = {
      issuerId: saved.apple.issuerId,
      keyId: saved.apple.keyId,
      privateKey: await unsealOrThrow(userId, SCOPES.appleApiKey, saved.apple.apiKey, "Apple App Store Connect API key"),
    };
  }
  if (saved.play) {
    result.play = {
      clientEmail: saved.play.clientEmail,
      serviceAccountJson: await unsealOrThrow(userId, SCOPES.play, saved.play.serviceAccount, "Google Play service account"),
    };
  }
  return result;
}
