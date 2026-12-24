import { v } from "convex/values";
import { internalMutation, internalQuery } from "../../_generated/server";

const sandboxDocValidator = v.object({
  _id: v.id("cubicleSandboxesV2"),
  _creationTime: v.number(),
  ownerId: v.string(),
  key: v.string(),
  boxId: v.string(),
  boxName: v.string(),
  org: v.optional(v.string()),
  status: v.string(),
  snapshotId: v.optional(v.string()),
  size: v.optional(v.string()),
  memorySaved: v.optional(v.boolean()),
  failure: v.optional(v.string()),
  previewPort: v.optional(v.number()),
  previewUrl: v.optional(v.string()),
  previewToken: v.optional(v.string()),
  previewBrowserUrl: v.optional(v.string()),
  previewExpiresAt: v.optional(v.string()),
  sshHost: v.optional(v.string()),
  sshCommand: v.optional(v.string()),
  sshHostKey: v.optional(v.string()),
  updatedAt: v.number(),
});

export const get = internalQuery({
  args: { ownerId: v.string(), key: v.string() },
  returns: v.union(sandboxDocValidator, v.null()),
  handler: async (ctx, { ownerId, key }) =>
    ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", ownerId).eq("key", key))
      .unique(),
});

export const getLatestForOwner = internalQuery({
  args: { ownerId: v.string() },
  returns: v.union(sandboxDocValidator, v.null()),
  handler: async (ctx, { ownerId }) => {
    const rows = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", ownerId))
      .collect();
    if (rows.length === 0) return null;
    rows.sort((a, b) => b.updatedAt - a.updatedAt);
    return rows[0] ?? null;
  },
});

export const migrateKey = internalMutation({
  args: { id: v.id("cubicleSandboxesV2"), key: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, key }) => {
    const doc = await ctx.db.get("cubicleSandboxesV2", id);
    if (!doc) return null;
    const collision = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", doc.ownerId).eq("key", key))
      .unique();
    if (collision && collision._id !== id) {
      await ctx.db.delete("cubicleSandboxesV2", id);
      return null;
    }
    await ctx.db.patch("cubicleSandboxesV2", id, { key, updatedAt: Date.now() });
    return null;
  },
});

export const upsert = internalMutation({
  args: {
    ownerId: v.string(),
    key: v.string(),
    boxId: v.string(),
    boxName: v.string(),
    org: v.optional(v.string()),
    status: v.string(),
    snapshotId: v.optional(v.string()),
    size: v.optional(v.string()),
    memorySaved: v.optional(v.boolean()),
    failure: v.optional(v.string()),
    sshHost: v.optional(v.string()),
    sshCommand: v.optional(v.string()),
    sshHostKey: v.optional(v.string()),
  },
  returns: v.id("cubicleSandboxesV2"),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    const updatedAt = Date.now();
    if (existing) {
      await ctx.db.patch("cubicleSandboxesV2", existing._id, { ...args, updatedAt });
      return existing._id;
    }
    return ctx.db.insert("cubicleSandboxesV2", { ...args, updatedAt });
  },
});

export const setState = internalMutation({
  args: {
    ownerId: v.string(),
    key: v.string(),
    status: v.string(),
    memorySaved: v.optional(v.boolean()),
    failure: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { ownerId, key, status, memorySaved, failure }) => {
    const existing = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", ownerId).eq("key", key))
      .unique();
    if (!existing) return null;
    await ctx.db.patch("cubicleSandboxesV2", existing._id, {
      status,
      ...(memorySaved !== undefined ? { memorySaved } : {}),
      ...(failure !== undefined ? { failure } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const setPreview = internalMutation({
  args: {
    ownerId: v.string(),
    key: v.string(),
    previewPort: v.number(),
    previewUrl: v.string(),
    previewToken: v.string(),
    previewBrowserUrl: v.string(),
    previewExpiresAt: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", args.ownerId).eq("key", args.key))
      .unique();
    if (!existing) return null;
    await ctx.db.patch("cubicleSandboxesV2", existing._id, {
      previewPort: args.previewPort,
      previewUrl: args.previewUrl,
      previewToken: args.previewToken,
      previewBrowserUrl: args.previewBrowserUrl,
      previewExpiresAt: args.previewExpiresAt,
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const remove = internalMutation({
  args: { ownerId: v.string(), key: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerId, key }) => {
    const existing = await ctx.db
      .query("cubicleSandboxesV2")
      .withIndex("by_ownerId_key", (q) => q.eq("ownerId", ownerId).eq("key", key))
      .unique();
    if (existing) await ctx.db.delete("cubicleSandboxesV2", existing._id);
    return null;
  },
});
