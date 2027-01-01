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
  parsePlayServiceAccountJson,
  performPlayStoreAction,
  pollPlayStatus,
  verifyPlayPackageAccess,
  type PlayChangePlanItem,
  type PlayFullSnapshot,
} from "@disposabl/store-clients/play";
import {
  classifyChangePolicy,
  mapAppleReviewSubmissionStateToLifecycle,
  mapAppleVersionAndPhasedReleaseToLifecycle,
  mapKnownAppleVersionStateToLifecycle,
  normalizeStorePlatform,
  type ApplePlatform,
  type PublishSubjectType,
} from "@disposabl/store-clients/policies";
import { randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalAction, type ActionCtx } from "../_generated/server";
import { convexErrorMessage, sealSecret } from "../lib/core";
import { SCOPES, unsealOrThrow } from "../lib/crypto";
import { appGithub, readGithubDisposablManifest, resolveGithubInstallationId } from "../lib/github";
import { parseDisposablManifest } from "../lib/pushProvisioning";
import { publishEventSource, publishStoreKind, type publishSubjectType } from "../states";
import {
  connectResultView,
  dryRunResultView,
  isPlayTrackConfirmedServing,
  isSecretPublishField,
  notificationEmailForToken,
  previewUrlsForApp,
  storeActionArg,
  syncResultView,
  validateStagedChangesLocal,
  type ConnectResult,
  type DryRunResult,
  type StoreActionArg,
  type SyncResult,
} from "./shared";

type SubmissionStatus =
  "submitted" | "reviewing" | "approved" | "rolling_out" | "live" | "rejected";

function resolveVerifiedExternalId(
  store: "apple" | "play",
  appConn: Doc<"appConnections"> | null,
  storeRow: Doc<"publishStores"> | null | undefined,
): string | undefined {
  const rowExtId =
    storeRow &&
    (storeRow.state.kind === "connected" ||
      (storeRow.state.kind === "error" && Boolean(storeRow.state.externalId)))
      ? storeRow.state.externalId
      : undefined;
  const connId =
    store === "apple" ? appConn?.appleStore?.externalId : appConn?.playStore?.packageName;
  if (!rowExtId) return undefined;
  if (connId && connId !== rowExtId) return undefined;
  return rowExtId;
}

function playEditLockKey(serviceAccountJson: string, packageName: string): string {
  const sa = parsePlayServiceAccountJson(serviceAccountJson);
  return `${sa.client_email.trim().toLowerCase()}::${packageName.trim().toLowerCase()}`;
}

async function withPlayEditLock<T>(
  ctx: ActionCtx,
  lockKey: string,
  fn: (assertLeaseHeld: () => Promise<void>) => Promise<T>,
  ttlMs = 120_000,
): Promise<T> {
  const holder = `play-edit-${randomToken(8)}`;
  let acquired = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await ctx.runMutation(internal.publish.internal.acquirePlayEditLockInternal, {
      lockKey,
      holder,
      ttlMs,
    });
    if (res.acquired) {
      acquired = true;
      break;
    }
    if (res.retryAfterMs <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(500, res.retryAfterMs)));
  }
  if (!acquired) {
    throw new ConvexError(
      "Another Google Play edit operation is already in progress for this package; retry in a few seconds.",
    );
  }

  const startedAt = Date.now();
  const maxHoldMs = 8.5 * 60_000;
  let leaseLostReason: string | null = null;
  let renewing = false;

  const renewOnce = async (): Promise<boolean> => {
    if (Date.now() - startedAt > maxHoldMs) {
      leaseLostReason = "Google Play edit session exceeded maximum lease lifetime; retry push.";
      return false;
    }
    const res = await ctx.runMutation(internal.publish.internal.renewPlayEditLockInternal, {
      lockKey,
      holder,
      ttlMs,
    });
    if (!res.ok) {
      leaseLostReason = "Lost Google Play edit lock before completing edit; retry push.";
      return false;
    }
    return true;
  };

  const timer = setInterval(
    () => {
      if (renewing || leaseLostReason) return;
      renewing = true;
      void renewOnce()
        .catch(() => {
          leaseLostReason = "Failed renewing Google Play edit lock; aborting before commit.";
        })
        .finally(() => {
          renewing = false;
        });
    },
    Math.min(35_000, Math.floor(ttlMs / 3)),
  );

  const assertLeaseHeld = async () => {
    if (leaseLostReason) throw new ConvexError(leaseLostReason);
    const ok = await renewOnce();
    if (!ok) {
      throw new ConvexError(
        leaseLostReason ?? "Lost Google Play edit lock before completing edit; retry push.",
      );
    }
  };

  try {
    return await fn(assertLeaseHeld);
  } finally {
    clearInterval(timer);
    await ctx
      .runMutation(internal.publish.internal.releasePlayEditLockInternal, { lockKey, holder })
      .catch(() => {});
  }
}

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
    throw new ConvexError(
      "Connect your Google Play Service Account in Disposabl Connections first.",
    );
  }
  return unsealOrThrow(
    userId,
    SCOPES.play,
    account.play.serviceAccount,
    "Google Play service account",
  );
}

function mapAppleLifecycleToSubmissionStatus(
  rawState: string | undefined,
  isReviewSub = false,
): SubmissionStatus | null {
  if (!rawState) return null;
  const mapped = isReviewSub
    ? mapAppleReviewSubmissionStateToLifecycle(rawState)
    : mapKnownAppleVersionStateToLifecycle(rawState);
  if (!mapped) return null;
  if (mapped === "live") return "live";
  if (mapped === "approved") return "approved";
  if (mapped === "reviewing") return "reviewing";
  if (mapped === "rejected") return "rejected";
  if (mapped === "waiting_for_review") return "submitted";
  return null;
}

function observedStoreExternalId(storeRow: Doc<"publishStores"> | null | undefined): string | null {
  if (storeRow?.state.kind === "connected" || storeRow?.state.kind === "error") {
    return storeRow.state.externalId ?? null;
  }
  return null;
}

function formatApplePlatformLabel(platform: string): string {
  switch (platform) {
    case "MAC_OS":
      return "macOS";
    case "TV_OS":
      return "tvOS";
    case "VISION_OS":
      return "visionOS";
    default:
      return "iOS";
  }
}

function formatPlayTrackTargetKey(track: string, versionCodes: string[]): string {
  return `play:track:${track}:${versionCodes.join(",") || "latest"}`;
}

function formatPlayTrackLabel(
  track: string,
  name: string | undefined,
  versionCodes: string[],
): string {
  const trimmedName = name?.trim();
  const primaryCode = versionCodes[0]?.trim();
  const nameHasCode = Boolean(
    trimmedName &&
    primaryCode &&
    new RegExp(`(^|[^0-9])${primaryCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9]|$)`).test(
      trimmedName,
    ),
  );
  const verLabel = trimmedName
    ? primaryCode && !nameHasCode
      ? `${trimmedName} (${primaryCode})`
      : trimmedName
    : primaryCode || track;
  return `Google Play ${track} (${verLabel})`;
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
    if (
      status === "live" &&
      (phased?.phasedReleaseState === "ACTIVE" || phased?.phasedReleaseState === "PAUSED")
    ) {
      status = "rolling_out";
      const day = phased.currentDayNumber ?? 1;
      rolloutPercent = [1, 2, 5, 10, 20, 50, 100][Math.min(Math.max(day - 1, 0), 6)];
    }
    if (!status) continue;
    out.push({
      targetKey: `apple:version:${ver.id}`,
      subjectType: "app_version",
      label: `${formatApplePlatformLabel(ver.platform)} ${ver.versionString}`,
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

function extractPlayReconcileSubmissions(
  snap: PlayFullSnapshot,
  skipLiveTargetKeys?: ReadonlySet<string>,
) {
  const out: Array<{
    targetKey: string;
    subjectType: PublishSubjectType;
    label: string;
    status: SubmissionStatus;
    rawStoreState?: string;
    rolloutPercent?: number;
    liveUnconfirmed?: boolean;
  }> = [];

  const hasServingReport = (snap.servingReleases ?? []).length > 0;

  for (const tr of snap.tracks) {
    const rel = tr.releases[0];
    if (!rel || !rel.status || rel.status === "draft") continue;
    const targetKey = formatPlayTrackTargetKey(tr.track, rel.versionCodes);
    const confirmedServingOnTrack = isPlayTrackConfirmedServing(snap, tr.track, rel.versionCodes);
    const isFreshlyPushedOrUnservedCompleted =
      rel.status === "completed" &&
      (Boolean(skipLiveTargetKeys?.has(targetKey)) ||
        (tr.track === "production" && hasServingReport && !confirmedServingOnTrack));
    const status: SubmissionStatus =
      rel.status === "completed"
        ? isFreshlyPushedOrUnservedCompleted
          ? "submitted"
          : "live"
        : rel.status === "inProgress"
          ? "rolling_out"
          : rel.status === "halted"
            ? "rejected"
            : "submitted";
    const liveUnconfirmed = status === "live" && !confirmedServingOnTrack;
    out.push({
      targetKey,
      subjectType: "track_rollout",
      label: formatPlayTrackLabel(tr.track, rel.name, rel.versionCodes),
      status,
      rawStoreState: rel.status,
      ...(rel.userFraction !== undefined
        ? { rolloutPercent: Math.round(rel.userFraction * 100) }
        : {}),
      ...(liveUnconfirmed ? { liveUnconfirmed: true } : {}),
    });
  }
  return out;
}

async function syncGithubAfterStoreConnect(
  ctx: ActionCtx,
  params: {
    app: Doc<"apps">;
    store: "apple" | "play";
    source: "api" | "apple_api" | "play_api";
    clearUnlinkedAppleAppId?: boolean;
  },
): Promise<{ githubSynced?: string[]; githubSyncWarning?: string }> {
  try {
    const res: { synced: string[]; skippedReason?: string } = await ctx.runAction(
      internal.connections.internal.syncStoreGithubSecrets,
      {
        userId: params.app.userId,
        appId: params.app._id,
        store: params.store,
        ...(params.clearUnlinkedAppleAppId ? { clearUnlinkedAppleAppId: true } : {}),
      },
    );
    return res.synced.length > 0 ? { githubSynced: res.synced } : {};
  } catch (err) {
    const msg = convexErrorMessage(err);
    if (msg === null) {
      console.error(
        `[publish] GitHub Actions secret sync failed after ${params.clearUnlinkedAppleAppId ? "unlinking" : "linking"} ${params.store} for app ${params.app._id}:`,
        err,
      );
    }
    const warning =
      msg ??
      `Syncing GitHub Actions secrets failed. Run \`disposabl connections sync-app --app-id ${params.app._id}\` or retry \`disposabl publish sync\`.`;
    await ctx.runMutation(internal.publish.internal.appendEventInternal, {
      appId: params.app._id,
      store: params.store,
      kind: "error",
      status: params.clearUnlinkedAppleAppId ? "unlinked" : "connected",
      title: params.clearUnlinkedAppleAppId
        ? "GitHub Actions secret cleanup failed after unlinking App Store Connect"
        : `GitHub Actions secret sync failed after linking ${params.store === "apple" ? "App Store Connect" : "Google Play"}`,
      body: warning,
      source: params.source,
    });
    return { githubSyncWarning: warning };
  }
}

async function runAppleSync(
  ctx: ActionCtx,
  params: {
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    storeRow?: Doc<"publishStores"> | null;
    identifier: string;
    source: "api" | "apple_api";
    syncGithub?: boolean;
  },
): Promise<ConnectResult> {
  const urls = previewUrlsForApp(params.app._id);
  const creds = await unsealAppleCreds(params.app.userId, params.account);
  const emailToken = params.appConn?.appleStore?.emailToken ?? randomToken();
  const notificationEmail = notificationEmailForToken(emailToken);
  const existingVerifiedExternalId = resolveVerifiedExternalId(
    "apple",
    params.appConn,
    params.storeRow,
  );
  const expectedExternalId = observedStoreExternalId(params.storeRow);
  const isChangingLink = Boolean(
    existingVerifiedExternalId &&
    params.appConn?.appleStore?.bundleId &&
    params.appConn.appleStore.bundleId !== params.identifier,
  );

  const lookup = await findAppleAppByBundleId(creds, params.identifier);
  if (!lookup.ok) {
    if (isChangingLink) {
      // Preserve the existing verified Apple store link when relinking to a different bundle ID fails.
      await ctx.runMutation(internal.publish.internal.appendEventInternal, {
        appId: params.app._id,
        store: "apple",
        kind: "error",
        status: "error",
        title: `Failed to relink App Store Connect to "${params.identifier}"`,
        body: lookup.errorMessage ?? "App Store Connect lookup failed.",
        source: params.source,
      });
    } else {
      await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
        appId: params.app._id,
        store: "apple",
        identifier: params.identifier,
        status: "error",
        errorMessage: lookup.errorMessage ?? "App Store Connect lookup failed.",
        expectedExternalId,
        source: params.source,
        eventTitle: "App Store Connect sync failed",
        eventBody: lookup.errorMessage,
      });
    }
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
    if (isChangingLink) {
      await ctx.runMutation(internal.publish.internal.appendEventInternal, {
        appId: params.app._id,
        store: "apple",
        kind: "error",
        status: "error",
        title: `App "${params.identifier}" not found in App Store Connect; kept existing link`,
        source: params.source,
      });
      return {
        ok: false,
        store: "apple",
        status: "error",
        identifier: params.identifier,
        ...(notificationEmail ? { notificationEmail } : {}),
        previewUrl: urls.appStore,
        message: `No App Store Connect app found for bundle ID "${params.identifier}". Existing verified link was preserved.`,
      };
    }
    const needsAppleAppIdCleanup = Boolean(
      (existingVerifiedExternalId && params.app.platforms.includes("ios")) ||
      params.appConn?.appleStore?.appleAppIdCleanupPending,
    );
    const persisted = await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: params.app._id,
      store: "apple",
      identifier: params.identifier,
      status: "unlinked",
      appleStoreConn: {
        bundleId: params.identifier,
        emailToken,
        ...(needsAppleAppIdCleanup ? { appleAppIdCleanupPending: true } : {}),
      },
      expectedExternalId,
      source: params.source,
      eventTitle: `App "${params.identifier}" not created in App Store Connect yet`,
      eventBody:
        "Stage your metadata & screenshots in Disposabl now, then create the app record once in App Store Connect (see /docs/publishing) and reconnect.",
    });
    const ghResult =
      persisted && params.syncGithub && needsAppleAppIdCleanup
        ? await syncGithubAfterStoreConnect(ctx, {
            app: params.app,
            store: "apple",
            source: params.source,
            clearUnlinkedAppleAppId: true,
          })
        : {};
    const unlinkedMessage = [
      `No App Store Connect app found for bundle ID "${params.identifier}". Create it once in App Store Connect (see /docs/publishing), then re-run connect.`,
      ...(ghResult.githubSyncWarning ? [`Warning: ${ghResult.githubSyncWarning}`] : []),
    ].join(" ");
    return {
      ok: true,
      store: "apple",
      status: "unlinked",
      identifier: params.identifier,
      ...(notificationEmail ? { notificationEmail } : {}),
      ...(ghResult.githubSynced?.length ? { githubSynced: ghResult.githubSynced } : {}),
      ...(ghResult.githubSyncWarning ? { githubSyncWarning: ghResult.githubSyncWarning } : {}),
      previewUrl: urls.appStore,
      message: unlinkedMessage,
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

  const persisted = await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
    appId: params.app._id,
    store: "apple",
    identifier: params.identifier,
    status: "connected",
    externalId,
    snapshotJson: JSON.stringify(snap),
    appleStoreConn: {
      bundleId: params.identifier,
      externalId,
      ...(wh.ok
        ? { webhookId: wh.webhookId }
        : params.appConn?.appleStore?.webhookId
          ? { webhookId: params.appConn.appleStore.webhookId }
          : {}),
      webhookToken,
      webhookSecret: sealedWebhookSecret,
      ...(!wh.ok ? { webhookWarning: wh.warning } : {}),
      emailToken,
    },
    reconcileSubmissions: extractAppleReconcileSubmissions(snap),
    expectedExternalId,
    source: params.source,
    eventTitle: `Synced App Store Connect (${snap.app.name || params.identifier})`,
  });

  const ghResult =
    persisted && params.syncGithub
      ? await syncGithubAfterStoreConnect(ctx, {
          app: params.app,
          store: "apple",
          source: params.source,
        })
      : {};
  const extraNotes: string[] = [];
  if (ghResult.githubSynced?.length) {
    extraNotes.push(
      `Synced ${ghResult.githubSynced.length} GitHub Actions secret(s) (${ghResult.githubSynced.join(", ")}).`,
    );
  }
  if (
    persisted &&
    params.syncGithub &&
    params.app.platforms.includes("ios") &&
    !params.account?.apple?.iosCert
  ) {
    extraNotes.push(
      `Configure your iOS Distribution .p12 certificate via \`disposabl connections save --apple ...\` and run \`disposabl connections sync-app --app-id ${params.app._id}\` to enable automatic TestFlight uploads.`,
    );
  }
  if (ghResult.githubSyncWarning) {
    extraNotes.push(`Warning: ${ghResult.githubSyncWarning}`);
  }

  return {
    ok: true,
    store: "apple",
    status: "connected",
    identifier: params.identifier,
    externalId,
    webhookActive: wh.ok,
    ...(!wh.ok ? { webhookWarning: wh.warning } : {}),
    ...(notificationEmail ? { notificationEmail } : {}),
    ...(ghResult.githubSynced ? { githubSynced: ghResult.githubSynced } : {}),
    ...(ghResult.githubSyncWarning ? { githubSyncWarning: ghResult.githubSyncWarning } : {}),
    previewUrl: urls.appStore,
    message: [
      `Connected to App Store Connect app "${snap.app.name || params.identifier}" (${externalId}).`,
      ...extraNotes,
    ].join(" "),
  };
}

async function runPlaySync(
  ctx: ActionCtx,
  params: {
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    storeRow?: Doc<"publishStores"> | null;
    identifier: string;
    source: "api" | "play_api";
    skipLock?: boolean;
    skipLiveTargetKeys?: ReadonlySet<string>;
    syncGithub?: boolean;
  },
): Promise<ConnectResult> {
  const sa = await unsealPlaySa(params.app.userId, params.account);
  const lockKey = playEditLockKey(sa, params.identifier);

  const exec = async (): Promise<{ result: ConnectResult; persisted: boolean }> => {
    const urls = previewUrlsForApp(params.app._id);
    const emailToken = params.appConn?.playStore?.emailToken ?? randomToken();
    const notificationEmail = notificationEmailForToken(emailToken);
    const existingVerifiedPkg = resolveVerifiedExternalId("play", params.appConn, params.storeRow);
    const expectedExternalId = observedStoreExternalId(params.storeRow);
    const isChangingLink = Boolean(
      existingVerifiedPkg && existingVerifiedPkg !== params.identifier,
    );

    const check = await verifyPlayPackageAccess(sa, params.identifier);
    if (!check.ok) {
      const isNotCreated =
        check.errorCode === "NOT_FOUND" ||
        check.errorCode === "HTTP_404" ||
        (check.errorMessage ?? "").toLowerCase().includes("package not found");

      if (isChangingLink) {
        // Preserve the existing verified Play package A when verification of candidate package B fails.
        await ctx.runMutation(internal.publish.internal.appendEventInternal, {
          appId: params.app._id,
          store: "play",
          kind: "error",
          status: "error",
          title: `Failed to relink Google Play to "${params.identifier}"; kept "${existingVerifiedPkg}"`,
          body: check.errorMessage ?? "Google Play verification failed.",
          source: params.source,
        });
        return {
          persisted: false,
          result: {
            ok: false,
            store: "play",
            status: "error",
            identifier: params.identifier,
            ...(notificationEmail ? { notificationEmail } : {}),
            previewUrl: urls.playStore,
            message:
              check.errorMessage ??
              `Google Play verification failed for "${params.identifier}". Existing verified package "${existingVerifiedPkg}" was preserved.`,
          },
        };
      }

      await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
        appId: params.app._id,
        store: "play",
        identifier: params.identifier,
        status: isNotCreated ? "unlinked" : "error",
        errorMessage: check.errorMessage ?? "Google Play verification failed.",
        ...(!existingVerifiedPkg
          ? {
              playStoreConn: {
                ...params.appConn?.playStore,
                packageName: params.identifier,
                emailToken,
              },
            }
          : {}),
        expectedExternalId,
        source: params.source,
        eventTitle: isNotCreated
          ? `App "${params.identifier}" not created in Google Play Console yet`
          : "Google Play sync failed",
        eventBody: check.errorMessage,
      });
      return {
        persisted: false,
        result: {
          ok: isNotCreated,
          store: "play",
          status: isNotCreated ? "unlinked" : "error",
          identifier: params.identifier,
          ...(notificationEmail ? { notificationEmail } : {}),
          previewUrl: urls.playStore,
          message: isNotCreated
            ? `Package "${params.identifier}" does not exist on Google Play yet. Create it once in Play Console (see /docs/publishing), then re-run connect.`
            : (check.errorMessage ?? "Google Play access failed."),
        },
      };
    }

    const snap = await fetchFullPlayAppSnapshot(sa, params.identifier);
    const persisted = await ctx.runMutation(internal.publish.internal.upsertStoreStateInternal, {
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
      reconcileSubmissions: extractPlayReconcileSubmissions(snap, params.skipLiveTargetKeys),
      expectedExternalId,
      source: params.source,
      eventTitle: `Synced Google Play (${params.identifier})`,
    });

    return {
      persisted,
      result: {
        ok: true,
        store: "play",
        status: "connected",
        identifier: params.identifier,
        externalId: params.identifier,
        ...(notificationEmail ? { notificationEmail } : {}),
        previewUrl: urls.playStore,
        message: `Connected to Google Play package "${params.identifier}".${notificationEmail ? ` Add ${notificationEmail} in Play Console email notifications for instant review status & comments.` : ""}`,
      },
    };
  };

  const { result, persisted } = params.skipLock
    ? await exec()
    : await withPlayEditLock(ctx, lockKey, () => exec());

  if (persisted && result.status === "connected" && params.syncGithub) {
    const ghResult = await syncGithubAfterStoreConnect(ctx, {
      app: params.app,
      store: "play",
      source: params.source,
    });
    const extraNotes: string[] = [];
    if (ghResult.githubSynced?.length) {
      extraNotes.push(
        `Synced ${ghResult.githubSynced.length} GitHub Actions secret(s) (${ghResult.githubSynced.join(", ")}).`,
      );
    }
    if (params.app.platforms.includes("android") && !params.appConn?.androidKeystore) {
      extraNotes.push(
        `Configure an Android upload keystore via \`disposabl connections set-app --app-id ${params.app._id} --android-keystore ... --sync\` to sign release .aab builds for Google Play Internal Testing.`,
      );
    }
    if (ghResult.githubSyncWarning) {
      extraNotes.push(`Warning: ${ghResult.githubSyncWarning}`);
    }
    return {
      ...result,
      ...(ghResult.githubSynced ? { githubSynced: ghResult.githubSynced } : {}),
      ...(ghResult.githubSyncWarning ? { githubSyncWarning: ghResult.githubSyncWarning } : {}),
      ...(extraNotes.length ? { message: [result.message, ...extraNotes].join(" ") } : {}),
    };
  }
  return result;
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
    // Only the app owner may create or change store links using the owner's Apple/Google credentials.
    if (data.accessRole !== "owner") {
      throw new ConvexError("Only the app owner can connect or change store links.");
    }
    const rl = await ctx.runMutation(internal.publish.internal.checkSyncRateLimitInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!rl.ok) {
      throw new ConvexError(
        `Store sync rate limit reached. Retry in ${Math.ceil(rl.cooldownRemainingMs / 1000)}s.`,
      );
    }

    const existingId =
      args.store === "apple"
        ? (data.appConn?.appleStore?.bundleId ?? data.appConn?.applePush?.bundleId)
        : (data.appConn?.playStore?.packageName ?? data.appConn?.androidPush?.packageName);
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

    const storeRow = data.stores.find((s) => s.store === args.store);
    return args.store === "apple"
      ? runAppleSync(ctx, {
          app: data.app,
          account: data.account,
          appConn: data.appConn,
          storeRow,
          identifier,
          source: "api",
          syncGithub: true,
        })
      : runPlaySync(ctx, {
          app: data.app,
          account: data.account,
          appConn: data.appConn,
          storeRow,
          identifier,
          source: "api",
          syncGithub: true,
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
      const rl = await ctx.runMutation(internal.publish.internal.checkSyncRateLimitInternal, {
        appId: args.appId,
        store,
      });
      if (!rl.ok) {
        errors.push(
          `${store}: sync rate limit reached (retry in ${Math.ceil(rl.cooldownRemainingMs / 1000)}s).`,
        );
        continue;
      }
      const storeRow = data.stores.find((s) => s.store === store);
      // Collaborators may ONLY refresh an already-linked, owner-approved store binding;
      // never let an unlinked `publishStores.identifier` trigger first-time linking via owner credentials.
      const approvedLinkedIdentifier =
        store === "apple"
          ? data.appConn?.appleStore?.externalId
            ? data.appConn.appleStore.bundleId
            : undefined
          : storeRow &&
              (storeRow.state.kind === "connected" ||
                (storeRow.state.kind === "error" && Boolean(storeRow.state.externalId)))
            ? data.appConn?.playStore?.packageName
            : undefined;

      if (data.accessRole !== "owner" && !approvedLinkedIdentifier) {
        errors.push(`${store}: only the app owner can link a store app for the first time.`);
        continue;
      }

      const idFromRow = storeRow?.state.identifier;
      const idFromConn =
        store === "apple"
          ? (data.appConn?.appleStore?.bundleId ?? data.appConn?.applePush?.bundleId)
          : (data.appConn?.playStore?.packageName ?? data.appConn?.androidPush?.packageName);
      const identifier =
        data.accessRole === "owner"
          ? idFromConn ||
            idFromRow ||
            (await resolveIdentifierFromRepo(data.app, data.account, store))
          : approvedLinkedIdentifier;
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
                storeRow,
                identifier,
                source: "apple_api",
                syncGithub: data.accessRole === "owner",
              })
            : await runPlaySync(ctx, {
                app: data.app,
                account: data.account,
                appConn: data.appConn,
                storeRow,
                identifier,
                source: "play_api",
                syncGithub: data.accessRole === "owner",
              });
        if (res.ok) {
          syncedStores.push(store);
          if (res.githubSyncWarning) errors.push(`${store}: ${res.githubSyncWarning}`);
        } else {
          errors.push(`${store}: ${res.message}`);
        }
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
    const verifiedExternalId = resolveVerifiedExternalId(args.store, data.appConn, storeRow);
    const storeConnected = Boolean(verifiedExternalId);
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

    // Verify all staged media uploads still exist in Convex Storage (deleted blobs fail dry-run explicitly).
    for (const c of draft.changes) {
      if ((c.op === "upload" || c.op === "replace") && c.mediaStorageId) {
        const mediaUrl = await ctx.storage.getUrl(c.mediaStorageId);
        if (!mediaUrl) {
          issues.push({
            severity: "error",
            fieldKey: c.field,
            locale: c.locale,
            message: `Staged media blob for ${c.mediaFileName ?? c.field} no longer exists in storage; re-upload and re-stage it.`,
          });
        }
      }
    }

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
    if (
      args.remoteValidate &&
      args.store === "play" &&
      verifiedExternalId &&
      issues.every((i) => i.severity !== "error")
    ) {
      try {
        const sa = await unsealPlaySa(data.app.userId, data.account);
        const packageName = verifiedExternalId;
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
        const res = await withPlayEditLock(
          ctx,
          playEditLockKey(sa, packageName),
          (assertLeaseHeld) =>
            applyPlayChanges(sa, {
              packageName,
              dryRun: true,
              items,
              beforeCommit: assertLeaseHeld,
            }),
        );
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
        ...(verifiedExternalId ? { targetExternalId: verifiedExternalId } : {}),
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
  args: { draftId: v.id("publishDrafts"), attemptId: v.string() },
  returns: v.null(),
  handler: async (ctx, { draftId, attemptId }) => {
    const data = await ctx.runQuery(internal.publish.internal.getDraftForPushInternal, { draftId });
    if (!data || data.draft.state.kind !== "pushing" || data.draft.state.attemptId !== attemptId) {
      return null;
    }

    const pushState = data.draft.state;
    const { draft, app, account, appConn, storeRow } = data;

    try {
      const verifiedExternalId = resolveVerifiedExternalId(draft.store, appConn, storeRow);
      if (!verifiedExternalId) {
        throw new Error(
          draft.store === "apple"
            ? "Verified Apple App Store link missing; run connect first."
            : "Verified Google Play package link missing; run connect first.",
        );
      }
      if (pushState.targetExternalId && pushState.targetExternalId !== verifiedExternalId) {
        throw new Error(
          `Store link changed from "${pushState.targetExternalId}" to "${verifiedExternalId}" after submit; re-run dry-run and submit again.`,
        );
      }

      if (draft.store === "apple") {
        const externalId = verifiedExternalId;
        const creds = await unsealAppleCreds(app.userId, account);

        // Partition staged items by Apple platform so multi-platform drafts (e.g. IOS + MAC_OS)
        // never overwrite another platform's version localizations or screenshots.
        const isAppWideField = (field: string) =>
          field.startsWith("app.") ||
          field.startsWith("appInfo.") ||
          field.startsWith("appInfoLocalization.") ||
          field === "ageRating.declaration";

        const allItems: Array<
          AppleChangePlanItem & { resolvedPlatform: ApplePlatform; isAppWide: boolean }
        > = [];
        const preflightFailedItems: Array<{ changeItemId: string; error: string }> = [];

        for (let idx = 0; idx < draft.changes.length; idx++) {
          const c = draft.changes[idx];
          const normalizedPlat = normalizeStorePlatform("apple", c.platform);
          if (!normalizedPlat) {
            preflightFailedItems.push({
              changeItemId: String(idx),
              error: `Invalid Apple platform "${c.platform ?? ""}". Expected IOS, MAC_OS, TV_OS, or VISION_OS.`,
            });
            continue;
          }
          let afterValue = c.after;
          if (isSecretPublishField(c.field) && c.op === "set" && c.after !== undefined) {
            afterValue = await unsealOrThrow(
              app.userId,
              SCOPES.appPublishDemoPassword(draft.appId),
              c.after,
              "demo account password",
            );
          }
          let mediaBytes: Uint8Array | undefined;
          if (c.mediaStorageId) {
            const blob = await ctx.storage.get(c.mediaStorageId);
            if (blob) mediaBytes = new Uint8Array(await blob.arrayBuffer());
          }
          allItems.push({
            changeItemId: String(idx),
            fieldKey: c.field,
            locale: c.locale,
            platform: normalizedPlat,
            afterValue,
            mediaOp: c.op === "set" ? undefined : c.op,
            displayType: c.slotType,
            externalMediaId: c.externalMediaId,
            mediaBytes,
            mediaFileName: c.mediaFileName,
            mediaMimeType: c.mediaMimeType,
            resolvedPlatform: normalizedPlat as ApplePlatform,
            isAppWide: isAppWideField(c.field),
          });
        }

        const platformOrder: ApplePlatform[] = [];
        for (const it of allItems) {
          if (!it.isAppWide && !platformOrder.includes(it.resolvedPlatform)) {
            platformOrder.push(it.resolvedPlatform);
          }
        }
        if (platformOrder.length === 0 && allItems.length > 0) {
          platformOrder.push(allItems[0].resolvedPlatform);
        }

        const appliedIds: string[] = [];
        const waitingForReleaseIds: string[] = [];
        const failedItems: Array<{ changeItemId: string; error: string }> = [
          ...preflightFailedItems,
        ];
        const reviewSubmissionErrors: string[] = [];
        const reviewRetryChanges: Array<(typeof draft.changes)[number]> = [];
        type PushSub = {
          targetKey: string;
          subjectType: "app_version" | "listing_update";
          label: string;
          status: "live" | "submitted";
          rawStoreState?: string;
        };
        const platformSubmissions: PushSub[] = [];

        for (let pIdx = 0; pIdx < platformOrder.length; pIdx++) {
          const plat = platformOrder[pIdx];
          if (!plat) continue;
          const bucket = allItems.filter((it) =>
            it.isAppWide ? pIdx === 0 : it.resolvedPlatform === plat,
          );
          if (bucket.length === 0) continue;
          const bucketHadReviewSubmit = bucket.some((it) => it.fieldKey === "review.submit");
          // Re-verify attempt & store link right before making remote Apple writes (fences relinks/deletes).
          const liveCheck = await ctx.runQuery(internal.publish.internal.getDraftForPushInternal, {
            draftId,
          });
          if (
            !liveCheck ||
            liveCheck.draft.state.kind !== "pushing" ||
            liveCheck.draft.state.attemptId !== attemptId ||
            resolveVerifiedExternalId("apple", liveCheck.appConn, liveCheck.storeRow) !== externalId
          ) {
            throw new Error(
              "App was deleted or Apple store link changed before remote push; aborted safely.",
            );
          }
          try {
            const submittedReviewForBucket = pushState.submitForReview || bucketHadReviewSubmit;
            const res = await applyAppleChanges(creds, {
              appId: externalId,
              platform: plat,
              createNewVersionString: pushState.createNewVersionString,
              attachBuildId: platformOrder.length === 1 ? pushState.attachBuildId : undefined,
              submitForReview: submittedReviewForBucket,
              items: bucket,
            });
            appliedIds.push(...res.appliedIds);
            waitingForReleaseIds.push(...res.waitingForReleaseIds);
            failedItems.push(...res.failedItems);

            if (res.reviewSubmissionError) {
              reviewSubmissionErrors.push(
                `${plat}: ${res.reviewSubmissionError}${res.reviewSubmissionId ? ` (reviewSubmissionId=${res.reviewSubmissionId})` : ""}`,
              );
              // Only inject a sticky `review.submit` retry item when edits were actually saved,
              // a reviewSubmissionId was created, or the bucket already carried `review.submit`.
              if (
                res.appliedIds.length > 0 ||
                Boolean(res.reviewSubmissionId) ||
                bucketHadReviewSubmit
              ) {
                reviewRetryChanges.push({
                  resource: "reviewSubmission",
                  field: "review.submit",
                  platform: plat,
                  op: "set",
                  ...(res.reviewSubmissionId ? { targetId: res.reviewSubmissionId } : {}),
                  after: JSON.stringify({
                    ...(res.targetVersionId ? { versionId: res.targetVersionId } : {}),
                    ...(res.reviewSubmissionId
                      ? { reviewSubmissionId: res.reviewSubmissionId }
                      : {}),
                  }),
                });
              }
            }

            if (res.appliedIds.length > 0 && !res.reviewSubmissionError) {
              const didSubmitReview = Boolean(res.reviewSubmissionId);
              const platAppliedChanges = res.appliedIds
                .map((id) => draft.changes[Number(id)])
                .filter((c): c is (typeof draft.changes)[number] => Boolean(c));
              const targetIsActuallyLive =
                res.targetVersionState === "READY_FOR_DISTRIBUTION" ||
                res.targetVersionState === "READY_FOR_SALE";
              const platAutoOnly =
                !didSubmitReview &&
                targetIsActuallyLive &&
                platAppliedChanges.length > 0 &&
                platAppliedChanges.every(
                  (c) =>
                    classifyChangePolicy({ store: "apple", fieldKey: c.field }).policy ===
                    "auto_approve",
                );
              // Only record a `publishSubmissions` row when App Review was actually submitted
              // OR all changes were live auto-approved updates. Draft edits saved to PREPARE_FOR_SUBMISSION
              // without `--submit-for-review` stay reflected via the synced editable-version snapshot
              // instead of creating a phantom `submitted` / in-review submission row.
              if (didSubmitReview || platAutoOnly) {
                const platLabel = formatApplePlatformLabel(plat);
                if (didSubmitReview) {
                  // Reuse the canonical `apple:version:<id>` key (matching `extractAppleReconcileSubmissions`
                  // and `appleWebhook`) so sync reconciliation never creates a duplicate active row that
                  // causes versioned review emails to collide.
                  const verStr = res.targetVersionString ?? pushState.createNewVersionString;
                  const targetKey = res.targetVersionId
                    ? `apple:version:${res.targetVersionId}`
                    : res.reviewSubmissionId
                      ? `apple:submission:${res.reviewSubmissionId}`
                      : `apple:draft:${draft._id}:${plat}`;
                  const label = verStr
                    ? `${platLabel} ${verStr}`
                    : `${platLabel} App Store review submission`;
                  platformSubmissions.push({
                    targetKey,
                    subjectType: "app_version",
                    label,
                    status: "submitted",
                    ...(res.targetVersionState ? { rawStoreState: res.targetVersionState } : {}),
                  });
                } else {
                  // Live auto-approved listing updates (e.g. promotionalText / supportUrl) must use a
                  // draft-scoped targetKey so they never overwrite an active phased rollout (`rolling_out`)
                  // tracked on `apple:version:<id>` with terminal `live`.
                  platformSubmissions.push({
                    targetKey: `apple:draft:${draft._id}:${plat}`,
                    subjectType: "listing_update",
                    label: `${platLabel} App Store live listing update`,
                    status: "live",
                    ...(res.targetVersionState ? { rawStoreState: res.targetVersionState } : {}),
                  });
                }
              }
            }
          } catch (err) {
            const msg = `${plat}: ${err instanceof Error ? err.message : String(err)}`;
            for (const item of bucket) {
              failedItems.push({ changeItemId: item.changeItemId, error: msg });
            }
          }
        }

        if (appliedIds.length === 0 && reviewRetryChanges.length === 0) {
          const detailParts: string[] = [];
          if (failedItems.length > 0) {
            detailParts.push(failedItems.map((f) => f.error).join("; "));
          }
          if (waitingForReleaseIds.length > 0) {
            detailParts.push(
              `${waitingForReleaseIds.length} staged change(s) require an editable App Store version (pass --new-version <x.y.z> to create one).`,
            );
          }
          throw new Error(detailParts.join(" | ") || "0 App Store changes were applied.");
        }

        const remainingIndices = [
          ...failedItems.map((f) => Number(f.changeItemId)),
          ...waitingForReleaseIds.map((id) => Number(id)),
        ].filter((n) => Number.isInteger(n) && n >= 0 && n < draft.changes.length);

        const [primarySub, ...extraSubs] = platformSubmissions;
        const reviewErrText = reviewSubmissionErrors.length
          ? reviewSubmissionErrors.join("; ")
          : undefined;

        if (remainingIndices.length > 0 || reviewRetryChanges.length > 0) {
          const partialErrors = [
            ...failedItems.map((f) => f.error),
            ...(waitingForReleaseIds.length > 0
              ? [
                  `${waitingForReleaseIds.length} change(s) require a new App Store version (pass --new-version <x.y.z>).`,
                ]
              : []),
            ...(reviewErrText
              ? [
                  `App Review submission failed: ${reviewErrText}. Run submit again to retry the review request without re-uploading saved changes.`,
                ]
              : []),
          ].join("; ");
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            attemptId,
            ok: false,
            summary:
              remainingIndices.length === 0 && reviewRetryChanges.length > 0
                ? `Saved ${appliedIds.length} App Store change(s), but App Review submission failed — retry submit to complete review submission.`
                : `Partially applied ${appliedIds.length} App Store change(s); ${remainingIndices.length} remaining.`,
            error:
              remainingIndices.length === 0 && reviewRetryChanges.length > 0
                ? `Saved ${appliedIds.length} App Store change(s), but App Review submission failed: ${reviewErrText}. Run submit again to retry only the review request.`
                : `Partially applied ${appliedIds.length} change(s), but ${remainingIndices.length} change(s) were not applied: ${partialErrors}`,
            remainingChangeIndices: remainingIndices,
            ...(reviewRetryChanges.length > 0 ? { appendChanges: reviewRetryChanges } : {}),
            ...(primarySub ? { submission: primarySub } : {}),
            ...(extraSubs.length > 0 ? { extraSubmissions: extraSubs } : {}),
            ...(reviewErrText ? { reviewSubmissionError: reviewErrText } : {}),
            source: "apple_api",
          });
        } else {
          const submittedAnyReview = platformSubmissions.some(
            (s) => s.subjectType === "app_version",
          );
          const allLive =
            platformSubmissions.length > 0 && platformSubmissions.every((s) => s.status === "live");
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            attemptId,
            ok: true,
            summary: submittedAnyReview
              ? `Applied ${appliedIds.length} App Store change(s) and submitted for App Review.`
              : allLive
                ? `Applied ${appliedIds.length} live App Store change(s).`
                : `Saved ${appliedIds.length} App Store edit(s) to draft version (not yet submitted for App Review).`,
            ...(primarySub ? { submission: primarySub } : {}),
            ...(extraSubs.length > 0 ? { extraSubmissions: extraSubs } : {}),
            source: "apple_api",
          });
        }

        await runAppleSync(ctx, {
          app,
          account,
          appConn,
          storeRow,
          identifier: appConn?.appleStore?.bundleId ?? storeRow?.state.identifier ?? app.state.slug,
          source: "apple_api",
        });
        return null;
      }

      // Google Play push (serialized under playEditLock so concurrent sync/dry-run/rollout never invalidates this edit)
      const packageName = verifiedExternalId;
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

      const lockKey = playEditLockKey(sa, packageName);
      await withPlayEditLock(ctx, lockKey, async (assertLeaseHeld) => {
        // Re-read attempt & verified target INSIDE the lease before opening any remote Google Play edit
        // so a concurrent relink or app deletion between worker load and lease acquisition cannot write to A.
        const verifyStillActive = async () => {
          await assertLeaseHeld();
          const fresh = await ctx.runQuery(internal.publish.internal.getDraftForPushInternal, {
            draftId,
          });
          if (
            !fresh ||
            fresh.draft.state.kind !== "pushing" ||
            fresh.draft.state.attemptId !== attemptId ||
            resolveVerifiedExternalId("play", fresh.appConn, fresh.storeRow) !== packageName
          ) {
            throw new Error(
              "App was deleted or Google Play package link changed before push; aborted safely.",
            );
          }
        };
        await verifyStillActive();

        const res = await applyPlayChanges(sa, {
          packageName,
          dryRun: false,
          changesNotSentForReview: pushState.changesNotSentForReview,
          items,
          beforeCommit: verifyStillActive,
        });

        if (!res.committed || res.appliedIds.length === 0) {
          throw new Error(
            res.failedItems.map((f) => f.error).join("; ") || "Google Play edit failed to commit.",
          );
        }

        const rawStoreState = res.changesNotSentForReview
          ? "CHANGES_NOT_SENT_FOR_REVIEW"
          : "COMMITTED";

        const playSubmissions: Array<{
          targetKey: string;
          subjectType: "track_rollout" | "listing_update";
          label: string;
          status: "submitted";
          rawStoreState: string;
        }> = [];

        if (res.updatedTracks && res.updatedTracks.length > 0) {
          // Reuse canonical `play:track:<track>:<versionCodes>` target keys matching
          // `extractPlayReconcileSubmissions` so the post-push `runPlaySync` updates the same row
          // instead of creating a duplicate active submission that drops inbound Play review emails.
          for (const ut of res.updatedTracks) {
            playSubmissions.push({
              targetKey: formatPlayTrackTargetKey(ut.track, ut.versionCodes),
              subjectType: "track_rollout",
              label: formatPlayTrackLabel(ut.track, ut.name, ut.versionCodes),
              status: "submitted",
              rawStoreState,
            });
          }
        } else {
          // Listing/details/media-only update: borrow the live production version tag only when no
          // active (`inProgress`/`halted`) track release shares that version (avoiding email ambiguity).
          let versionTag: string | undefined;
          if (
            storeRow &&
            (storeRow.state.kind === "connected" || storeRow.state.kind === "error") &&
            storeRow.state.snapshotJson
          ) {
            try {
              const snap = JSON.parse(storeRow.state.snapshotJson) as PlayFullSnapshot;
              const targetTrack =
                snap.tracks.find((t) => t.track === "production") ?? snap.tracks[0];
              const rel = targetTrack?.releases[0];
              if (rel && rel.status === "completed") {
                const candidateName = rel.name?.trim();
                const candidateCodes = new Set(rel.versionCodes ?? []);
                // Treat any reconciled non-live track (including inProgress, halted, OR unserved
                // completed production releases still in review) sharing an exact version token as a conflict.
                const hasExactToken = (haystack: string, token: string): boolean => {
                  const escaped = token.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                  if (!escaped) return false;
                  return new RegExp(`(?<![a-z0-9._-])${escaped}(?![a-z0-9._-])`, "i").test(
                    haystack,
                  );
                };
                const reconciled = extractPlayReconcileSubmissions(snap);
                const hasActiveTrackConflict = reconciled.some((sub) => {
                  if (sub.status === "live") return false;
                  if (candidateName && hasExactToken(sub.label, candidateName)) return true;
                  for (const vc of candidateCodes) {
                    if (hasExactToken(sub.targetKey, vc) || hasExactToken(sub.label, vc)) {
                      return true;
                    }
                  }
                  return false;
                });
                if (!hasActiveTrackConflict) {
                  const parts = [
                    candidateName,
                    rel.versionCodes?.[0] ? `(${rel.versionCodes[0]})` : undefined,
                  ].filter(Boolean);
                  if (parts.length > 0) versionTag = parts.join(" ");
                }
              }
            } catch {
              // ignore malformed snapshot
            }
          }

          playSubmissions.push({
            targetKey: `play:draft:${draft._id}`,
            subjectType: "listing_update",
            label: versionTag
              ? `Google Play listing update ${versionTag}`
              : "Google Play listing update",
            status: "submitted",
            rawStoreState,
          });
        }

        const [primaryPlaySub, ...extraPlaySubs] = playSubmissions;

        if (res.failedItems.length > 0) {
          const remainingIndices = res.failedItems
            .map((f) => Number(f.changeItemId))
            .filter((n) => Number.isInteger(n) && n >= 0 && n < draft.changes.length);
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            attemptId,
            ok: false,
            summary: `Partially committed ${res.appliedIds.length} Google Play change(s); ${res.failedItems.length} failed.`,
            error: `Partially committed ${res.appliedIds.length} change(s), but ${res.failedItems.length} failed: ${res.failedItems.map((f) => f.error).join("; ")}`,
            remainingChangeIndices: remainingIndices,
            ...(primaryPlaySub ? { submission: primaryPlaySub } : {}),
            ...(extraPlaySubs.length > 0 ? { extraSubmissions: extraPlaySubs } : {}),
            source: "play_api",
          });
        } else {
          await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
            draftId,
            attemptId,
            ok: true,
            summary:
              res.commitMessage ??
              `Committed ${res.appliedIds.length} Google Play change(s) to ${packageName}.`,
            ...(primaryPlaySub ? { submission: primaryPlaySub } : {}),
            ...(extraPlaySubs.length > 0 ? { extraSubmissions: extraPlaySubs } : {}),
            source: "play_api",
          });
        }

        const pushedTrackKeys = new Set(
          playSubmissions.filter((s) => s.subjectType === "track_rollout").map((s) => s.targetKey),
        );
        await runPlaySync(ctx, {
          app,
          account,
          appConn,
          storeRow,
          identifier: packageName,
          source: "play_api",
          skipLock: true,
          ...(pushedTrackKeys.size > 0 ? { skipLiveTargetKeys: pushedTrackKeys } : {}),
        });
      });
    } catch (err) {
      await ctx.runMutation(internal.publish.internal.recordPushOutcomeInternal, {
        draftId,
        attemptId,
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
        ? mapAppleVersionAndPhasedReleaseToLifecycle(polled.versionState, polled.phasedReleaseState)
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
          title: `App Store status: ${mapped}${raw ? ` (${raw})` : ""}${polled.phasedReleaseState ? ` [phased: ${polled.phasedReleaseState}]` : ""}`,
          source: "apple_api",
        });
        return { ok: true, message: `Apple submission transitioned to ${mapped}.` };
      }
      return {
        ok: true,
        message: `Apple submission remains ${submission.state.kind} (${raw ?? "pending"}).`,
      };
    }

    // Google Play poll: uses Reporting API only (never opens an Android Publisher Edit) so background
    // polling never invalidates concurrent edits or auto-promotes unreviewed changes to `live`.
    const packageName = resolveVerifiedExternalId("play", appConn, storeRow);
    if (!packageName) return { ok: false, message: "Verified Google Play link missing." };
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
    {
      userId,
      appId,
      store,
      storeAction,
    }: {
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
      const appleStoreRow = data.stores.find((s) => s.store === "apple");
      const linkedAppleAppId = resolveVerifiedExternalId("apple", data.appConn, appleStoreRow);
      if (!linkedAppleAppId) {
        throw new ConvexError("Verified Apple App Store link is missing; connect this app first.");
      }
      const creds = await unsealAppleCreds(data.app.userId, data.account);
      const res = await performAppleStoreAction(
        creds,
        linkedAppleAppId,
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
    const playStoreRow = data.stores.find((s) => s.store === "play");
    const packageName = resolveVerifiedExternalId("play", data.appConn, playStoreRow);
    if (!packageName) {
      throw new ConvexError(
        "Verified Google Play packageName is not linked yet; run connect first.",
      );
    }
    const sa = await unsealPlaySa(data.app.userId, data.account);
    const runAction = () =>
      performPlayStoreAction(sa, {
        ...storeAction,
        packageName,
      });
    const res =
      storeAction.type === "play_rollout"
        ? await withPlayEditLock(ctx, playEditLockKey(sa, packageName), () => runAction())
        : await runAction();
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
