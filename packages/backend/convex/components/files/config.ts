import { v } from "convex/values";

export const fileEnv = {
  B2_BUCKET: v.optional(v.string()),
  B2_ENDPOINT: v.optional(v.string()),
  B2_ACCESS_KEY_ID: v.optional(v.string()),
  B2_SECRET_ACCESS_KEY: v.optional(v.string()),
  R2_BUCKET: v.optional(v.string()),
  R2_ENDPOINT: v.optional(v.string()),
  R2_ACCESS_KEY_ID: v.optional(v.string()),
  R2_SECRET_ACCESS_KEY: v.optional(v.string()),
};
