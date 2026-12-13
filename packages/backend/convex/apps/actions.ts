import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { platform } from "../schema";

export const createFields = { name: v.string(), platforms: v.optional(v.array(platform)) };
const args = { userId: v.id("users"), ...createFields };

// The web client and the authenticated HTTP/MCP action share this handler.
// Keep the Node dependencies out of the kit's HTTP router bundle.
export async function createApp(ctx: ActionCtx, input: ObjectType<typeof args>): Promise<Id<"apps">> {
  const name = input.name.trim();
  const length = [...name].length;
  if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
    throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
  }
  const { userId, platforms = ["android", "ios", "macos"] } = input;
  const resources = await ctx.runAction(internal.apps.provision.createResources, { userId, name });
  return ctx.runMutation(internal.apps.internal.save, {
    userId,
    name,
    platforms: [...new Set<typeof platform.type>(["web", ...platforms])],
    ...resources,
  });
}

export const create = internalAction({
  platforms: true,
  description:
    "Create an app with a private GitHub repository and a Convex project in your connected accounts.",
  args,
  returns: v.id("apps"),
  handler: createApp,
});
