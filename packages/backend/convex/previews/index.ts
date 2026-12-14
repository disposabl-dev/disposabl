import { getAuthUserId } from "@convex-dev/auth/server";
import { query } from "../_generated/server";
import { getArgs, getPreview, getResult } from "./internal";

export const get = query({
  args: getArgs,
  returns: getResult,
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    return userId ? getPreview(ctx, { ...args, userId }) : null;
  },
});
