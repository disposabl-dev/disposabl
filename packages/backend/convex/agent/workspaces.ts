import type { Infer } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { activeTurn } from "./validators";

type Turn = Infer<typeof activeTurn>;
type Reader = Pick<QueryCtx, "db">;
type StoredTurn = { turn: Turn; workspaceId?: Id<"agentWorkspaces"> };

export function findWorkspace(ctx: Reader, userId: Id<"users">, threadId: string) {
  return ctx.db.query("agentWorkspaces")
    .withIndex("by_userId_and_threadId", q => q.eq("userId", userId).eq("threadId", threadId)).unique();
}

export async function findThreadTurn(ctx: Reader, userId: Id<"users">, threadId: string): Promise<StoredTurn | null> {
  const workspace = await findWorkspace(ctx, userId, threadId);
  if (workspace?.activeTurn) return { turn: workspace.activeTurn, workspaceId: workspace._id };
  const legacy = (await ctx.db.get("users", userId))?.agentTurn;
  return legacy?.threadId === threadId ? { turn: legacy } : null;
}

export async function findAppTurn(ctx: Reader, userId: Id<"users">, appSlug: string): Promise<StoredTurn | null> {
  const workspace = await ctx.db.query("agentWorkspaces")
    .withIndex("by_userId_and_activeTurn_appSlug", q => q.eq("userId", userId).eq("activeTurn.appSlug", appSlug)).unique();
  if (workspace?.activeTurn) return { turn: workspace.activeTurn, workspaceId: workspace._id };
  const legacy = (await ctx.db.get("users", userId))?.agentTurn;
  return legacy?.appSlug === appSlug ? { turn: legacy } : null;
}

export async function findMessageTurn(ctx: Reader, { userId, messageId }: { userId: Id<"users">; messageId: string }): Promise<StoredTurn | null> {
  const workspace = await ctx.db.query("agentWorkspaces")
    .withIndex("by_userId_and_activeTurn_messageId", q => q.eq("userId", userId).eq("activeTurn.messageId", messageId)).unique();
  if (workspace?.activeTurn) return { turn: workspace.activeTurn, workspaceId: workspace._id };
  // Scheduled actions from before the rollout still use the original sandbox.
  const legacy = (await ctx.db.get("users", userId))?.agentTurn;
  return legacy?.messageId === messageId ? { turn: legacy } : null;
}

export function saveTurn(ctx: MutationCtx, userId: Id<"users">, stored: StoredTurn, turn?: Turn) {
  return stored.workspaceId
    ? ctx.db.patch("agentWorkspaces", stored.workspaceId, { activeTurn: turn })
    : ctx.db.patch("users", userId, { agentTurn: turn });
}
