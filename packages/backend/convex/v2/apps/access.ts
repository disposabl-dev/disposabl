import type { Infer } from "convex/values";
import { components } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { ensure } from "../lib/core";
import type { appAccessLevel, appMemberRole, appVisibility } from "../../states";

export type AppVisibility = Infer<typeof appVisibility>;
export type AppMemberRole = Infer<typeof appMemberRole>;
export type AppAccessLevel = Infer<typeof appAccessLevel>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInviteEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  ensure(email.length >= 3 && email.length <= 254 && EMAIL_RE.test(email), "Enter a valid email address.", 400);
  return email;
}

export function appVisibilityOf(app: Pick<Doc<"v2Apps">, "visibility">): AppVisibility {
  return app.visibility ?? "private";
}

export async function getOwnedApp(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
): Promise<Doc<"v2Apps"> | null> {
  const app = await ctx.db.get("v2Apps", appId);
  return app && app.userId === userId && app.state.kind !== "deleting" ? app : null;
}

export async function resolveVerifiedUserEmail(ctx: QueryCtx, userId: Id<"users">): Promise<string | null> {
  const user = await ctx.db.get("users", userId);
  if (!user) return null;
  const primaryEmail = user.provider
    ? null
    : await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId }).catch(() => null);
  const resolved = (primaryEmail ?? user.verifiedEmail ?? null)?.trim().toLowerCase() ?? null;
  return resolved && EMAIL_RE.test(resolved) ? resolved : null;
}

export type ResolvedAppAccess =
  | { kind: "owner" }
  | { kind: "write"; member: Doc<"v2AppMembers"> }
  | { kind: "read"; member?: Doc<"v2AppMembers"> }
  | { kind: "invite_gate" }
  | { kind: "none" };

export async function resolveAppAccess(
  ctx: QueryCtx,
  app: Doc<"v2Apps">,
  userId: Id<"users"> | null,
): Promise<ResolvedAppAccess> {
  if (userId && app.userId === userId) return { kind: "owner" };
  if (app.state.kind === "deleting") return { kind: "none" };

  if (userId) {
    const email = await resolveVerifiedUserEmail(ctx, userId);
    if (email) {
      const member = await ctx.db
        .query("v2AppMembers")
        .withIndex("by_appId_and_email", (q) => q.eq("appId", app._id).eq("email", email))
        .unique();
      if (member) {
        return member.role === "write" ? { kind: "write", member } : { kind: "read", member };
      }
    }
  }

  const visibility = appVisibilityOf(app);
  if ((visibility === "public" || visibility === "unlisted") && app.state.kind === "ready") {
    return { kind: "read" };
  }

  if (visibility === "private" && !userId) {
    const hasInvite = await ctx.db
      .query("v2AppMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", app._id))
      .first();
    if (hasInvite) return { kind: "invite_gate" };
  }

  return { kind: "none" };
}
