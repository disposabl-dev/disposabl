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

const ANALYTICS_SETTLE_TIMEOUT_MS = 12_000;
export const POSTHOG_GATE_MARKER = "[[disposabl:connections:posthog]]";
export const POSTHOG_RECONNECT_MARKER = "[[disposabl:connections:posthog:reconnect]]";

export function createAppTool(
  ctx: Pick<ActionCtx, "runAction" | "runQuery">,
  userId: Id<"users">,
  userMessageId: string | (() => string),
  isHalted: () => Promise<boolean>,
): FxHostTool<CreateAppInput> {
  const currentUserMessageId = () =>
    typeof userMessageId === "function" ? userMessageId() : userMessageId;
  return {
    name: "create_app",
    description:
      "Provision a new private Disposabl app with GitHub and Convex (and automatic PostHog setup when features includes 'analytics'). Use only for a user request for a new hosted app. Call before implementation. Retrying the same name in this request returns the same app.",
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
      // The active user message stays the same across yields and retries, and
      // advances when a steered follow-up message arrives mid-turn.
      const app = await ctx.runAction(internal.apps.internal.create, {
        userId,
        name: name.trim(),
        platforms,
        ...(features && { features }),
        visibility: "private",
        idempotencyKey: `chat:${currentUserMessageId()}:${name.trim().toLowerCase()}`,
      });
      if (!features?.includes("analytics") || app.status !== "ready") {
        return app;
      }

      // Wait briefly for automatic PostHog provisioning scheduled on SECRETS_SYNCED to settle
      // (enabled, pending_connection, or auto-disabled on PostHog project limit) without ever
      // failing app creation.
      let analyticsStatus = await ctx
        .runQuery(internal.analytics.internal.status, { userId, appId: app.appId })
        .catch(() => null);
      const deadline = Date.now() + ANALYTICS_SETTLE_TIMEOUT_MS;
      for (
        let delay = 250;
        analyticsStatus &&
        analyticsStatus.featureEnabled &&
        !analyticsStatus.enabled &&
        analyticsStatus.account.posthogConnected &&
        !analyticsStatus.error &&
        Date.now() < deadline;
        delay = Math.min(1_000, Math.round(delay * 1.5))
      ) {
        if ((await isHalted()) || signal.aborted) break;
        await new Promise((r) => setTimeout(r, delay));
        analyticsStatus = await ctx
          .runQuery(internal.analytics.internal.status, { userId, appId: app.appId })
          .catch(() => analyticsStatus);
      }

      if (!analyticsStatus) return app;
      // Refresh app view if PostHog project limit automatically disabled "analytics" from features.
      const latestApp =
        !analyticsStatus.featureEnabled && app.features.includes("analytics")
          ? ((await ctx
              .runQuery(internal.apps.internal.get, { userId, appId: app.appId })
              .catch(() => null)) ?? {
              ...app,
              features: app.features.filter((f) => f !== "analytics"),
            })
          : app;

      const gateMarker =
        analyticsStatus.error?.code === "posthog_auth_revoked"
          ? POSTHOG_RECONNECT_MARKER
          : analyticsStatus.status === "pending_connection" ||
              analyticsStatus.error?.code === "posthog_not_connected"
            ? POSTHOG_GATE_MARKER
            : undefined;
      return {
        ...latestApp,
        analytics: {
          status: analyticsStatus.status,
          enabled: analyticsStatus.enabled,
          featureEnabled: analyticsStatus.featureEnabled,
          ...(analyticsStatus.project ? { project: analyticsStatus.project } : {}),
          convexIntegrations: analyticsStatus.convexIntegrations,
          ...(analyticsStatus.error ? { error: analyticsStatus.error } : {}),
          ...(gateMarker ? { gateMarker } : {}),
        },
      };
    },
  };
}
