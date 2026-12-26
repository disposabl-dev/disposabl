import { v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { platform as platformValidator } from "../states";
import { credentials, keyBytes } from "./core";

export type AppPlatform = Infer<typeof platformValidator>;

const VALID_PLATFORMS = new Set<AppPlatform>([
  "web",
  "android",
  "ios",
  "macos",
  "api",
  "mcp",
  "cli",
  "sdk",
  "claude-plugin",
  "codex-plugin",
]);

export const GOOGLE_CLOUD_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_CLOUD_OAUTH_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/cloud-platform",
] as const;

export function googleCloudFlowUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("googleCloud");
  const url = `${GOOGLE_CLOUD_AUTH_URL}?${new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    scope: GOOGLE_CLOUD_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  })}`;
  return { url };
}

export const notificationRequirementError = v.object({
  code: v.union(v.literal("google_cloud_not_connected"), v.literal("apns_not_connected")),
  platform: v.union(v.literal("android"), v.literal("ios")),
  title: v.string(),
  message: v.string(),
  action: v.union(v.literal("connect_google_cloud"), v.literal("configure_apns")),
  connectUrl: v.optional(v.string()),
  connectUrlError: v.optional(v.string()),
  cliCommand: v.string(),
  requiredFields: v.optional(v.array(v.string())),
});
export type NotificationRequirementError = Infer<typeof notificationRequirementError>;

export const notificationManifestSource = v.union(
  v.literal("local_manifest"),
  v.literal("github_manifest"),
  v.literal("app_record"),
);
export type NotificationManifestSource = Infer<typeof notificationManifestSource>;

export const notificationStatusView = v.object({
  appId: v.id("apps"),
  status: v.union(v.literal("enabled"), v.literal("disabled")),
  enabled: v.boolean(),
  platforms: v.array(platformValidator),
  manifestSource: notificationManifestSource,
  checks: v.object({
    web: v.object({ required: v.boolean(), ready: v.boolean() }),
    android: v.object({
      required: v.boolean(),
      ready: v.boolean(),
      email: v.optional(v.string()),
    }),
    ios: v.object({
      required: v.boolean(),
      ready: v.boolean(),
      teamId: v.optional(v.string()),
    }),
  }),
  errors: v.array(notificationRequirementError),
});
export type NotificationStatusView = Infer<typeof notificationStatusView>;

export function normalizeManifestPlatforms(raw: unknown): AppPlatform[] | null {
  if (!Array.isArray(raw)) return null;
  const out: AppPlatform[] = [];
  const seen = new Set<AppPlatform>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().toLowerCase() as AppPlatform;
    if (VALID_PLATFORMS.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.length > 0 ? out : null;
}

export function parseDisposablManifestPlatforms(rawJson: string): AppPlatform[] | null {
  try {
    const parsed = JSON.parse(rawJson) as { platforms?: unknown };
    return normalizeManifestPlatforms(parsed?.platforms);
  } catch {
    return null;
  }
}

export function hasApnsCredentials(apns: Doc<"connections">["apns"]): boolean {
  return Boolean(apns?.teamId && (apns.production || apns.sandbox));
}

export function evaluateNotificationRequirements(input: {
  platforms: readonly AppPlatform[];
  account: Doc<"connections"> | null;
  googleCloudConnectUrl?: string;
  googleCloudConnectUrlError?: string;
}): {
  checks: NotificationStatusView["checks"];
  errors: NotificationRequirementError[];
} {
  const androidRequired = input.platforms.includes("android");
  const iosRequired = input.platforms.includes("ios");
  const webRequired = input.platforms.includes("web") || (!androidRequired && !iosRequired);

  const googleCloud = input.account?.googleCloud;
  const apns = input.account?.apns;
  const androidReady = !androidRequired || Boolean(googleCloud);
  const iosReady = !iosRequired || hasApnsCredentials(apns);

  const errors: NotificationRequirementError[] = [];

  if (androidRequired && !googleCloud) {
    errors.push({
      code: "google_cloud_not_connected",
      platform: "android",
      title: "Google Cloud OAuth required for Android",
      message: input.googleCloudConnectUrl
        ? "Connect your Google Cloud account using the link below so Disposabl can provision Firebase Cloud Messaging for Android, then retry enabling notifications."
        : "Connect your Google Cloud account (with Cloud Platform / Firebase permissions) so Disposabl can provision Firebase Cloud Messaging for Android, then retry enabling notifications.",
      action: "connect_google_cloud",
      ...(input.googleCloudConnectUrl ? { connectUrl: input.googleCloudConnectUrl } : {}),
      ...(input.googleCloudConnectUrlError ? { connectUrlError: input.googleCloudConnectUrlError } : {}),
      cliCommand: "disposabl notifications connect-google",
    });
  }

  if (iosRequired && !hasApnsCredentials(apns)) {
    errors.push({
      code: "apns_not_connected",
      platform: "ios",
      title: "Apple Push Notifications (APNs) credentials required for iOS",
      message:
        "Save your Apple Team ID, APNs Key ID, and team-scoped APNs .p8 private key securely in Account Connections or via the CLI (never commit .p8 files to git), then retry enabling notifications.",
      action: "configure_apns",
      cliCommand: "disposabl auth connect-apns --team <TEAM_ID> --key <AuthKey_*.p8>",
      requiredFields: ["teamId", "keyId", "privateKey"],
    });
  }

  return {
    checks: {
      web: { required: webRequired, ready: true },
      android: {
        required: androidRequired,
        ready: androidReady,
        ...(googleCloud?.email ? { email: googleCloud.email } : {}),
      },
      ios: {
        required: iosRequired,
        ready: iosReady,
        ...(apns?.teamId ? { teamId: apns.teamId } : {}),
      },
    },
    errors,
  };
}
