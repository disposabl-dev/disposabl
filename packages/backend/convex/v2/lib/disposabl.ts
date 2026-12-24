"use node";

import { ConvexError } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { resolveGithubToken } from "../../lib/github";
import { resolveConvexToken } from "../../lib/convex";
import { checkCredits } from "./budget";

const GH_CRED_HELPER =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

// The worker runs only after sendMessage has committed the user message.
export async function prepareTurn(ctx: ActionCtx, userId: Id<"users">) {
  await checkCredits(ctx, userId);
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const github = saved?.github;
  if (!github) throw new ConvexError("Connect GitHub to continue.");
  const gh = await resolveGithubToken(userId, github, async (tokens) => {
    await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
      userId,
      installationId: github.installationId,
      ...tokens,
    });
  }).catch(() => null);
  if (!gh) throw new ConvexError("Reconnect GitHub to continue.");
  if (!saved.convex) throw new ConvexError("Connect Convex to continue.");
  const cx = await resolveConvexToken(userId, saved.convex).catch(() => null);
  if (!cx) throw new ConvexError("Reconnect Convex to continue.");

  // No persistent login files. Mint the managed key only on first shell use.
  return async (): Promise<Record<string, string>> => {
    const key = await ctx.runAction(internal.platformKeys.issueV2, { userId });
    return {
      DISPOSABL_API_KEY: key.apiKey,
      DISPOSABL_API_ORIGIN: key.origin,
      GH_TOKEN: gh,
      GITHUB_TOKEN: gh,
      CONVEX_OVERRIDE_ACCESS_TOKEN: cx,
      CONVEX_ACCESS_TOKEN: cx,
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_1: GH_CRED_HELPER,
      PEACH_AGENT: "1",
    };
  };
}
