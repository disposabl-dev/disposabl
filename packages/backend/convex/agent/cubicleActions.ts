"use node";

import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { CubicleClient, CUBICLE_DEFAULT_API_URL } from "./cubicleClient";

export const stopBox = internalAction({
  args: { ownerId: v.string(), key: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerId, key }): Promise<null> => {
    const apiKey = env.CUBICLE_API_KEY?.trim() || "";
    if (!apiKey) return null;
    const row = await ctx.runQuery(internal.agent.cubicleStore.get, { ownerId, key });
    if (!row?.boxId || row.status === "paused") return null;

    const client = new CubicleClient({
      apiKey,
      apiUrl: env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL,
      org: env.CUBICLE_ORG?.trim() || undefined,
    });

    // Remove ephemeral per-user secrets from tmpfs before pausing RAM state.
    await client
      .execCommand(row.boxId, {
        argv: ["sh", "-c", "rm -f /dev/shm/disposabl-env.sh /dev/shm/.peach-init.key"],
        timeoutSeconds: 15,
      })
      .catch(() => {});

    const paused = await client.pauseBox(row.boxId, { includeMemory: true, wait: true }).catch(() => null);
    if (paused) {
      await ctx.runMutation(internal.agent.cubicleStore.setState, {
        ownerId,
        key,
        status: paused.state,
        memorySaved: paused.memorySaved,
        failure: paused.failure ?? undefined,
      });
    }
    return null;
  },
});
