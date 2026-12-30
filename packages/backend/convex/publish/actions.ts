"use node";

import {
  applyAppleChanges,
  ensureAppleWebhook,
  fetchFullAppleAppSnapshot,
  findAppleAppByBundleId,
  performAppleStoreAction,
  pollAppleStatus,
  type AppleChangePlanItem,
  type AppleCredentials,
  type AppleFullSnapshot,
} from "@disposabl/store-clients/apple";
import {
  applyPlayChanges,
  fetchFullPlayAppSnapshot,
  performPlayStoreAction,
  pollPlayStatus,
  verifyPlayPackageAccess,
  type PlayChangePlanItem,
  type PlayFullSnapshot,
} from "@disposabl/store-clients/play";
import {
  APPLE_PLATFORMS,
  classifyChangePolicy,
  mapAppleReviewSubmissionStateToLifecycle,
  mapAppleStateToChangeLifecycle,
  type ApplePlatform,
  type PublishSubjectType,
} from "@disposabl/store-clients/policies";
import { randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../_generated/server";
import { sealSecret } from "../lib/core";
import { SCOPES, unsealOrThrow } from "../lib/crypto";
import { appGithub, readGithubDisposablManifest, resolveGithubInstallationId } from "../lib/github";
import { parseDisposablManifest } from "../lib/pushProvisioning";
import {
  publishEventSource,
  publishStoreKind,
  type publishSubjectType,
} from "../states";
import {
  connectResultView,
  dryRunResultView,
  notificationEmailForToken,
  previewUrlsForApp,
  storeActionArg,
  syncResultView,
  uploadMediaResultView,
  validateStagedChangesLocal,
  type ConnectResult,
  type DryRunResult,
  type StoreActionArg,
  type SyncResult,
  type UploadMediaResult,
} from "./shared";

const MAX_PUBLISH_MEDIA_BYTES = 10 * 1024 * 1024;

function detectAllowedMediaMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // ISO BMFF (MP4 / QuickTime MOV): ....ftyp
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

type SubmissionStatus = "submitted" | "reviewing" | "approved" | "rolling_out" | "live" | "rejected";

function randomToken(bytes = 12): string {
  return randomBytes(bytes).toString("hex");
}

function publicWebhookOrigin(): string {
  return env.CONVEX_SITE_URL.replace(/\/+$/, "");
}

async function resolveIdentifierFromRepo(
  app: Doc<"apps">,
  account: Doc<"connections"> | null,
  store: "apple" | "play",
): Promise<string | undefined> {
  const gh = appGithub(app);
  const installId = resolveGithubInstallationId(gh, account);
  if (!gh || !installId) return undefined;
  const fetched = await readGithubDisposablManifest(installId, gh.owner, gh.repoName);
  const parsed = fetched ? parseDisposablManifest(fetched.raw) : null;
  return store === "apple" ? parsed?.bundleId : parsed?.packageName;
}

async function unsealAppleCreds(
  userId: Id<"users">,
  account: Doc<"connections"> | null,
): Promise<AppleCredentials> {
  if (!account?.apple) {
    throw new ConvexError(
      "Connect your Apple App Store Connect API key in Disposabl Connections first.",
    );
  }
  const privateKeyPem = await unsealOrThrow(
    userId,
    SCOPES.appleApiKey,
    account.apple.apiKey,
    "Apple App Store Connect API key",
  );
  return {
    issuerId: account.apple.issuerId,
    keyId: account.apple.keyId,
    privateKeyPem,
  };
}

async function unsealPlaySa(
  userId: Id<"users">,
  account: Doc<"connections"> | null,
): Promise<string> {
  if (!account?.play) {
    throw new ConvexError("Connect your Google Play Service Account in Disposabl Connections first.");
  }
  return unsealOrThrow(userId, SCOPES.play, account.play.serviceAccount, "Google Play service account");
}

function mapAppleLifecycleToSubmissionStatus(
  rawState: string | undefined,
  isReviewSub = false,
): SubmissionStatus | null {
  if (!rawState) return null;
  const mapped = isReviewSub
    ? mapAppleReviewSubmissionStateToLifecycle(rawState)
    : mapAppleStateToChangeLifecycle(rawState);
  if (mapped === "live") return "live";
  if (mapped === "approved") return "approved";
  if (mapped === "reviewing") return "reviewing";
  if (mapped === "rejected") return "rejected";
  if (mapped === "waiting_for_review") return "submitted";
  return null;
}

function extractAppleReconcileSubmissions(snap: AppleFullSnapshot) {
  const out: Array<{
    targetKey: string;
    subjectType: PublishSubjectType;
    label: string;
    status: SubmissionStatus;
    rawStoreState?: string;
    rolloutPercent?: number;
  }> = [];

  for (const ver of snap.versions) {
    const phased = ver.phasedRelease;
    let status = mapAppleLifecycleToSubmissionStatus(ver.state, false);
    let rolloutPercent: number | undefined;
    if (status === "live" && phased?.phasedReleaseState === "ACTIVE") {
      status = "rolling_out";
      const day = phased.currentDayNumber ?? 1;
      rolloutPercent = [1, 2, 5, 10, 20, 50, 100][Math.min(Math.max(day - 1, 0), 6)];
    }
    if (!status) continue;
    out.push({
      targetKey: `apple:version:${ver.id}`,
      subjectType: "app_version",
      label: `${ver.platform === "MAC_OS" ? "macOS" : "iOS"} ${ver.versionString}`,
      status,
      rawStoreState: ver.state,
      ...(rolloutPercent !== undefined ? { rolloutPercent } : {}),
    });
  }

  for (const rs of snap.reviewSubmissions) {
    const status = mapAppleLifecycleToSubmissionStatus(rs.state, true);
    if (!status) continue;
    const primaryType: PublishSubjectType = rs.subjectTypes?.[0] ?? "app_version";
    // Avoid duplicating version rows unless it contains non-version items (events, custom product pages, experiments, background assets)
    if (primaryType === "app_version" && snap.versions.length > 0) continue;
    out.push({
      targetKey: `apple:submission:${rs.id}`,
      subjectType: primaryType,
      label: `Apple ${primaryType.replaceAll("_", " ")} (${rs.platform ?? "IOS"})`,
      status,
      rawStoreState: rs.state,
    });
  }
  return out;
}

function extractPlayReconcileSubmissions(snap: PlayFullSnapshot) {
  const out: Array<{
    targetKey: string;
    subjectType: PublishSubjectType;
    label: string;
    status: SubmissionStatus;
    rawStoreState?: string;
    rolloutPercent?: number;
  }> = [];

  for (const tr of snap.tracks) {
    const rel = tr.releases[0];
    if (!rel || !rel.status || rel.status === "draft") continue;
    const status: SubmissionStatus =
      rel.status === "completed"
        ? "live"
        : rel.status === "inProgress"
          ? "rolling_out"
          : rel.status === "halted"
            ? "rejected"
            : "submitted";
    const verLabel = rel.name || rel.versionCodes[0] || tr.track;
    out.push({
      targetKey: `play:track:${tr.track}:${rel.versionCodes.join(",") || "latest"}`,
      subjectType: "track_rollout",
      label: `Google Play ${tr.track} (${verLabel})`,
      status,
      rawStoreState: rel.status,
      ...(rel.userFraction !== undefined
        ? { rolloutPercent: Math.round(rel.userFraction * 100) }
        : {}),
    });
  }
  return out;
}

async function runAppleSync(
  ctx: ActionCtx,
  params: {
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    identifier: string;
    source: "api" | "apple_api";
  },
): Promise<ConnectResult> {
  const urls = previewUrlsForApp(params.app._id);
  const creds = await unsealAppleCreds(params.app.userId, params.account);
  const emailToken = params.appConn?.appleStore?.emailToken ?? randomToken();
  const notificationEmail = notificationEmailForToken(emailToken);

  const lookup = await findAppleAppByBundleId(creds, params.identifier);
  if (!lookup.ok) {
    await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: params.app._id,
      store: "apple",
      identifier: params.identifier,
      status: "error",
      errorMessage: lookup.errorMessage ?? "App Store Connect lookup failed.",
      appleStoreConn: {
        ...params.appConn?.appleStore,
        bundleId: params.identifier,
        emailToken,
      },
      source: params.source,
      eventTitle: "App Store Connect sync failed",
      eventBody: lookup.errorMessage,
    });
    return {
      ok: false,
      store: "apple",
      status: "error",
      identifier: params.identifier,
      ...(notificationEmail ? { notificationEmail } : {}),
      previewUrl: urls.appStore,
      message: lookup.errorMessage ?? "App Store Connect lookup failed.",
    };
  }

  if (!lookup.found || !lookup.app) {
    await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: params.app._id,
      store: "apple",
      identifier: params.identifier,
      status: "unlinked",
      appleStoreConn: {
        bundleId: params.identifier,
        emailToken,
      },
      source: params.source,
      eventTitle: `App "${params.identifier}" not created in App Store Connect yet`,
      eventBody:
        "Stage your metadata & screenshots in Disposabl now, then create the app record once in App Store Connect (see /docs/publishing) and reconnect.",
    });
    return {
      ok: true,
      store: "apple",
      status: "unlinked",
      identifier: params.identifier,
      ...(notificationEmail ? { notificationEmail } : {}),
      previewUrl: urls.appStore,
      message: `No App Store Connect app found for bundle ID "${params.identifier}". Create it once in App Store Connect (see /docs/publishing), then re-run connect.`,
    };
  }

  const externalId = lookup.app.externalId;
  const snap = await fetchFullAppleAppSnapshot(creds, externalId);

  // Register/refresh Apple webhook with a per-app routing token + sealed secret on `appConnections.appleStore`
  const webhookToken = params.appConn?.appleStore?.webhookToken ?? randomToken(16);
  const webhookUrl = `${publicWebhookOrigin()}/webhooks/apple?token=${encodeURIComponent(webhookToken)}`;
  let webhookSecretPlain: string;
  if (params.appConn?.appleStore?.webhookSecret) {
    webhookSecretPlain = await unsealOrThrow(
      params.app.userId,
      SCOPES.appAppleWebhook(params.app._id),
      params.appConn.appleStore.webhookSecret,
      "Apple webhook secret",
    );
  } else {
    webhookSecretPlain = `whsec_${randomToken(24)}`;
  }
  const sealedWebhookSecret = await sealSecret(
    params.app.userId,
    SCOPES.appAppleWebhook(params.app._id),
    webhookSecretPlain,
  );
  const wh = await ensureAppleWebhook(creds, {
    appId: externalId,
    url: webhookUrl,
    secret: webhookSecretPlain,
    name: `Disposabl (${params.app.state.slug})`,
    existingWebhookId: params.appConn?.appleStore?.webhookId,
  });

  await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
    appId: params.app._id,
    store: "apple",
    identifier: params.identifier,
    status: "connected",
    externalId,
    snapshotJson: JSON.stringify(snap),
    appleStoreConn: {
      bundleId: params.identifier,
      externalId,
      ...(wh.ok ? { webhookId: wh.webhookId } : params.appConn?.appleStore?.webhookId ? { webhookId: params.appConn.appleStore.webhookId } : {}),
      webhookToken,
      webhookSecret: sealedWebhookSecret,
      ...(!wh.ok ? { webhookWarning: wh.warning } : {}),
      emailToken,
    },
    reconcileSubmissions: extractAppleReconcileSubmissions(snap),
    source: params.source,
    eventTitle: `Synced App Store Connect (${snap.app.name || params.identifier})`,
  });

  return {
    ok: true,
    store: "apple",
    status: "connected",
    identifier: params.identifier,
    externalId,
    webhookActive: wh.ok,
    ...(!wh.ok ? { webhookWarning: wh.warning } : {}),
    ...(notificationEmail ? { notificationEmail } : {}),
    previewUrl: urls.appStore,
    message: `Connected to App Store Connect app "${snap.app.name || params.identifier}" (${externalId}).`,
  };
}

async function runPlaySync(
  ctx: ActionCtx,
  params: {
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    identifier: string;
    source: "api" | "play_api";
  },
): Promise<ConnectResult> {
  const urls = previewUrlsForApp(params.app._id);
  const sa = await unsealPlaySa(params.app.userId, params.account);
  const emailToken = params.appConn?.playStore?.emailToken ?? randomToken();
  const notificationEmail = notificationEmailForToken(emailToken);

  const check = await verifyPlayPackageAccess(sa, params.identifier);
  if (!check.ok) {
    const isNotCreated =
      check.errorCode === "NOT_FOUND" ||
      check.errorCode === "HTTP_404" ||
      (check.errorMessage ?? "").toLowerCase().includes("package not found");

    await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: params.app._id,
      store: "play",
      identifier: params.identifier,
      status: isNotCreated ? "unlinked" : "error",
      errorMessage: check.errorMessage ?? "Google Play verification failed.",
      playStoreConn: {
        ...params.appConn?.playStore,
        packageName: params.identifier,
        emailToken,
      },
      source: params.source,
      eventTitle: isNotCreated
        ? `App "${params.identifier}" not created in Google Play Console yet`
        : "Google Play sync failed",
      eventBody: check.errorMessage,
    });
    return {
      ok: isNotCreated,
      store: "play",
      status: isNotCreated ? "unlinked" : "error",
      identifier: params.identifier,
      ...(notificationEmail ? { notificationEmail } : {}),
      previewUrl: urls.playStore,
      message: isNotCreated
        ? `Package "${params.identifier}" does not exist on Google Play yet. Create it once in Play Console (see /docs/publishing), then re-run connect.`
        : check.errorMessage ?? "Google Play access failed.",
    };
  }

  const snap = await fetchFullPlayAppSnapshot(sa, params.identifier);
  await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
    appId: params.app._id,
    store: "play",
    identifier: params.identifier,
    status: "connected",
    externalId: params.identifier,
    snapshotJson: JSON.stringify(snap),
    playStoreConn: {
      packageName: params.identifier,
      ...(params.appConn?.playStore?.managedPublishingDetected !== undefined
        ? { managedPublishingDetected: params.appConn.playStore.managedPublishingDetected }
        : {}),
      emailToken,
    },
    reconcileSubmissions: extractPlayReconcileSubmissions(snap),
    source: params.source,
    eventTitle: `Synced Google Play (${params.identifier})`,
  });

  return {
    ok: true,
    store: "play",
    status: "connected",
    identifier: params.identifier,
    externalId: params.identifier,
    ...(notificationEmail ? { notificationEmail } : {}),
    previewUrl: urls.playStore,
    message: `Connected to Google Play package "${params.identifier}".${notificationEmail ? ` Add ${notificationEmail} in Play Console email notifications for instant review status & comments.` : ""}`,
  };
}

export const connectStoreNode = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    identifier: v.optional(v.string()),
  },
  returns: connectResultView,
  handler: async (ctx, args): Promise<ConnectResult> => {
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId: args.userId,
      appId: args.appId,
    });
    if (!data) throw new ConvexError("App not found or access denied.");

    const existingId =
      args.store === "apple"
        ? data.appConn?.appleStore?.bundleId ?? data.appConn?.applePush?.bundleId
        : data.appConn?.playStore?.packageName ?? data.appConn?.androidPush?.packageName;
    const identifier =
      args.identifier?.trim() ||
      existingId ||
      (await resolveIdentifierFromRepo(data.app, data.account, args.store));

    if (!identifier) {
      throw new ConvexError(
        args.store === "apple"
          ? 'Could not determine iOS Bundle ID. Set "id" in disposabl.json or pass --identifier <bundleId>.'
          : 'Could not determine Android package name. Set "id" or "androidId" in disposabl.json or pass --identifier <packageName>.',
      );
    }

    return args.store === "apple"
      ? runAppleSync(ctx, {
          app: data.app,
          account: data.account,
          appConn: data.appConn,
          identifier,
          source: "api",
        })
      : runPlaySync(ctx, {
          app: data.app,
          account: data.account,
          appConn: data.appConn,
          identifier,
          source: "api",
        });
  },
});

export const syncStoreNode = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: v.optional(publishStoreKind),
  },
  returns: syncResultView,
  handler: async (ctx, args): Promise<SyncResult> => {
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId: args.userId,
      appId: args.appId,
    });
    if (!data) throw new ConvexError("App not found or access denied.");

    const targets: Array<"apple" | "play"> = args.store
      ? [args.store]
      : (["apple", "play"] as const).filter(
          (s) =>
            Boolean(data.stores.find((r) => r.store === s)) ||
            Boolean(s === "apple" ? data.appConn?.appleStore : data.appConn?.playStore),
        );

    const syncedStores: Array<"apple" | "play"> = [];
    const errors: string[] = [];

    for (const store of targets) {
      const storeRow = data.stores.find((s) => s.store === store);
      const idFromRow = storeRow?.state.identifier;
      const idFromConn =
        store === "apple"
          ? data.appConn?.appleStore?.bundleId ?? data.appConn?.applePush?.bundleId
          : data.appConn?.playStore?.packageName ?? data.appConn?.androidPush?.packageName;
      const identifier =
        idFromRow || idFromConn || (await resolveIdentifierFromRepo(data.app, data.account, store));
      if (!identifier) {
        errors.push(`${store}: no bundleId/packageName configured.`);
        continue;
      }
      try {
        const res =
          store === "apple"
            ? await runAppleSync(ctx, {
                app: data.app,
                account: data.account,
                appConn: data.appConn,
                identifier,
                source: "apple_api",
              })
            : await runPlaySync(ctx, {
                app: data.app,
                account: data.account,
                appConn: data.appConn,
                identifier,
                source: "play_api",
              });
        if (res.ok) syncedStores.push(store);
        else errors.push(`${store}: ${res.message}`);
      } catch (err) {
        errors.push(`${store}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      ok: errors.length === 0,
      syncedStores,
      errors,
      previewUrls: previewUrlsForApp(args.appId),
    };
  },
});

export const uploadMediaNode = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    fileName: v.string(),
    mimeType: v.optional(v.string()),
    dataBase64: v.string(),
  },
  returns: uploadMediaResultView,
  handler: async (ctx, args): Promise<UploadMediaResult> => {
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId: args.userId,
      appId: args.appId,
    });
    if (!data) throw new ConvexError("App not found or write access denied.");

    const cleanB64 = args.dataBase64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
    const rawBuf = Buffer.from(cleanB64, "base64");
    if (rawBuf.byteLength === 0) {
      throw new ConvexError("Uploaded media file is empty.");
    }
    if (rawBuf.byteLength > MAX_PUBLISH_MEDIA_BYTES) {
      throw new ConvexError("Uploaded media file exceeds the 10 MB limit.");
    }
    const bytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    const verifiedMime = detectAllowedMediaMime(bytes);
    if (!verifiedMime) {
      throw new ConvexError(
        "Unsupported media file format. Upload a valid PNG, JPEG, WebP, MP4, or QuickTime MOV file.",
      );
    }

    const storageId = await ctx.storage.store(new Blob([bytes], { type: verifiedMime }));
    const mediaUploadToken = await sealSecret(
      data.app.userId,
      SCOPES.appPublishMedia(args.appId),
      storageId,
    );
    return {
      storageId,
      mediaUploadToken,
      mimeType: verifiedMime,
      size: bytes.byteLength,
    };
  },
});

export const dryRunNode = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    remoteValidate: v.optional(v.boolean()),
    source: v.optional(publishEventSource),
  },
  returns: dryRunResultView,
  handler: async (ctx, args): Promise<DryRunResult> => {
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId: args.userId,
      appId: args.appId,
    });
    if (!data) throw new ConvexError("App not found or access denied.");

    const draft = data.drafts
      .filter((d) => d.store === args.store)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .find((d) => d.state.kind === "draft");
    if (!draft || draft.state.kind !== "draft") {
      throw new ConvexError("No open draft to validate for this store.");
    }
    if (draft.changes.length === 0) {
      throw new ConvexError("Draft has no staged changes to validate.");
    }

    const storeRow = data.stores.find((s) => s.store === args.store);
    const storeConnected = Boolean(
      storeRow &&
        (storeRow.state.kind === "connected" ||
          (storeRow.state.kind === "error" && storeRow.state.externalId)),
    );
    const snapshotJson =
      storeRow && (storeRow.state.kind === "connected" || storeRow.state.kind === "error")
        ? storeRow.state.snapshotJson
        : undefined;

    const { issues, diff } = validateStagedChangesLocal({
      store: args.store,
      changes: draft.changes,
      snapshotJson,
      playManagedPublishing: data.appConn?.playStore?.managedPublishingDetected,
    });

    const hasAutoApprove = diff.some((d) => d.policy === "auto_approve");
    const rl = await ctx.runMutation(internal.publish.internal.checkRateLimitInternal, {
      appId: args.appId,
      store: args.store,
      hasAutoApprove,
      consume: false,
    });
    if (!rl.ok) {
      issues.push({
        severity: "warning",
        fieldKey: "_rateLimit",
        message: `Rate-limit cooldown active (${Math.ceil(rl.cooldownRemainingMs / 1000)}s remaining before submit).`,
      });
    }

    if (!storeConnected) {
      issues.push({
        severity: "warning",
        fieldKey: "_store",
        message:
          args.store === "apple"
            ? "App is not linked to App Store Connect yet. Preview looks live; create the app in App Store Connect and run `disposabl publish connect --store apple` before submitting."
            : "App is not linked to Google Play Console yet. Preview looks live; create the app in Play Console and run `disposabl publish connect --store play` before submitting.",
      });
    }

    let remoteValidated = false;
    if (args.remoteValidate && args.store === "play" && storeConnected && issues.every((i) => i.severity !== "error")) {
      try {
        const sa = await unsealPlaySa(data.app.userId, data.account);
        const packageName =
          data.appConn?.playStore?.packageName ?? storeRow!.state.identifier;
        const items: PlayChangePlanItem[] = await Promise.all(
          draft.changes.map(async (c, idx) => {
            let mediaBytes: Uint8Array | undefined;
            if (c.mediaStorageId) {
              const blob = await ctx.storage.get(c.mediaStorageId);
              if (blob) mediaBytes = new Uint8Array(await blob.arrayBuffer());
            }
            return {
              changeItemId: String(idx),
              fieldKey: c.field,
              locale: c.locale,
              track: c.track,
              afterValue: c.after,
              mediaOp: c.op === "set" ? undefined : c.op,
              imageType: c.slotType,
              externalMediaId: c.externalMediaId,
              mediaBytes,
              mediaMimeType: c.mediaMimeType,
            };
          }),
        );
        const res = await applyPlayChanges(sa, { packageName, dryRun: true, items });
        remoteValidated = res.validated;
        for (const f of res.failedItems) {
          issues.push({
            severity: "error",
            fieldKey: draft.changes[Number(f.changeItemId)]?.field ?? "_play",
            message: f.error,
          });
        }
      } catch (err) {
        issues.push({
          severity: "error",
          fieldKey: "_play",
          message: `Google Play remote validation failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    const ok = issues.every((i) => i.severity !== "error");
    await ctx.runMutation(internal.publish.internal.recordDryRunInternal, {
      draftId: draft._id,
      dryRun: {
        revision: draft.state.revision,
        ok,
        checkedAt: Date.now(),
        remoteValidated,
        rateLimitOk: rl.ok,
        cooldownRemainingMs: rl.cooldownRemainingMs,
        issues,
      },
      source: args.source ?? "api",
    });

    const urls = previewUrlsForApp(args.appId);
    return {
      ok,
      draftId: draft._id,
      revision: draft.state.revision,
      storeConnected,
      remoteValidated,
      rateLimitOk: rl.ok,
      cooldownRemainingMs: rl.cooldownRemainingMs,
      previewUrl: args.store === "apple" ? urls.appStore : urls.playStore,
      issues,
      diff,
    };
  },
});

export const pushDraft = internalAction({
  args: { draftId: v.id("publishDrafts") },
  returns: v.null(),
  handler: async (ctx, { draftId }) => {
    const data = await ctx.runQuery(internal.publish.internal.getDraftForPushInternal, { draftId });
    if (!data || data.draft.state.kind !== "pushing") return null;

    const pushState = data.draft.state;
    const { draft, app, account, appConn, storeRow } = data;
    const rawPlat = draft.changes[0]?.platform;
    const applePlatform: ApplePlatform =
      rawPlat && (APPLE_PLATFORMS as readonly string[]).includes(rawPlat)
        ? (rawPlat as ApplePlatform)
        : "IOS";

    try {
      if (draft.store === "apple") {
        const externalId =
          appConn?.appleStore?.externalId ??
          (storeRow?.state.kind === "connected" || storeRow?.state.kind === "error"
            ? storeRow.state.externalId
            : undefined);
        if (!externalId) throw new Error("Apple App Store external ID missing; run connect first.");
        const creds = await unsealAppleCreds(app.userId, account);
        const items: AppleChangePlanItem[] = await Promise.all(
          draft.changes.map(async (c, idx) => {
            let mediaBytes: Uint8Array | undefined;
            if (c.mediaStorageId) {
              const blob = await ctx.storage.get(c.mediaStorageId);
              if (blob) mediaBytes = new Uint8Array(await blob.arrayBuffer());
            }
            return {
              changeItemId: String(idx),
              fieldKey: c.field,
              locale: c.locale,
              platform: c.platform,
              afterValue: c.after,
              mediaOp: c.op === "set" ? undefined : c.op,
              displayType: c.slotType,
              externalMediaId: c.externalMediaId,
              mediaBytes,
              mediaFileName: c.mediaFileName,
              mediaMimeType: c.mediaMimeType,
            };
          }),
        );
        const res = await applyAppleChanges(creds, {
          appId: externalId,
          platform: applePlatform,
          createNewVersionString: pushState.createNewVersionString,
          attachBuildId: pushState.attachBuildId,
          submitForReview: pushState.submitForReview,
          items,
        });

        if (res.appliedIds.length === 0) {
          const detailParts: string[] = [];
          if (res.failedItems.length > 0) {
            detailParts.push(res.failedItems.map((f) => f.error).join("; "));
          }
          if (res.waitingForReleaseIds.length > 0) {
            detailParts.push(
              `${res.waitingForReleaseIds.length} staged change(s) require an editable App Store version (pass --new-version <x.y.z> to create one).`,
            );
          }
          throw new Error(
            detailParts.join(" | ") || "0 App Store changes were applied.",
          );
        }

        const remainingIndices = [
          ...res.failedItems.map((f) => Number(f.changeItemId)),
          ...res.waitingForReleaseIds.map((id) => Number(id)),
        ].filter((n) => Number.isInteger(n) && n >= 0 && n < draft.changes.length);

        const appliedChanges = res.appliedIds
          .map((id) => draft.changes[Number(id)])
          .filter((c): c is (typeof draft.changes)[number] => Boolean(c));
        const isAutoOnly =
          !pushState.submitForReview &&
          appliedChanges.length > 0 &&
          appliedChanges.every(
            (c) =>
              classifyChangePolicy({ store: "apple", fieldKey: c.field }).policy ===
              "auto_approve",
          );
        const targetKey = res.reviewSubmissionId
          ? `apple:submission:${res.reviewSubmissionId}`
          : res.targetVersionId
            ? `apple:version:${res.targetVersionId}`
            : `apple:draft:${draft._id}`;
        const label = pushState.createNewVersionString
          ? `iOS ${pushState.createNewVersionString}`
          : pushState.submitForReview
            ? "App Store review submission"
            : "App Store listing update";

        const submissionPayload = {
          targetKey,
          subjectType: pushState.submitForReview ? ("app_version" as const) : ("listing_update" as const),
          label,
          status: isAutoOnly ? ("live" as const) : ("submitted" as const),
          ...(res.targetVersionState ? { rawStoreState: res.targetVersionState } : {}),
        };

        if (remainingIndices.length > 0) {
          const partialErrors = [
            ...res.failedItems.map((f) => f.error),
            ...(res.waitingForReleaseIds.length > 0
              ? [
                  `${res.waitingForReleaseIds.length} change(s) require a new App Store version (pass --new-version <x.y.z>).`,
                ]
              : []),
          ].join("; ");
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            ok: false,
            summary: `Partially applied ${res.appliedIds.length} App Store change(s); ${remainingIndices.length} remaining.`,
            error: `Partially applied ${res.appliedIds.length} change(s), but ${remainingIndices.length} change(s) were not applied: ${partialErrors}`,
            remainingChangeIndices: remainingIndices,
            submission: submissionPayload,
            source: "apple_api",
          });
        } else {
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            ok: true,
            summary: `Applied ${res.appliedIds.length} App Store change(s)${res.reviewSubmissionId ? " and submitted for App Review" : ""}.`,
            submission: submissionPayload,
            source: "apple_api",
          });
        }

        await runAppleSync(ctx, {
          app,
          account,
          appConn,
          identifier: appConn?.appleStore?.bundleId ?? storeRow?.state.identifier ?? app.state.slug,
          source: "apple_api",
        });
        return null;
      }

      // Google Play push
      const packageName =
        appConn?.playStore?.packageName ?? storeRow?.state.identifier;
      if (!packageName) throw new Error("Google Play packageName missing; run connect first.");
      const sa = await unsealPlaySa(app.userId, account);
      const items: PlayChangePlanItem[] = await Promise.all(
        draft.changes.map(async (c, idx) => {
          let mediaBytes: Uint8Array | undefined;
          if (c.mediaStorageId) {
            const blob = await ctx.storage.get(c.mediaStorageId);
            if (blob) mediaBytes = new Uint8Array(await blob.arrayBuffer());
          }
          return {
            changeItemId: String(idx),
            fieldKey: c.field,
            locale: c.locale,
            track: c.track,
            afterValue: c.after,
            mediaOp: c.op === "set" ? undefined : c.op,
            imageType: c.slotType,
            externalMediaId: c.externalMediaId,
            mediaBytes,
            mediaMimeType: c.mediaMimeType,
          };
        }),
      );
      const res = await applyPlayChanges(sa, {
        packageName,
        dryRun: false,
        changesNotSentForReview: pushState.changesNotSentForReview,
        items,
      });

      if (!res.committed || res.appliedIds.length === 0) {
        throw new Error(
          res.failedItems.map((f) => f.error).join("; ") || "Google Play edit failed to commit.",
        );
      }

      const hasTrack = draft.changes.some((c) => c.field.startsWith("track."));
      const playSubmission = {
        targetKey: `play:draft:${draft._id}`,
        subjectType: hasTrack ? ("track_rollout" as const) : ("listing_update" as const),
        label: hasTrack ? "Google Play release update" : "Google Play listing update",
        status: "submitted" as const,
        rawStoreState: res.changesNotSentForReview ? "CHANGES_NOT_SENT_FOR_REVIEW" : "COMMITTED",
      };

      if (res.failedItems.length > 0) {
        const remainingIndices = res.failedItems
          .map((f) => Number(f.changeItemId))
          .filter((n) => Number.isInteger(n) && n >= 0 && n < draft.changes.length);
        await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
          draftId,
          ok: false,
          summary: `Partially committed ${res.appliedIds.length} Google Play change(s); ${res.failedItems.length} failed.`,
          error: `Partially committed ${res.appliedIds.length} change(s), but ${res.failedItems.length} failed: ${res.failedItems.map((f) => f.error).join("; ")}`,
          remainingChangeIndices: remainingIndices,
          submission: playSubmission,
          source: "play_api",
        });
      } else {
        await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
          draftId,
          ok: true,
          summary:
            res.commitMessage ??
            `Committed ${res.appliedIds.length} Google Play change(s) to ${packageName}.`,
          submission: playSubmission,
          source: "play_api",
        });
      }

      await runPlaySync(ctx, {
        app,
        account,
        appConn,
        identifier: packageName,
        source: "play_api",
      });
    } catch (err) {
      await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
        draftId,
        ok: false,
        summary: "Store submission failed",
        error: err instanceof Error ? err.message : String(err),
        source: draft.store === "apple" ? "apple_api" : "play_api",
      });
    }
    return null;
  },
});

async function runSubmissionPoll(
  ctx: ActionCtx,
  submissionId: Id<"publishSubmissions">,
): Promise<{ ok: boolean; message: string }> {
  const data = await ctx.runQuery(internal.publish.internal.getSubmissionForPollInternal, {
    submissionId,
  });
  if (!data) return { ok: false, message: "Submission not found." };
  const { submission, app, account, appConn, storeRow } = data;
  if (submission.state.kind === "live" || submission.state.kind === "rejected") {
    return { ok: true, message: `Submission is already ${submission.state.kind}.` };
  }

  try {
    if (submission.store === "apple") {
      const externalId =
        appConn?.appleStore?.externalId ??
        (storeRow?.state.kind === "connected" || storeRow?.state.kind === "error"
          ? storeRow.state.externalId
          : undefined);
      if (!externalId) return { ok: false, message: "Apple store link missing." };
      const creds = await unsealAppleCreds(app.userId, account);
      const versionId = submission.targetKey.startsWith("apple:version:")
        ? submission.targetKey.slice("apple:version:".length)
        : undefined;
      const reviewSubmissionId = submission.targetKey.startsWith("apple:submission:")
        ? submission.targetKey.slice("apple:submission:".length)
        : undefined;

      const polled = await pollAppleStatus(creds, {
        appId: externalId,
        versionId,
        reviewSubmissionId,
      });
      const raw = polled.versionState ?? polled.reviewSubmissionState;
      const mapped = polled.versionState
        ? mapAppleLifecycleToSubmissionStatus(polled.versionState, false)
        : mapAppleLifecycleToSubmissionStatus(polled.reviewSubmissionState, true);

      if (mapped && mapped !== submission.state.kind) {
        await ctx.runMutation(internal.publish.internal.recordSubmissionUpdateInternal, {
          appId: app._id,
          store: "apple",
          targetKey: submission.targetKey,
          subjectType: submission.subjectType,
          label: submission.label,
          status: mapped,
          ...(raw ? { rawStoreState: raw } : {}),
          title: `App Store status: ${mapped}${raw ? ` (${raw})` : ""}`,
          source: "apple_api",
        });
        return { ok: true, message: `Apple submission transitioned to ${mapped}.` };
      }
      return { ok: true, message: `Apple submission remains ${submission.state.kind} (${raw ?? "pending"}).` };
    }

    // Google Play poll: Android Publisher API reflects committed draft values immediately even while
    // in Play review or Managed Publishing, so never auto-promote Play submissions to `live` from polling.
    // Real-time review decisions (`reviewing`, `approved`, `rejected`, `live`) arrive via Resend inbound email.
    const packageName = appConn?.playStore?.packageName ?? storeRow?.state.identifier;
    if (!packageName) return { ok: false, message: "Google Play link missing." };
    const sa = await unsealPlaySa(app.userId, account);
    const polled = await pollPlayStatus(sa, { packageName });
    return {
      ok: true,
      message: `Google Play submission remains ${submission.state.kind} (serving version codes: ${polled.servingVersionCodes.join(", ") || "none"}). Review decisions update automatically via your Play Console notification email.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export const pollSubmission = internalAction({
  args: { submissionId: v.id("publishSubmissions") },
  returns: v.null(),
  handler: async (ctx, { submissionId }) => {
    await runSubmissionPoll(ctx, submissionId);
    return null;
  },
});

export const checkSubmissionAuthorizedNode = internalAction({
  args: { userId: v.id("users"), submissionId: v.id("publishSubmissions") },
  returns: v.object({ ok: v.boolean(), message: v.string() }),
  handler: async (ctx, { userId, submissionId }) => {
    const subData = await ctx.runQuery(internal.publish.internal.getSubmissionForPollInternal, {
      submissionId,
    });
    if (!subData) throw new ConvexError("Submission not found.");
    const access = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId,
      appId: subData.app._id,
    });
    if (!access) throw new ConvexError("Access denied.");
    return runSubmissionPoll(ctx, submissionId);
  },
});

export const performStoreActionNode = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    store: publishStoreKind,
    storeAction: storeActionArg,
  },
  returns: v.object({ ok: v.boolean(), summary: v.string() }),
  handler: async (
    ctx,
    { userId, appId, store, storeAction }: {
      userId: Id<"users">;
      appId: Id<"apps">;
      store: "apple" | "play";
      storeAction: StoreActionArg;
    },
  ): Promise<{ ok: boolean; summary: string }> => {
    const data = await ctx.runQuery(internal.publish.internal.loadContextInternal, {
      userId,
      appId,
    });
    if (!data) throw new ConvexError("App not found or access denied.");

    if (store === "apple") {
      if (storeAction.type === "play_rollout") {
        throw new ConvexError("play_rollout is only valid for Google Play.");
      }
      const creds = await unsealAppleCreds(data.app.userId, data.account);
      const res = await performAppleStoreAction(
        creds,
        storeAction.type === "reply_review"
          ? {
              type: "reply_review",
              reviewId: storeAction.reviewId,
              responseBody: storeAction.replyText,
            }
          : storeAction,
      );
      await ctx.runMutation(internal.publish.internal.appendEventInternal, {
        appId,
        store: "apple",
        kind: "status",
        status: storeAction.type,
        title: res.summary,
        source: "apple_api",
      });
      return res;
    }

    if (storeAction.type !== "play_rollout" && storeAction.type !== "reply_review") {
      throw new ConvexError(`${storeAction.type} is only valid for Apple App Store.`);
    }
    const packageName =
      data.appConn?.playStore?.packageName ??
      data.stores.find((s) => s.store === "play")?.state.identifier;
    if (!packageName) throw new ConvexError("Google Play packageName is not linked yet.");
    const sa = await unsealPlaySa(data.app.userId, data.account);
    const res = await performPlayStoreAction(sa, {
      ...storeAction,
      packageName,
    });
    await ctx.runMutation(internal.publish.internal.appendEventInternal, {
      appId,
      store: "play",
      kind: "status",
      status: storeAction.type,
      title: res.summary,
      source: "play_api",
    });
    return res;
  },
});

export type _UnusedSubjectType = typeof publishSubjectType;
