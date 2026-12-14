import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { requireConnections } from "../connections/required";
import schema from "../schema";
import { provision } from "./provision";

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };

export const create = internalAction({
  platforms: true,
  description: "Create an app with a private GitHub repository and a Convex project, and return its ID.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const name = args.name.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const { userId, platforms = [], features } = args;
    const connections = await requireConnections(ctx, userId);
    return provision(ctx, connections, {
      userId,
      name,
      platforms: [...new Set(["web" as const, ...platforms])],
      features: features && [...new Set(features)],
    });
  },
});
