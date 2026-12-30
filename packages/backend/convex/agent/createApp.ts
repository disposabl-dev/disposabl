import { ConvexError, type Infer } from "convex/values";
import type { FxHostTool } from "libfx";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { STOPPED_TEXT } from "../components/agent/constants";
import { appFeature, platform } from "../states";

type CreateAppInput = {
  name: string;
  platforms: Infer<typeof platform>[];
  features?: Infer<typeof appFeature>[];
};

export function createAppTool(
  ctx: Pick<ActionCtx, "runAction">,
  userId: Id<"users">,
  userMessageId: string,
  isHalted: () => Promise<boolean>,
): FxHostTool<CreateAppInput> {
  return {
    name: "create_app",
    description:
      "Provision a new private Disposabl app with GitHub and Convex. Use only for a user request for a new hosted app. Call before implementation. Retrying the same name in this request returns the same app.",
    writes: true,
    idempotent: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 3, maxLength: 100 },
        platforms: {
          type: "array",
          items: { type: "string", enum: platform.members.map((m) => m.value) },
          minItems: 1,
        },
        features: {
          type: "array",
          items: { type: "string", enum: appFeature.members.map((m) => m.value) },
        },
      },
      required: ["name", "platforms"],
      additionalProperties: false,
    },
    execute: async ({ name, platforms, features }, { signal }) => {
      if ((await isHalted()) || signal.aborted) throw new ConvexError(STOPPED_TEXT);
      // A workflow continuation gets a new assistant message and tool call id.
      // The initiating user message stays the same across yields and retries.
      return ctx.runAction(internal.apps.internal.create, {
        userId,
        name: name.trim(),
        platforms,
        ...(features && { features }),
        visibility: "private",
        idempotencyKey: `chat:${userMessageId}:${name.trim().toLowerCase()}`,
      });
    },
  };
}
