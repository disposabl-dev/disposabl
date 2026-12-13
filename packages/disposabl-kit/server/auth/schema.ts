import { defineTable } from "convex/server";
import { v } from "convex/values";

export const authTables = {
  users: defineTable({
    provider: v.optional(v.union(v.literal("google"), v.literal("apple"))),
    verifiedEmail: v.optional(v.string()),
  }),
  desktopRequests: defineTable({
    publicKey: v.bytes(),
    proofHash: v.string(),
    codeHash: v.string(),
    attempts: v.number(),
    expiresAt: v.number(),
    approval: v.optional(v.object({ sealed: v.bytes(), userId: v.id("users") })),
  }),
};
