"use node";
import { sendNative } from "@disposabl/kit/server/notifications/native";
import {
  pushRequest,
  result,
  type Result,
} from "@disposabl/kit/server/notifications/schema";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { signApnsJwt } from "../lib/apple";
import { resolveGoogleCloudAccessToken } from "../lib/googleCloud";
import { siteUrlFromCloudIssuer } from "../lib/relay";

export const send = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    issuer: v.string(),
    message: pushRequest,
  },
  returns: result,
  handler: async (ctx, { userId, appId, issuer, message }): Promise<Result> => {
    const data = await ctx.runQuery(
      internal.notifications.internal.getContext,
      { userId, appId },
    );
    const unavailable: Result = { status: "failed", code: "provider_disabled" };
    const expectedSite = siteUrlFromCloudIssuer(issuer);
    if (
      !expectedSite ||
      data?.app.state.kind !== "ready" ||
      data.app.state.convex.siteUrl !== expectedSite
    )
      return unavailable;
    const ios = message.endpoint.platform === "ios";
    const provider = data.rows.find(
      (r) => r.provider === (ios ? "applePush" : "androidPush"),
    );
    if (provider?.state.kind !== "ready")
      return provider &&
        ["retry_wait", "provisioning"].includes(provider.state.kind)
        ? { status: "retry", code: "provider_pending" }
        : unavailable;
    if (message.endpoint.platform === "ios") {
      const apple = data.appConn?.applePush;
      const apns = data.account?.apns;
      const env = message.endpoint.environment;
      if (
        !apple ||
        apple.bundleId !== provider.state.targetId ||
        !apns ||
        apple.teamId !== apns.teamId ||
        !apns[env]
      )
        return { status: "failed", code: "check_apns_" + env };
      return sendNative(message, {
        platform: "ios",
        bundleId: apple.bundleId,
        jwt: await signApnsJwt(userId, apns, env),
      });
    }
    const android = data.appConn?.androidPush;
    let account = data.account?.googleCloud;
    if (
      !android ||
      android.packageName !== provider.state.targetId ||
      !account ||
      message.endpoint.platform !== "android"
    )
      return unavailable;
    const deadline = Date.now() + 35_000;
    for (const forceRefresh of [false, true]) {
      if (Date.now() >= deadline) {
        return { status: "retry", code: "provider_timeout" };
      }
      const current = account;
      const accessToken = await resolveGoogleCloudAccessToken(
        userId,
        current,
        async (update) => {
          const changed = await ctx.runMutation(
            internal.connections.internal.updateGoogleCloudTokens,
            {
              userId,
              subject: current.subject,
              expectedAccessToken: current.accessToken,
              ...update,
            },
          );
          if (changed) account = { ...current, ...update };
        },
        { forceRefresh },
      );
      if (!accessToken) break;
      if (Date.now() >= deadline) {
        return { status: "retry", code: "provider_timeout" };
      }
      const sent = await sendNative(message, {
        platform: "android",
        projectId: android.projectId,
        packageName: android.packageName,
        accessToken,
      });
      if (sent.code !== "UNAUTHENTICATED") return sent;
    }
    return { status: "failed", code: "reconnect_google_cloud" };
  },
});
