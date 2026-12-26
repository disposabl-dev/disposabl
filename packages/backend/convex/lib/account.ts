import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ensure } from "./core";

export async function readAccount(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
}
