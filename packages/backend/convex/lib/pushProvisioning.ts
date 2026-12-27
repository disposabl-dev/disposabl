import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { platform as platformValidator, pushCheckpoint, pushErrorCode } from "../states";
import { ascRequest, signAscJwt } from "./apple";
import { sealSecret, unsealSecret } from "./core";
import { SCOPES } from "./crypto";
import {
  googleApiRequest,
  pollGoogleOperation,
  resolveGoogleCloudAccessToken,
  type GoogleApiResponse,
  type GoogleCloudConn,
  type GoogleCloudTokensUpdate,
  type GoogleOperation,
} from "./googleCloud";

export type AppPlatform = Infer<typeof platformValidator>;
export type PushErrorCode = Infer<typeof pushErrorCode>;
export type PushCheckpoint = Infer<typeof pushCheckpoint>;
export type ProvisionFailure = {
  ok: false;
  code: PushErrorCode;
  retryable: boolean;
  message: string;
};
export type AndroidPushResult =
  | {
      ok: true;
      androidPush: NonNullable<Doc<"appConnections">["androidPush"]>;
      plainGoogleServicesJson: string;
    }
  | ProvisionFailure;
export type ApplePushResult =
  { ok: true; applePush: NonNullable<Doc<"appConnections">["applePush"]> } | ProvisionFailure;

const CRM = "https://cloudresourcemanager.googleapis.com/v3",
  SU = "https://serviceusage.googleapis.com/v1",
  FB = "https://firebase.googleapis.com/v1beta1";
const ANDROID_PKG_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/i,
  BUNDLE_ID_RE = /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;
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

const fail = (code: PushErrorCode, message: string, retryable = false): ProvisionFailure => ({
  ok: false,
  code,
  retryable,
  message,
});
const projectNumber = (name?: string) => /^projects\/(\d+)$/.exec(name?.trim() ?? "")?.[1];
const gcpProjectId = (slug: string) =>
  `disposabl-${
    slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 12) || "app"
  }-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`
    .replace(/-+/g, "-")
    .slice(0, 30);
const gcpDisplay = (name: string) => {
  const c = name
    .replace(/[^a-zA-Z0-9 '"!-]+/g, " ")
    .trim()
    .slice(0, 30);
  return c.length >= 4 ? c : "Disposabl App";
};
export const hasApnsCredentials = (apns: Doc<"connections">["apns"]) =>
  Boolean(apns?.teamId && (apns.production || apns.sandbox));

export function normalizePlatforms(raw: unknown): AppPlatform[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [
    ...new Set(
      raw
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim().toLowerCase() as AppPlatform)
        .filter((x) => VALID_PLATFORMS.has(x)),
    ),
  ];
  return out.length ? out : undefined;
}

export function parseDisposablManifest(
  rawJson: string,
): { platforms?: AppPlatform[]; bundleId?: string; packageName?: string } | null {
  try {
    const p = JSON.parse(rawJson) as { platforms?: unknown; id?: unknown; androidId?: unknown };
    const bundleId = typeof p?.id === "string" && p.id.trim() ? p.id.trim() : undefined,
      androidId =
        typeof p?.androidId === "string" && p.androidId.trim() ? p.androidId.trim() : undefined;
    return {
      platforms: normalizePlatforms(p?.platforms),
      bundleId,
      packageName: androidId ?? bundleId,
    };
  } catch {
    return null;
  }
}

function mapGoogleError(
  res: { status: number; code?: string; message: string },
  ctx: "gcp" | "firebase",
): ProvisionFailure {
  if (res.status === 401)
    return fail(
      "android_push_auth_revoked",
      "Google Cloud authorization expired. Reconnect Google Cloud and retry.",
    );
  if (
    ctx === "firebase" &&
    (res.status === 400 || res.status === 403) &&
    /terms|tos|service/i.test(res.message)
  )
    return fail(
      "android_push_firebase_terms_required",
      "Accept the Firebase Terms of Service once at https://console.firebase.google.com/ and retry.",
    );
  if (res.status === 429 || res.code === "RESOURCE_EXHAUSTED" || /quota|limit/i.test(res.message))
    return fail(
      "android_push_quota_exceeded",
      `Google Cloud project quota exceeded (${res.message}). Free up projects or request more quota, then retry.`,
    );
  if (res.status === 403)
    return fail(
      "android_push_permission_denied",
      `Google Cloud denied provisioning (${res.message}). Verify project creation and Firebase permissions.`,
    );
  return res.status >= 500 || res.status === 408
    ? fail("android_push_transient", res.message, true)
    : fail("android_push_error", res.message);
}

export async function provisionAndroidPush(input: {
  userId: Id<"users">;
  appId: Id<"apps">;
  appName: string;
  slug: string;
  packageName: string;
  googleCloud: GoogleCloudConn;
  existing?: Doc<"appConnections">["androidPush"];
  checkpoint?: PushCheckpoint;
  onRefreshTokens: (update: GoogleCloudTokensUpdate) => Promise<void>;
  onCheckpoint: (cp: PushCheckpoint) => Promise<void>;
}): Promise<AndroidPushResult> {
  const packageName = input.packageName.trim();
  if (!ANDROID_PKG_RE.test(packageName))
    return fail(
      "invalid_identifier",
      `Invalid Android package name "${packageName}". Set androidId in disposabl.json.`,
    );
  if (input.existing?.packageName === packageName && input.existing.googleServicesJson) {
    const plain = await unsealSecret(
      input.userId,
      SCOPES.appAndroidPush(input.appId),
      input.existing.googleServicesJson,
    );
    if (plain) return { ok: true, androidPush: input.existing, plainGoogleServicesJson: plain };
  }
  let token = await resolveGoogleCloudAccessToken(
    input.userId,
    input.googleCloud,
    input.onRefreshTokens,
  );
  if (!token)
    return fail(
      "android_push_auth_revoked",
      "Google Cloud authorization expired. Reconnect Google Cloud and retry.",
    );

  const call = async <T>(
    url: string,
    init?: { method?: "GET" | "POST"; body?: unknown },
  ): Promise<GoogleApiResponse<T>> => {
    const first = await googleApiRequest<T>(url, token!, init);
    if (!first.ok && first.status === 401) {
      const next = await resolveGoogleCloudAccessToken(
        input.userId,
        input.googleCloud,
        input.onRefreshTokens,
        { forceRefresh: true },
      );
      if (next) {
        token = next;
        return googleApiRequest<T>(url, token, init);
      }
    }
    return first;
  };
  const runLro = async <T>(
    origin: string,
    url: string,
    body: unknown,
  ): Promise<GoogleApiResponse<T>> => {
    const s = await call<GoogleOperation<T>>(url, { method: "POST", body });
    return s.ok ? pollGoogleOperation<T>(origin, s.data, token!) : s;
  };
  const reuse = input.existing?.packageName === packageName ? input.existing : undefined;
  const validCp =
    input.checkpoint &&
    (!input.checkpoint.accountKey || input.checkpoint.accountKey === input.googleCloud.subject)
      ? input.checkpoint
      : undefined;
  const cp: PushCheckpoint = {
    accountKey: input.googleCloud.subject,
    projectId: validCp?.projectId ?? reuse?.projectId,
    projectNumber: validCp?.projectNumber ?? reuse?.projectNumber,
    androidAppId: validCp?.androidAppId ?? reuse?.androidAppId,
  };

  const ensureProject = async (): Promise<
    { ok: true; projectId: string; projectNumber: string } | ProvisionFailure
  > => {
    if (cp.projectId && !cp.projectNumber) {
      const found = await call<{ name?: string }>(
        `${CRM}/projects/${encodeURIComponent(cp.projectId)}`,
      );
      if (found.ok) {
        cp.projectNumber = projectNumber(found.data.name);
        if (cp.projectNumber) await input.onCheckpoint(cp);
      } else if (found.status === 404 || found.status === 403) cp.projectId = undefined;
      else return mapGoogleError(found, "gcp");
    }
    if (!cp.projectId || !cp.projectNumber) {
      for (let attempt = 0; attempt < 2; attempt++) {
        cp.projectId ??= gcpProjectId(input.slug);
        await input.onCheckpoint(cp);
        const created = await runLro<{ name?: string }>(CRM, `${CRM}/projects`, {
          projectId: cp.projectId,
          displayName: gcpDisplay(input.appName),
        });
        if (!created.ok) {
          if (created.status === 409 && attempt === 0) {
            cp.projectId = undefined;
            continue;
          }
          return mapGoogleError(created, "gcp");
        }
        cp.projectNumber = projectNumber(created.data.name);
        if (!cp.projectNumber) {
          const fetched = await call<{ name?: string }>(
            `${CRM}/projects/${encodeURIComponent(cp.projectId)}`,
          );
          if (!fetched.ok) return mapGoogleError(fetched, "gcp");
          cp.projectNumber = projectNumber(fetched.data.name);
        }
        break;
      }
      if (!cp.projectId || !cp.projectNumber)
        return fail("android_push_error", "Google Cloud did not return a numeric project number.");
      await input.onCheckpoint(cp);
    }
    return { ok: true, projectId: cp.projectId, projectNumber: cp.projectNumber };
  };

  const reusedProject = Boolean(cp.projectId && cp.projectNumber);
  let proj = await ensureProject();
  if (!proj.ok) return proj;

  const enableApis = (num: string) =>
    runLro(SU, `${SU}/projects/${num}/services:batchEnable`, {
      serviceIds: ["firebase.googleapis.com", "fcm.googleapis.com"],
    });
  let su = await enableApis(proj.projectNumber);
  if (!su.ok && reusedProject && (su.status === 404 || su.status === 403)) {
    const check = await call<{ state?: string }>(
      `${CRM}/projects/${encodeURIComponent(proj.projectId)}`,
    );
    if (
      (!check.ok && (check.status === 404 || check.status === 403)) ||
      (check.ok && check.data.state === "DELETE_REQUESTED")
    ) {
      cp.projectId = cp.projectNumber = cp.androidAppId = undefined;
      proj = await ensureProject();
      if (!proj.ok) return proj;
      su = await enableApis(proj.projectNumber);
    }
  }
  if (!su.ok) return mapGoogleError(su, "gcp");

  const projectId = proj.projectId,
    encProj = encodeURIComponent(projectId);
  let projNum = proj.projectNumber;
  const fb = await runLro<{ projectNumber?: string }>(
    FB,
    `${FB}/projects/${encProj}:addFirebase`,
    {},
  );
  if (!fb.ok) {
    if (fb.status !== 409) return mapGoogleError(fb, "firebase");
    const exFb = await call<{ projectNumber?: string }>(`${FB}/projects/${encProj}`);
    if (!exFb.ok) return mapGoogleError(exFb, "firebase");
    if (exFb.data.projectNumber) projNum = String(exFb.data.projectNumber);
  } else if (fb.data.projectNumber) projNum = String(fb.data.projectNumber);
  cp.projectNumber = projNum;

  if (!cp.androidAppId) {
    const reg = await runLro<{ appId?: string }>(FB, `${FB}/projects/${encProj}/androidApps`, {
      displayName: input.appName.trim().slice(0, 64) || packageName,
      packageName,
    });
    if (reg.ok && reg.data.appId) cp.androidAppId = reg.data.appId;
    else if (!reg.ok && reg.status !== 409) return mapGoogleError(reg, "firebase");
    if (!cp.androidAppId) {
      const listed = await call<{ apps?: Array<{ appId?: string; packageName?: string }> }>(
        `${FB}/projects/${encProj}/androidApps`,
      );
      if (!listed.ok) return mapGoogleError(listed, "firebase");
      cp.androidAppId = listed.data.apps?.find((a) => a.packageName === packageName)?.appId;
    }
    if (!cp.androidAppId)
      return fail(
        "android_push_error",
        `Firebase did not return an Android app ID for ${packageName}.`,
      );
    await input.onCheckpoint(cp);
  }

  const cfg = await call<{ configFileContents?: string }>(
    `${FB}/projects/${encProj}/androidApps/${encodeURIComponent(cp.androidAppId)}/config`,
  );
  if (!cfg.ok) return mapGoogleError(cfg, "firebase");
  if (typeof cfg.data.configFileContents !== "string" || !cfg.data.configFileContents.trim())
    return fail("android_push_error", "Firebase returned an empty google-services.json config.");
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(
      Uint8Array.from(atob(cfg.data.configFileContents.replace(/\s+/g, "")), (c) =>
        c.charCodeAt(0),
      ),
    );
  } catch {
    return fail("android_push_error", "Firebase returned invalid base64 for google-services.json.");
  }
  return {
    ok: true,
    plainGoogleServicesJson: decoded,
    androidPush: {
      projectId,
      projectNumber: projNum,
      androidAppId: cp.androidAppId,
      packageName,
      googleServicesJson: await sealSecret(
        input.userId,
        SCOPES.appAndroidPush(input.appId),
        decoded,
      ),
    },
  };
}

function mapAppleError(
  res: { status: number; message: string },
  bundleId: string,
): ProvisionFailure {
  if (res.status === 401)
    return fail(
      "apple_push_auth_revoked",
      `App Store Connect API key is invalid or expired (${res.message}).`,
    );
  if (res.status === 403)
    return fail(
      "apple_push_permission_denied",
      `App Store Connect denied provisioning (${res.message}). Use a Team API key with Admin or App Manager role.`,
    );
  if (res.status === 409)
    return fail(
      "apple_push_bundle_id_taken",
      `Bundle ID "${bundleId}" is unavailable in App Store Connect (${res.message}). Update "id" in disposabl.json and retry.`,
    );
  return res.status === 429 || res.status >= 500
    ? fail("apple_push_transient", res.message, true)
    : fail("apple_push_error", res.message);
}

export async function provisionApplePush(input: {
  userId: Id<"users">;
  appName: string;
  bundleId: string;
  apns: NonNullable<Doc<"connections">["apns"]>;
  apple: Doc<"connections">["apple"];
  existing?: Doc<"appConnections">["applePush"];
  checkpoint?: PushCheckpoint;
  onCheckpoint: (cp: PushCheckpoint) => Promise<void>;
}): Promise<ApplePushResult> {
  const bundleId = input.bundleId.trim();
  if (!BUNDLE_ID_RE.test(bundleId))
    return fail(
      "invalid_identifier",
      `Invalid iOS Bundle ID "${bundleId}". Set id in disposabl.json.`,
    );
  if (input.existing?.bundleId === bundleId && input.existing.teamId === input.apns.teamId)
    return { ok: true, applePush: input.existing };
  if (!input.apple)
    return fail(
      "apple_push_asc_required",
      "Connect an App Store Connect Team API key in Connections so Disposabl can register your iOS Bundle ID and enable Push Notifications.",
    );
  let token: string;
  try {
    token = await signAscJwt(input.userId, input.apple);
  } catch (err) {
    return fail(
      "apple_push_auth_revoked",
      err instanceof Error ? err.message : "Could not sign App Store Connect JWT.",
    );
  }

  const validCp =
    input.checkpoint &&
    (!input.checkpoint.accountKey || input.checkpoint.accountKey === input.apple.issuerId)
      ? input.checkpoint
      : undefined;
  const resolveBundle = async () => {
    const listed = await ascRequest<{
      data?: Array<{ id?: string; attributes?: { identifier?: string } }>;
    }>(token, `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=10`);
    if (!listed.ok) return { ok: false as const, err: mapAppleError(listed, bundleId) };
    let id = listed.data.data?.find((b) => b.attributes?.identifier === bundleId)?.id;
    if (!id) {
      const created = await ascRequest<{ data?: { id?: string } }>(token, "/v1/bundleIds", {
        data: {
          type: "bundleIds",
          attributes: {
            identifier: bundleId,
            name:
              input.appName
                .replace(/[^a-zA-Z0-9 ]+/g, " ")
                .trim()
                .slice(0, 60) || "Disposabl App",
            platform: "IOS",
          },
        },
      });
      if (!created.ok) return { ok: false as const, err: mapAppleError(created, bundleId) };
      id = created.data.data?.id;
    }
    if (!id)
      return {
        ok: false as const,
        err: fail(
          "apple_push_error",
          `App Store Connect did not return a Bundle ID resource for ${bundleId}.`,
        ),
      };
    await input.onCheckpoint({ accountKey: input.apple!.issuerId, bundleResourceId: id });
    return { ok: true as const, id };
  };

  let bundleResourceId = validCp?.bundleResourceId;
  const reusedBundle = Boolean(bundleResourceId);
  if (!bundleResourceId) {
    const r = await resolveBundle();
    if (!r.ok) return r.err;
    bundleResourceId = r.id;
  }
  const hasPushCap = async (id: string) => {
    const caps = await ascRequest<{ data?: Array<{ attributes?: { capabilityType?: string } }> }>(
      token,
      `/v1/bundleIds/${encodeURIComponent(id)}/bundleIdCapabilities?limit=50`,
    );
    return caps.ok
      ? {
          ok: true as const,
          enabled: Boolean(
            caps.data.data?.some((c) => c.attributes?.capabilityType === "PUSH_NOTIFICATIONS"),
          ),
        }
      : { ok: false as const, res: caps };
  };
  let pre = await hasPushCap(bundleResourceId);
  if (!pre.ok && reusedBundle && pre.res.status === 404) {
    const r = await resolveBundle();
    if (!r.ok) return r.err;
    bundleResourceId = r.id;
    pre = await hasPushCap(bundleResourceId);
  }
  if (!pre.ok) return mapAppleError(pre.res, bundleId);
  if (!pre.enabled) {
    const created = await ascRequest<unknown>(token, "/v1/bundleIdCapabilities", {
      data: {
        type: "bundleIdCapabilities",
        attributes: { capabilityType: "PUSH_NOTIFICATIONS" },
        relationships: { bundleId: { data: { type: "bundleIds", id: bundleResourceId } } },
      },
    });
    if (!created.ok) {
      if (created.status !== 409) return mapAppleError(created, bundleId);
      const post = await hasPushCap(bundleResourceId);
      if (!post.ok) return mapAppleError(post.res, bundleId);
      if (!post.enabled)
        return fail(
          "apple_push_error",
          `App Store Connect rejected enabling Push Notifications (${created.message}).`,
        );
    }
  }
  return { ok: true, applePush: { bundleId, teamId: input.apns.teamId, bundleResourceId } };
}
