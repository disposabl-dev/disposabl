import { defineSchema, defineTable } from "convex/server";

export default defineSchema({
  // @convex-dev/auth account rows (convex/users.ts createUser).
  users: defineTable({}),
});
