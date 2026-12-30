import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import {
  extractNotificationToken,
  hasAuthenticatedStoreSender,
  isTrustedStoreEmailSender,
  parseStoreNotificationEmail,
} from "../convex/publish/mail";
import { sealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
import {
  classifyAppleWebhookEvent,
  isPlayTrackConfirmedServing,
  REDACTED_SECRET_VALUE,
  validateStagedChangesLocal,
} from "../convex/publish/shared";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
process.env.CONNECTIONS_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

function createTestEnv() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  return t;
}

async function seedApp(t: ReturnType<typeof createTestEnv>) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const appId = await ctx.db.insert("apps", {
      userId,
      idempotencyKey: "pub-test-1",
      name: "Orbit Weather",
      platforms: ["web", "ios", "android"],
      features: ["authentication"],
      visibility: "private",
      state: {
        kind: "ready",
        slug: "orbit-weather",
        github: {
          owner: "disposabl-dev",
          installationId: "12345",
          repoName: "orbit-weather",
          repositoryId: 999,
        },
        convex: {
          teamId: 1,
          projectId: 2,
          deploymentName: "orbit-weather",
          siteUrl: "https://orbit-weather.convex.site",
        },
        readyAt: Date.now(),
      },
    });
    return { userId, appId };
  });
}

describe("native publishing backend", () => {
  test("stages edits locally before store connection, enforces dry-run before submit, and tracks preview URLs", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    // 1. Stage Apple & Play edits while app is still unlinked (pre-submission)
    const stagedApple = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      identifier: "dev.disposabl.orbitweather",
      changes: [
        { field: "appInfoLocalization.name", after: "Orbit Weather", locale: "en-US" },
        { field: "appInfoLocalization.subtitle", after: "Hyperlocal radar & alerts", locale: "en-US" },
        {
          field: "versionLocalization.description",
          after: "Track storms and live radar across every neighborhood.",
          locale: "en-US",
        },
      ],
      source: "cli",
    });
    expect(stagedApple.stagedCount).toBe(3);
    expect(stagedApple.revision).toBe(2);
    expect(stagedApple.previewUrl).toContain(`/apps/${appId}/stores/app-store`);

    const overview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(overview.stores.apple?.state.kind).toBe("unlinked");
    expect(overview.drafts.apple?.changes).toHaveLength(3);
    expect(overview.previewUrls.appStore).toContain(`/apps/${appId}/stores/app-store`);
    expect(overview.previewUrls.playStore).toContain(`/apps/${appId}/stores/play-store`);

    // 2. Submitting while unlinked fails with clear instructions
    await expect(
      t.mutation(internal.publish.internal.submit, {
        userId,
        appId,
        store: "apple",
      }),
    ).rejects.toThrow("not yet connected to a verified App Store Connect");

    // 3. Connect store + persist per-app link on appConnections
    const appleSnapshot = JSON.stringify({
      fetchedAt: Date.now(),
      apiVersion: "4.6.1",
      app: { id: "673999", name: "Orbit Weather", bundleId: "dev.disposabl.orbitweather", sku: "ORBIT", primaryLocale: "en-US" },
      appInfos: [{ id: "ai1", localizations: [{ id: "ail1", locale: "en-US", name: "Orbit Weather" }] }],
      versions: [{ id: "ver1", platform: "IOS", versionString: "1.0.0", state: "READY_FOR_DISTRIBUTION", isEditable: false, isLive: true, localizations: [{ id: "vl1", locale: "en-US", promotionalText: "Old promo" }] }],
      media: [],
      builds: [],
      reviewSubmissions: [],
      monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
    });

    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.orbitweather",
      status: "connected",
      externalId: "673999",
      snapshotJson: appleSnapshot,
      appleStoreConn: {
        bundleId: "dev.disposabl.orbitweather",
        externalId: "673999",
        emailToken: "tok_apple_12345678",
      },
      source: "apple_api",
    });

    // Verify app-specific store link lives on appConnections
    const appConn = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
    );
    expect(appConn?.appleStore?.externalId).toBe("673999");

    // 4. Submitting without dry-run MUST be refused
    await expect(
      t.mutation(internal.publish.internal.submit, {
        userId,
        appId,
        store: "apple",
      }),
    ).rejects.toThrow("Dry-run validation must pass");

    // 5. Record passing dry-run, then allow discard & comment
    await t.mutation(internal.publish.internal.recordDryRunInternal, {
      draftId: stagedApple.draftId,
      dryRun: {
        revision: stagedApple.revision,
        ok: true,
        checkedAt: Date.now(),
        remoteValidated: false,
        rateLimitOk: true,
        cooldownRemainingMs: 0,
        issues: [],
      },
      source: "cli",
    });

    const commentRes = await t.mutation(internal.publish.internal.addComment, {
      userId,
      appId,
      store: "apple",
      title: "Reviewer note",
      body: "Demo credentials verified.",
      source: "cli",
    });
    expect(commentRes.eventId).toBeTruthy();

    const discarded = await t.mutation(internal.publish.internal.discard, {
      userId,
      appId,
      store: "apple",
    });
    expect(discarded.action).toBe("discarded");
  });

  test("tracks submission lifecycle (submitted -> reviewing -> approved -> rolling_out -> live) and rejects -> resubmit", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:release:1.2.0",
      subjectType: "app_version",
      label: "Google Play 1.2.0",
      status: "submitted",
      rawStoreState: "COMMITTED",
      title: "Submitted to Google Play",
      source: "play_api",
    });

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:release:1.2.0",
      status: "reviewing",
      title: "Google Play reviewing",
      body: "Additional review required for background location disclosure.",
      source: "resend_email",
    });

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:release:1.2.0",
      status: "approved",
      title: "Google Play approved — Managed Publishing ready",
      source: "resend_email",
      managedPublishingDetected: true,
    });

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:release:1.2.0",
      status: "rolling_out",
      rolloutPercent: 25,
      title: "Rolling out to 25%",
      source: "play_api",
    });

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:release:1.2.0",
      status: "live",
      title: "Google Play confirmed update is live",
      source: "resend_email",
    });

    const overview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(overview.submissions).toHaveLength(1);
    expect(overview.submissions[0]?.state.kind).toBe("live");
    expect(overview.events.length).toBeGreaterThanOrEqual(5);
  });

  test("validates cross-store compliance rules and preview URL guards in local dry-run", () => {
    const appleCheck = validateStagedChangesLocal({
      store: "apple",
      changes: [
        {
          resource: "versionLocalization",
          field: "versionLocalization.description",
          op: "set",
          after: "Also available on Android and Google Play!",
          locale: "en-US",
        },
        {
          resource: "versionLocalization",
          field: "versionLocalization.supportUrl",
          op: "set",
          after: "https://www.disposabl.dev/apps/abc/stores/app-store",
          locale: "en-US",
        },
      ],
    });
    expect(appleCheck.issues.some((i) => i.severity === "warning" && i.message.includes("2.3.10"))).toBe(true);
    expect(
      appleCheck.issues.some((i) => i.severity === "error" && i.message.includes("preview URL")),
    ).toBe(true);

    const playCheck = validateStagedChangesLocal({
      store: "play",
      changes: [
        {
          resource: "listing",
          field: "listing.shortDescription",
          op: "set",
          after: "Best iPhone and App Store companion",
          locale: "en-US",
        },
      ],
    });
    expect(
      playCheck.issues.some((i) => i.severity === "warning" && i.message.includes("iOS")),
    ).toBe(true);
  });

  test("parses Resend inbound review emails for Google Play and Apple Resolution Center", () => {
    expect(extractNotificationToken(["Play <publish+abc123456789@mail.disposabl.dev>"])).toBe(
      "abc123456789",
    );

    const playRejected = parseStoreNotificationEmail({
      from: "Google Play <googleplay-developer-support@google.com>",
      subject: "Update rejected for Orbit Weather (com.disposabl.orbit)",
      bodyText: "Policy violation: Your app description includes unverified claims.",
    });
    expect(playRejected.store).toBe("play");
    expect(playRejected.matchedStatus).toBe("rejected");
    expect(playRejected.comment).toContain("Policy violation");

    const playManaged = parseStoreNotificationEmail({
      from: "Google Play <no-reply@google.com>",
      subject: "Changes ready to publish on Google Play",
      bodyText: "Your changes are approved and ready to publish via Managed Publishing.",
    });
    expect(playManaged.matchedStatus).toBe("approved");
    expect(playManaged.isManagedPublishingReady).toBe(true);

    const appleRes = parseStoreNotificationEmail({
      from: "App Store Connect <no_reply@email.apple.com>",
      subject: "There is a message from App Review in Resolution Center",
      bodyText: "Please provide a demo video showing HealthKit integration.",
      expectedStore: "apple",
    });
    expect(appleRes.store).toBe("apple");
    expect(appleRes.matchedStatus).toBe("reviewing");
    expect(appleRes.comment).toContain("HealthKit");

    // Regression: Apple rejection mentioning Resolution Center + quoting "Google Play" (Guideline 2.3.10)
    const appleRejection = parseStoreNotificationEmail({
      from: "App Store Connect <no_reply@email.apple.com>",
      subject: "Your submission was rejected — see Resolution Center",
      bodyText:
        "Guideline 2.3.10: Your metadata mentions Google Play. Visit Resolution Center to respond.",
      expectedStore: "apple",
    });
    expect(appleRejection.store).toBe("apple");
    expect(appleRejection.matchedStatus).toBe("rejected");

    // Sender trust verification prevents outside emails from mutating review status
    expect(isTrustedStoreEmailSender("apple", "App Store Connect <no_reply@email.apple.com>")).toBe(true);
    expect(isTrustedStoreEmailSender("play", "Google Play <googleplay-developer-support@google.com>")).toBe(true);
    expect(isTrustedStoreEmailSender("play", "Google Play <attacker@gmail.com>")).toBe(false);
    expect(isTrustedStoreEmailSender("apple", "fake@apple.com.evil.org")).toBe(false);
    expect(
      isTrustedStoreEmailSender("apple", '"App Store <no_reply@email.apple.com>" <attacker@evil.com>'),
    ).toBe(false);
    expect(
      isTrustedStoreEmailSender("play", '"Google Play <no-reply@google.com>" <spoof@evil.com>'),
    ).toBe(false);

    // Unsupported media reorder fails closed in dry-run validation
    const reorderCheck = validateStagedChangesLocal({
      store: "apple",
      changes: [{ resource: "media", field: "media.screenshot", op: "reorder", locale: "en-US" }],
    });
    expect(reorderCheck.issues.some((i) => i.severity === "error" && i.message.includes("reordering"))).toBe(true);
  });

  test("fences push outcomes by attemptId, keeps pushed drafts visible while in review, and cleans up discarded media", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    // Connect Apple store
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.orbitweather",
      status: "connected",
      externalId: "673999",
      snapshotJson: JSON.stringify({
        fetchedAt: Date.now(),
        apiVersion: "4.6.1",
        app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbitweather", sku: "O", primaryLocale: "en-US" },
        appInfos: [],
        versions: [{ id: "v1", platform: "IOS", versionString: "1.0", state: "READY_FOR_DISTRIBUTION", isEditable: false, isLive: true, localizations: [] }],
        media: [],
        builds: [],
        reviewSubmissions: [],
        monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
      }),
      source: "apple_api",
    });

    // Stage + dry-run + manually put draft in pushing with attemptId "att-new"
    const staged = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [{ field: "versionLocalization.promotionalText", after: "New promo", locale: "en-US" }],
    });
    await t.mutation(internal.publish.internal.recordDryRunInternal, {
      draftId: staged.draftId,
      dryRun: {
        revision: staged.revision,
        ok: true,
        checkedAt: Date.now(),
        remoteValidated: false,
        rateLimitOk: true,
        cooldownRemainingMs: 0,
        issues: [],
      },
      source: "cli",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", staged.draftId, {
        state: {
          kind: "pushing",
          revision: staged.revision,
          attemptId: "att-new",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: false,
        },
      });
    });

    // 1. Second submit while pushing is rejected (409)
    await expect(
      t.mutation(internal.publish.internal.submit, { userId, appId, store: "apple" }),
    ).rejects.toThrow("already in progress");

    // 2. Stale attemptId cannot complete or fail the current push
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: staged.draftId,
      attemptId: "att-stale-old",
      ok: false,
      summary: "Stale timeout",
      error: "Old attempt failed",
      source: "apple_api",
    });
    const stillPushing = await t.run((ctx) => ctx.db.get("publishDrafts", staged.draftId));
    expect(stillPushing?.state.kind).toBe("pushing");

    // 3. Matching attemptId transitions draft to `pushed` with linked `submitted` submission
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: staged.draftId,
      attemptId: "att-new",
      ok: true,
      summary: "Applied 1 change",
      submission: {
        targetKey: "apple:version:v2",
        subjectType: "listing_update",
        label: "App Store listing update",
        status: "submitted",
      },
      source: "apple_api",
    });

    // 4. While submission is still `submitted`, `publish.get` keeps the pushed draft visible for `!` diffs
    const duringReview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(duringReview.drafts.apple?.state.kind).toBe("pushed");

    // Once submission goes `live`, pushed draft clears from active preview
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      targetKey: "apple:version:v2",
      status: "live",
      title: "Live",
      source: "apple_webhook",
    });
    const afterLive = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterLive.drafts.apple).toBeNull();
  });

  test("enforces strict write access on publish.get, rejects unverified mediaStorageId, blocks cross-app comment refs, and guards deleted apps", async () => {
    const t = createTestEnv();
    const { userId: ownerId, appId: appA } = await seedApp(t);

    // Create a public app owned by ownerId + another user (stranger) + second app B
    const { strangerId, appB, foreignStorageId } = await t.run(async (ctx) => {
      await ctx.db.patch("apps", appA, { visibility: "public" });
      const strangerId = await ctx.db.insert("users", {});
      const appB = await ctx.db.insert("apps", {
        userId: strangerId,
        idempotencyKey: "pub-test-b",
        name: "Other App",
        platforms: ["ios"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "other-app",
          github: {
            owner: "other",
            installationId: "999",
            repoName: "other-app",
            repositoryId: 888,
          },
          convex: {
            teamId: 1,
            projectId: 3,
            deploymentName: "other-app",
            siteUrl: "https://other-app.convex.site",
          },
          readyAt: Date.now(),
        },
      });
      const foreignStorageId = await ctx.storage.store(new Blob(["secret"], { type: "text/plain" }));
      return { strangerId, appB, foreignStorageId };
    });

    // 1. Signed-in stranger CANNOT read publishing data on a public app
    await expect(
      t.query(internal.publish.internal.get, { userId: strangerId, appId: appA }),
    ).rejects.toThrow("permission");

    // 2. demoAccountPassword is stripped from publish.get responses
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: appA,
      store: "apple",
      identifier: "dev.disposabl.orbitweather",
      status: "connected",
      externalId: "673999",
      snapshotJson: JSON.stringify({
        fetchedAt: Date.now(),
        apiVersion: "4.6.1",
        app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbitweather", sku: "O", primaryLocale: "en-US" },
        appInfos: [],
        versions: [
          {
            id: "v1",
            platform: "IOS",
            versionString: "1.0",
            state: "READY_FOR_DISTRIBUTION",
            isEditable: false,
            isLive: true,
            localizations: [],
            reviewDetail: {
              id: "rd1",
              demoAccountName: "demo@example.com",
              demoAccountPassword: "super-secret-password",
            },
          },
        ],
        media: [],
        builds: [],
        reviewSubmissions: [],
        monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
      }),
      source: "apple_api",
    });
    const ownerOverview = await t.query(internal.publish.internal.get, { userId: ownerId, appId: appA });
    expect(ownerOverview.stores.apple?.state.kind).toBe("connected");
    if (ownerOverview.stores.apple?.state.kind === "connected") {
      expect(ownerOverview.stores.apple.state.snapshotJson).not.toContain("super-secret-password");
    }

    // 3. Staging an unverified foreign mediaStorageId or unsupported reorder op is rejected
    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId: ownerId,
        appId: appA,
        store: "apple",
        changes: [
          {
            resource: "media",
            field: "media.screenshot",
            op: "reorder",
            locale: "en-US",
          },
        ],
      }),
    ).rejects.toThrow("reordering is not supported");

    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId: ownerId,
        appId: appA,
        store: "apple",
        changes: [
          {
            resource: "media",
            field: "media.screenshot",
            op: "upload",
            locale: "en-US",
            slotType: "APP_IPHONE_67",
            mediaStorageId: foreignStorageId,
          },
        ],
      }),
    ).rejects.toThrow("Unverified mediaStorageId");

    // 4. Cross-app submissionId in addComment is rejected
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId: appB,
      store: "apple",
      targetKey: "apple:version:b1",
      status: "submitted",
      title: "Submitted B",
      source: "apple_api",
    });
    const bOverview = await t.query(internal.publish.internal.get, { userId: strangerId, appId: appB });
    const appBSubId = bOverview.submissions[0]!._id;
    await expect(
      t.mutation(internal.publish.internal.addComment, {
        userId: ownerId,
        appId: appA,
        store: "apple",
        body: "Forged comment",
        submissionId: appBSubId,
      }),
    ).rejects.toThrow("Submission not found");

    // 5. Fallback email updates after a terminal `live` submission mint a new key instead of deadlocking
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId: appA,
      store: "play",
      status: "live",
      title: "First release live",
      source: "resend_email",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId: appA,
      store: "play",
      status: "rejected",
      reason: "Second release rejected",
      title: "Second release rejected",
      source: "resend_email",
    });
    const afterTwo = await t.query(internal.publish.internal.get, { userId: ownerId, appId: appA });
    const playSubs = afterTwo.submissions.filter((s) => s.store === "play");
    expect(playSubs.some((s) => s.state.kind === "rejected")).toBe(true);

    // 6. Async writes after app deletion are safe no-ops and do not resurrect rows
    await t.run(async (ctx) => {
      await ctx.db.delete("apps", appB);
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: appB,
      store: "apple",
      identifier: "dev.disposabl.other",
      status: "connected",
      externalId: "999",
      snapshotJson: "{}",
      source: "apple_api",
    });
    const resurrected = await t.run((ctx) =>
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", appB).eq("store", "apple"))
        .unique(),
    );
    expect(resurrected).toBeNull();
  });

  test("staging a correction after a failed push reopens and merges into the failed draft without losing remaining edits", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    const staged = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "listing",
          field: "listing.title",
          locale: "en-US",
          op: "set",
          after: "Orbit Weather",
        },
        {
          resource: "listing",
          field: "listing.shortDescription",
          locale: "en-US",
          op: "set",
          after: "Bad rejected copy",
        },
      ],
    });
    await t.mutation(internal.publish.internal.recordDryRunInternal, {
      draftId: staged.draftId,
      dryRun: {
        revision: staged.revision,
        ok: true,
        checkedAt: Date.now(),
        remoteValidated: false,
        rateLimitOk: true,
        cooldownRemainingMs: 0,
        issues: [],
      },
      source: "cli",
    });

    // Simulate failed push on that draft
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", staged.draftId, {
        state: {
          kind: "failed",
          revision: staged.revision,
          failedAt: Date.now(),
          error: "shortDescription rejected",
        },
      });
    });

    // Stage a correction for only `listing.shortDescription`; `listing.title` must be preserved
    const fixed = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "listing",
          field: "listing.shortDescription",
          locale: "en-US",
          op: "set",
          after: "Clean local radar alerts",
        },
      ],
    });
    expect(fixed.draftId).toBe(staged.draftId);
    expect(fixed.stagedCount).toBe(2);

    const overview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(overview.drafts.play?.state.kind).toBe("draft");
    expect(overview.drafts.play?.changes.map((c) => `${c.field}=${c.after}`).sort()).toEqual([
      "listing.shortDescription=Clean local radar alerts",
      "listing.title=Orbit Weather",
    ]);
  });

  test("rejects multi-mailbox From headers, isolates MAC_OS staging from IOS snapshot copy, and retains retryable review.submit on failed review request", async () => {
    // 1. Multi-mailbox & malformed From: headers are rejected fail-closed while quoted commas work
    expect(
      isTrustedStoreEmailSender("apple", "attacker@evil.com, <no_reply@email.apple.com>"),
    ).toBe(false);
    expect(
      isTrustedStoreEmailSender("apple", "<attacker@evil.com>, <no_reply@email.apple.com>"),
    ).toBe(false);
    expect(
      isTrustedStoreEmailSender("apple", "attacker@evil.com <no_reply@email.apple.com>"),
    ).toBe(false);
    expect(
      isTrustedStoreEmailSender(
        "apple",
        '"App Store <no_reply@email.apple.com>" <attacker@evil.com>',
      ),
    ).toBe(false);
    expect(
      isTrustedStoreEmailSender("apple", '"Apple, Inc." <no_reply@email.apple.com>'),
    ).toBe(true);
    expect(
      isTrustedStoreEmailSender("play", "attacker@evil.com, <googleplay-noreply@google.com>"),
    ).toBe(false);

    // 2. Staging first-time MAC_OS description matching live IOS copy is NOT dropped
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.orbitweather",
      status: "connected",
      externalId: "673999",
      snapshotJson: JSON.stringify({
        fetchedAt: Date.now(),
        apiVersion: "4.6.1",
        app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbitweather", sku: "O", primaryLocale: "en-US" },
        appInfos: [],
        versions: [
          {
            id: "v-ios",
            platform: "IOS",
            versionString: "1.2.0",
            state: "READY_FOR_DISTRIBUTION",
            isEditable: false,
            isLive: true,
            localizations: [{ id: "vl-ios", locale: "en-US", description: "Shared cross-platform copy" }],
          },
        ],
        media: [],
        builds: [],
        reviewSubmissions: [],
        monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
      }),
      source: "apple_api",
    });

    const macStaged = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [
        {
          resource: "versionLocalization",
          field: "versionLocalization.description",
          locale: "en-US",
          platform: "MAC_OS",
          op: "set",
          after: "Shared cross-platform copy",
        },
      ],
    });
    expect(macStaged.stagedCount).toBe(1);

    // 3. Failed review submission replaces saved edits with retryable review.submit on failed draft
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", macStaged.draftId, {
        state: {
          kind: "pushing",
          revision: macStaged.revision,
          attemptId: "att-rev-fail",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: true,
        },
      });
    });
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: macStaged.draftId,
      attemptId: "att-rev-fail",
      ok: false,
      summary: "Saved 1 change, review submission failed",
      error: "503 Service Unavailable",
      remainingChangeIndices: [],
      appendChanges: [
        {
          resource: "reviewSubmission",
          field: "review.submit",
          platform: "MAC_OS",
          op: "set",
          targetId: "rs-123",
          after: JSON.stringify({ versionId: "v-mac", reviewSubmissionId: "rs-123" }),
        },
      ],
      reviewSubmissionError: "503 Service Unavailable",
      source: "apple_api",
    });

    const afterReviewFail = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterReviewFail.drafts.apple?.state.kind).toBe("failed");
    expect(afterReviewFail.drafts.apple?.changes).toHaveLength(1);
    expect(afterReviewFail.drafts.apple?.changes[0]?.field).toBe("review.submit");
    expect(afterReviewFail.drafts.apple?.changes[0]?.targetId).toBe("rs-123");
  });

  test("seals & redacts demoAccountPassword, validates email auth/dedup/matching, fences relinks/deletes, checks failed expectedRevision, and cleans superseded replacement blobs", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    // 1. P0: staging demoAccountPassword seals at rest and redacts in publish.get + dryRun diff
    const secretStaged = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [
        {
          resource: "reviewDetail",
          field: "reviewDetail.demoAccountPassword",
          op: "set",
          after: "SuperSecretDemoPass!99",
        },
      ],
    });
    const rawDraft = await t.run((ctx) => ctx.db.get("publishDrafts", secretStaged.draftId));
    expect(rawDraft?.changes[0]?.after).not.toBe("SuperSecretDemoPass!99");
    expect(rawDraft?.changes[0]?.after?.length).toBeGreaterThan(20);

    const overview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(overview.drafts.apple?.changes[0]?.after).toBe(REDACTED_SECRET_VALUE);
    expect(JSON.stringify(overview)).not.toContain("SuperSecretDemoPass!99");
    const dryRunLocal = validateStagedChangesLocal({
      store: "apple",
      changes: rawDraft!.changes,
    });
    expect(dryRunLocal.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(dryRunLocal.diff[0]?.after).toBe(REDACTED_SECRET_VALUE);

    // 2. Unknown fields & invalid platforms are rejected fail-closed; valid alias `macos` normalizes to `MAC_OS`
    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [
          {
            resource: "appInfo",
            field: "appInfo.primaryCatgory",
            op: "set",
            after: "WEATHER",
          },
        ],
      }),
    ).rejects.toThrow("Unknown field key");

    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [
          {
            resource: "versionLocalization",
            field: "versionLocalization.description",
            platform: "linux",
            op: "set",
            after: "Desc",
          },
        ],
      }),
    ).rejects.toThrow("Invalid apple platform");

    const macNorm = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [
        {
          resource: "versionLocalization",
          field: "versionLocalization.description",
          platform: "macos",
          locale: "en-US",
          op: "set",
          after: "macOS normalized copy",
        },
      ],
    });
    const normDoc = await t.run((ctx) => ctx.db.get("publishDrafts", macNorm.draftId));
    expect(
      normDoc?.changes.find((c) => c.field === "versionLocalization.description")?.platform,
    ).toBe("MAC_OS");

    // 3. Deleted blob cannot be restaged with an old sealed mediaUploadToken; restaging replacement cleans superseded blob
    const { blob1, token1, blob2, token2, deletedBlob, deletedToken } = await t.run(async (ctx) => {
      const b1 = await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
      const b2 = await ctx.storage.store(new Blob([new Uint8Array([4, 5, 6])], { type: "image/png" }));
      const bDel = await ctx.storage.store(new Blob([new Uint8Array([7, 8, 9])], { type: "image/png" }));
      const t1 = await sealSecret(userId, SCOPES.appPublishMedia(appId), b1);
      const t2 = await sealSecret(userId, SCOPES.appPublishMedia(appId), b2);
      const tDel = await sealSecret(userId, SCOPES.appPublishMedia(appId), bDel);
      await ctx.storage.delete(bDel);
      return { blob1: b1, token1: t1, blob2: b2, token2: t2, deletedBlob: bDel, deletedToken: tDel };
    });

    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [
          {
            resource: "media",
            field: "media.screenshot",
            op: "upload",
            locale: "en-US",
            slotType: "APP_IPHONE_67",
            mediaStorageId: deletedBlob,
            mediaUploadToken: deletedToken,
          },
        ],
      }),
    ).rejects.toThrow("no longer exists");

    await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [
        {
          resource: "media",
          field: "media.screenshot",
          op: "replace",
          locale: "en-US",
          slotType: "APP_IPHONE_67",
          externalMediaId: "ss-1",
          mediaStorageId: blob1,
          mediaUploadToken: token1,
        },
      ],
    });
    await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "apple",
      changes: [
        {
          resource: "media",
          field: "media.screenshot",
          op: "replace",
          locale: "en-US",
          slotType: "APP_IPHONE_67",
          externalMediaId: "ss-1",
          mediaStorageId: blob2,
          mediaUploadToken: token2,
        },
      ],
    });
    const blob1StillThere = await t.run((ctx) => ctx.db.system.get("_storage", blob1));
    const blob2StillThere = await t.run((ctx) => ctx.db.system.get("_storage", blob2));
    expect(blob1StillThere).toBeNull();
    expect(blob2StillThere).not.toBeNull();

    // 4. Relinking invalidates dryRun, fails mismatched pushing drafts, and rejects stale sync writebacks
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appA",
      status: "connected",
      externalId: "com.example.appA",
      snapshotJson: "{}",
      playStoreConn: { packageName: "com.example.appA", emailToken: "tok_a_123456" },
      source: "play_api",
    });
    const playStaged = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [{ resource: "listing", field: "listing.title", locale: "en-US", op: "set", after: "Title A" }],
    });
    await t.mutation(internal.publish.internal.recordDryRunInternal, {
      draftId: playStaged.draftId,
      dryRun: {
        revision: playStaged.revision,
        ok: true,
        checkedAt: Date.now(),
        remoteValidated: false,
        rateLimitOk: true,
        cooldownRemainingMs: 0,
        targetExternalId: "com.example.appA",
        issues: [],
      },
      source: "cli",
    });
    // Relink to appB -> dryRun invalidated!
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appB",
      status: "connected",
      externalId: "com.example.appB",
      snapshotJson: "{}",
      playStoreConn: { packageName: "com.example.appB", emailToken: "tok_a_123456" },
      expectedExternalId: "com.example.appA",
      source: "play_api",
    });
    // Stale sync for appA must NOT overwrite appB!
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appA",
      status: "connected",
      externalId: "com.example.appA",
      snapshotJson: "{\"stale\":true}",
      expectedExternalId: "com.example.appA",
      source: "play_api",
    });
    const afterStale = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterStale.stores.play?.state.kind).toBe("connected");
    if (afterStale.stores.play?.state.kind === "connected") {
      expect(afterStale.stores.play.state.externalId).toBe("com.example.appB");
    }
    expect(afterStale.drafts.play?.state.kind).toBe("draft");
    if (afterStale.drafts.play?.state.kind === "draft") {
      expect(afterStale.drafts.play.state.dryRun).toBeUndefined();
    }

    // 5. Failed draft submit still enforces expectedRevision
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", playStaged.draftId, {
        state: { kind: "failed", revision: 5, failedAt: Date.now(), error: "boom" },
      });
    });
    await expect(
      t.mutation(internal.publish.internal.submit, {
        userId,
        appId,
        store: "play",
        expectedRevision: 4,
      }),
    ).rejects.toThrow("expected revision 4, current is 5");

    // 6. Inbound mail authentication, atomic externalEventId dedup, and unambiguous multi-release matching
    expect(hasAuthenticatedStoreSender("apple", "no_reply@email.apple.com", undefined)).toBe(false);
    expect(
      hasAuthenticatedStoreSender("apple", "no_reply@email.apple.com", {
        "Authentication-Results": "mx.resend.com; dmarc=fail header.from=email.apple.com",
      }),
    ).toBe(false);
    expect(
      hasAuthenticatedStoreSender("apple", "no_reply@email.apple.com", {
        "Authentication-Results":
          "mx.resend.com; dkim=pass header.d=email.apple.com; dmarc=pass header.from=email.apple.com",
      }),
    ).toBe(true);

    // Two active Play submissions: ambiguous email with no versionHint must NOT advance either;
    // version-matched email with duplicate externalEventId advances only once.
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:v1",
      label: "Google Play 1.0.0",
      status: "submitted",
      title: "Sub 1.0.0",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:v2",
      label: "Google Play 2.0.0",
      status: "submitted",
      title: "Sub 2.0.0",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "live",
      title: "Ambiguous live email",
      externalEventId: "resend:ambig-1",
      source: "resend_email",
    });
    let afterMail = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterMail.submissions.filter((s) => s.store === "play" && s.state.kind === "live")).toHaveLength(0);

    // Now send version-targeted email twice with same externalEventId -> only 1.0.0 becomes live, 2.0.0 stays submitted
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
        appId,
        store: "play",
        status: "live",
        versionHint: "1.0.0",
        title: "Play 1.0.0 live",
        externalEventId: "resend:live-100",
        source: "resend_email",
      });
    }
    afterMail = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterMail.submissions.find((s) => s.targetKey === "play:v1")?.state.kind).toBe("live");
    expect(afterMail.submissions.find((s) => s.targetKey === "play:v2")?.state.kind).toBe("submitted");

    // 7. Deleting app blocks getDraftForPushInternal, loadContextInternal, and requireAppRole
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", appId, {
        state: {
          kind: "deleting",
          slug: "orbit-weather",
          githubOwner: "disposabl-dev",
          githubDeleted: false,
          deleteSeq: 1,
          deletingAt: Date.now(),
        },
      });
    });
    expect(
      await t.query(internal.publish.internal.getDraftForPushInternal, {
        draftId: playStaged.draftId,
      }),
    ).toBeNull();
    expect(
      await t.query(internal.publish.internal.loadContextInternal, { userId, appId }),
    ).toBeNull();
    await expect(
      t.query(internal.publish.internal.get, { userId, appId }),
    ).rejects.toThrow("being deleted");
  });

  test("enforces strict mail authserv/package/version token matching, blocks non-set metadata ops & blank platforms, fences unlinked initial syncs, serializes Play locks across apps, and defers Apple live mail on active rollouts", async () => {
    // 1. Untrusted ARC/relay headers cannot override DMARC failure; support URLs don't spoof packageHint
    expect(
      hasAuthenticatedStoreSender("apple", "no_reply@email.apple.com", [
        {
          name: "Authentication-Results",
          value: "mx.resend.com; dmarc=fail header.from=email.apple.com",
        },
        {
          name: "ARC-Authentication-Results",
          value: "i=1; unrelated.relay.example; dmarc=pass header.from=email.apple.com",
        },
      ]),
    ).toBe(false);
    expect(
      hasAuthenticatedStoreSender("apple", "no_reply@email.apple.com", {
        "Authentication-Results": "evil.example.com; dmarc=pass header.from=email.apple.com",
      }),
    ).toBe(false);
    expect(
      hasAuthenticatedStoreSender("play", "googleplay-noreply@google.com", {
        "Authentication-Results":
          "inbound-smtp.us-east-1.amazonaws.com; dkim=pass header.d=google.com; dmarc=pass header.from=google.com",
      }),
    ).toBe(true);

    const parsedSupportLink = parseStoreNotificationEmail({
      from: "googleplay-noreply@google.com",
      subject: "Update rejected",
      bodyText: "See https://support.google.com/googleplay/answer/123 for com.example.orbit rejection details.",
      expectedStore: "play",
    });
    expect(parsedSupportLink.packageHint).toBe("com.example.orbit");
    expect(parsedSupportLink.matchedStatus).toBe("rejected");

    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    // 2. Non-set metadata op (bypassing password sealing), inherited key `constructor`, and blank platform rejected
    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [
          {
            resource: "reviewDetail",
            field: "reviewDetail.demoAccountPassword",
            op: "delete",
            externalMediaId: "x",
            after: "plaintext-leak",
          },
        ],
      }),
    ).rejects.toThrow('only supports op="set"');

    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [{ resource: "app", field: "constructor", op: "set", after: "x" }],
      }),
    ).rejects.toThrow("Unknown field key");

    await expect(
      t.mutation(internal.publish.internal.stage, {
        userId,
        appId,
        store: "apple",
        changes: [
          {
            resource: "versionLocalization",
            field: "versionLocalization.description",
            platform: "   ",
            op: "set",
            after: "Blank platform",
          },
        ],
      }),
    ).rejects.toThrow("Invalid apple platform");

    // 3. Initial unlinked sync/connect (expectedExternalId: null) cannot overwrite a newer connected app B
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appB",
      status: "connected",
      externalId: "com.example.appB",
      snapshotJson: "{\"pkg\":\"B\"}",
      playStoreConn: { packageName: "com.example.appB", emailToken: "tok_b_123456" },
      expectedExternalId: null,
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appA",
      status: "connected",
      externalId: "com.example.appA",
      snapshotJson: "{\"pkg\":\"A\"}",
      playStoreConn: { packageName: "com.example.appA", emailToken: "tok_a_123456" },
      expectedExternalId: null,
      source: "play_api",
    });
    // Delayed unlinked/error connect writeback (e.g. typo bundle/package) must NOT wipe appB or its connection credentials
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.typo",
      status: "unlinked",
      playStoreConn: { packageName: "com.example.typo", emailToken: "tok_typo_123456" },
      expectedExternalId: null,
      source: "api",
    });
    const afterDelayedInit = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterDelayedInit.stores.play?.state.kind).toBe("connected");
    expect(afterDelayedInit.appLinks.play?.packageName).toBe("com.example.appB");
    const playConnRow = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
    );
    expect(playConnRow?.playStore?.emailToken).toBe("tok_b_123456");

    // 4. Mismatched package mail must NOT flip managedPublishingDetected; exact version tokens don't match 1.2 -> 1.20
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "approved",
      packageHint: "com.other.pkg",
      managedPublishingDetected: true,
      title: "Managed publishing ready for com.other.pkg",
      source: "resend_email",
    });
    const afterMismatchMail = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterMismatchMail.appLinks.play?.managedPublishingDetected).toBeUndefined();

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:v120",
      label: "Google Play 1.20",
      status: "submitted",
      title: "1.20 submitted",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:v20",
      label: "Google Play 2.0",
      status: "submitted",
      title: "2.0 submitted",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "live",
      versionHint: "1.2",
      title: "Version 1.2 live",
      source: "resend_email",
    });
    const afterTokenCheck = await t.query(internal.publish.internal.get, { userId, appId });
    expect(afterTokenCheck.submissions.find((s) => s.targetKey === "play:v120")?.state.kind).toBe("submitted");
    expect(afterTokenCheck.submissions.find((s) => s.targetKey === "play:v20")?.state.kind).toBe("submitted");

    // 5. Play edit lock serializes by service-account + package across distinct apps, and supports renewal
    const lockKey = "svc@proj.iam.gserviceaccount.com::com.example.appb";
    const lock1 = await t.mutation(internal.publish.internal.acquirePlayEditLockInternal, {
      lockKey,
      holder: "worker-app-1",
      ttlMs: 60_000,
    });
    expect(lock1.acquired).toBe(true);
    const lock2 = await t.mutation(internal.publish.internal.acquirePlayEditLockInternal, {
      lockKey,
      holder: "worker-app-2",
      ttlMs: 60_000,
    });
    expect(lock2.acquired).toBe(false);
    expect(
      (
        await t.mutation(internal.publish.internal.renewPlayEditLockInternal, {
          lockKey,
          holder: "worker-app-1",
          ttlMs: 60_000,
        })
      ).ok,
    ).toBe(true);
    await t.mutation(internal.publish.internal.releasePlayEditLockInternal, {
      lockKey,
      holder: "worker-app-1",
    });
    expect(
      (
        await t.mutation(internal.publish.internal.acquirePlayEditLockInternal, {
          lockKey,
          holder: "worker-app-2",
          ttlMs: 60_000,
        })
      ).acquired,
    ).toBe(true);

    // 6. Relinking reopens failed drafts so stale changes cannot retry against new app B without dry-run
    const failedDraft = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [{ resource: "listing", field: "listing.title", locale: "en-US", op: "set", after: "Old B title" }],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", failedDraft.draftId, {
        state: {
          kind: "failed",
          revision: 2,
          targetExternalId: "com.example.appB",
          failedAt: Date.now(),
          error: "failed on B",
        },
      });
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.example.appC",
      status: "connected",
      externalId: "com.example.appC",
      snapshotJson: "{}",
      playStoreConn: { packageName: "com.example.appC", emailToken: "tok_b_123456" },
      expectedExternalId: "com.example.appB",
      source: "play_api",
    });
    await expect(
      t.mutation(internal.publish.internal.submit, { userId, appId, store: "play" }),
    ).rejects.toThrow("Dry-run validation must pass");

    // 7. Apple "Ready for Distribution" email does NOT prematurely end an active phased rollout,
    //    and a live auto-approved listing push uses a draft-scoped key so `apple:version:*` stays `rolling_out`.
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      targetKey: "apple:version:ver-roll",
      label: "iOS 1.2",
      status: "rolling_out",
      rolloutPercent: 5,
      title: "Rolling out 5%",
      source: "apple_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      status: "live",
      versionHint: "1.2",
      title: "Apple confirmed app is live",
      source: "resend_email",
    });
    // Live auto-approved listing push writes `status: "live"` to `apple:draft:<id>:IOS`, NOT `apple:version:ver-roll`
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      targetKey: "apple:draft:draft-promo:IOS",
      subjectType: "listing_update",
      label: "iOS App Store live listing update",
      status: "live",
      rawStoreState: "READY_FOR_DISTRIBUTION",
      title: "Applied 1 live App Store change(s).",
      source: "apple_api",
    });
    const afterAppleMail = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterAppleMail.submissions.find((s) => s.targetKey === "apple:version:ver-roll")?.state.kind,
    ).toBe("rolling_out");
    expect(
      afterAppleMail.submissions.find((s) => s.targetKey === "apple:draft:draft-promo:IOS")?.state
        .kind,
    ).toBe("live");
  });

  test("canonical track/version submission keys avoid duplicate active rows so versioned Play & Apple emails match cleanly", async () => {
    const t = createTestEnv();
    const { userId, appId } = await seedApp(t);

    // 1. Play track push + immediate sync reconcile share `play:track:production:43` (1 active row, not 2)
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:track:production:43",
      subjectType: "track_rollout",
      label: "Google Play production (1.3.0 (43))",
      status: "submitted",
      title: "Committed 1 Google Play change(s)",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "dev.disposabl.orbit",
      status: "connected",
      externalId: "dev.disposabl.orbit",
      snapshotJson: "{}",
      playStoreConn: { packageName: "dev.disposabl.orbit", emailToken: "tok_play_canon_1" },
      reconcileSubmissions: [
        {
          targetKey: "play:track:production:43",
          subjectType: "track_rollout",
          label: "Google Play production (1.3.0 (43))",
          status: "rolling_out",
          rawStoreState: "inProgress",
          rolloutPercent: 25,
        },
      ],
      expectedExternalId: null,
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "live",
      versionHint: "1.3.0",
      title: "Google Play 1.3.0 is live",
      externalEventId: "resend:play-130-live",
      source: "resend_email",
    });

    // 2. Apple version push + immediate sync reconcile share `apple:version:ver-130` (1 active row, not 2)
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      targetKey: "apple:version:ver-130",
      subjectType: "app_version",
      label: "iOS 1.3.0",
      status: "submitted",
      title: "Submitted for App Review",
      source: "apple_api",
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.orbit",
      status: "connected",
      externalId: "673999",
      snapshotJson: "{}",
      appleStoreConn: {
        bundleId: "dev.disposabl.orbit",
        externalId: "673999",
        webhookId: "wh_real_1",
        webhookToken: "whtok_real_1",
        webhookSecret: "sealed_secret_1",
        emailToken: "tok_apple_canon_1",
      },
      reconcileSubmissions: [
        {
          targetKey: "apple:version:ver-130",
          subjectType: "app_version",
          label: "iOS 1.3.0",
          status: "submitted",
          rawStoreState: "WAITING_FOR_REVIEW",
        },
      ],
      expectedExternalId: null,
      source: "apple_api",
    });
    // Delayed unlinked Apple connect with typo must NOT wipe `appleStore` webhook credentials or connected state
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.typo",
      status: "unlinked",
      appleStoreConn: {
        bundleId: "dev.disposabl.typo",
        emailToken: "tok_apple_typo_1",
      },
      expectedExternalId: null,
      source: "api",
    });
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      status: "reviewing",
      versionHint: "1.3.0",
      title: "iOS 1.3.0 is now In Review",
      externalEventId: "resend:apple-130-reviewing",
      source: "resend_email",
    });

    const overview = await t.query(internal.publish.internal.get, { userId, appId });
    const playSubs = overview.submissions.filter((s) => s.store === "play");
    expect(playSubs).toHaveLength(1);
    expect(playSubs[0]?.targetKey).toBe("play:track:production:43");
    expect(playSubs[0]?.state.kind).toBe("live");

    const appleSubs = overview.submissions.filter((s) => s.store === "apple");
    expect(appleSubs).toHaveLength(1);
    expect(appleSubs[0]?.targetKey).toBe("apple:version:ver-130");
    expect(appleSubs[0]?.state.kind).toBe("reviewing");

    // Verify Apple connected link + webhook credentials survived delayed typo connect
    expect(overview.stores.apple?.state.kind).toBe("connected");
    expect(overview.appLinks.apple?.bundleId).toBe("dev.disposabl.orbit");
    expect(overview.appLinks.apple?.externalId).toBe("673999");
    expect(overview.appLinks.apple?.webhookActive).toBe(true);
    const appleConnRow = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
    );
    expect(appleConnRow?.appleStore?.webhookToken).toBe("whtok_real_1");
    expect(appleConnRow?.appleStore?.webhookSecret).toBe("sealed_secret_1");

    // 3. Updating release notes on an ALREADY-LIVE Play track (`play:track:production:43` is now `live`)
    //    allocates a fresh draft-scoped `play:draft:<id>:production:43` submission so pending changes
    //    stay visible in `publish.get` and versioned Play emails advance the new review cycle.
    const rnDraft = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "track",
          field: "track.releaseNotes",
          locale: "en-US",
          track: "production",
          op: "set",
          after: "Updated live release notes",
        },
      ],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", rnDraft.draftId, {
        state: {
          kind: "pushing",
          revision: rnDraft.revision,
          attemptId: "att-live-rn",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: false,
        },
      });
    });
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: rnDraft.draftId,
      attemptId: "att-live-rn",
      ok: true,
      summary: "Committed 1 Google Play change(s).",
      submission: {
        targetKey: "play:track:production:43",
        subjectType: "track_rollout",
        label: "Google Play production (1.3.0 (43))",
        status: "submitted",
        rawStoreState: "COMMITTED",
      },
      source: "play_api",
    });
    const duringRnReview = await t.query(internal.publish.internal.get, { userId, appId });
    expect(duringRnReview.drafts.play?.state.kind).toBe("pushed");
    const rnSub = duringRnReview.submissions.find(
      (s) => s.targetKey === `play:draft:${rnDraft.draftId}:production:43`,
    );
    expect(rnSub?.state.kind).toBe("submitted");

    // 3b. After `rnSub` reaches Managed Publishing `approved`, a second release-notes push
    //     (e.g. de-DE locale) to the same live Play track reuses `rnSub`'s targetKey AND resets
    //     its state from `approved` back to `submitted` so later review/rejection emails are tracked.
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "approved",
      versionHint: "1.3.0",
      managedPublishingDetected: true,
      title: "Google Play 1.3.0 approved (Managed Publishing)",
      externalEventId: "resend:play-130-rn-approved",
      source: "resend_email",
    });
    const afterRnApproved = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterRnApproved.submissions.find(
        (s) => s.targetKey === `play:draft:${rnDraft.draftId}:production:43`,
      )?.state.kind,
    ).toBe("approved");

    const rnDraft2 = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "track",
          field: "track.releaseNotes",
          locale: "de-DE",
          track: "production",
          op: "set",
          after: "Aktualisierte Hinweise",
        },
      ],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", rnDraft2.draftId, {
        state: {
          kind: "pushing",
          revision: rnDraft2.revision,
          attemptId: "att-live-rn-2",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: false,
        },
      });
    });
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: rnDraft2.draftId,
      attemptId: "att-live-rn-2",
      ok: true,
      summary: "Committed 1 Google Play change(s).",
      submission: {
        targetKey: "play:track:production:43",
        subjectType: "track_rollout",
        label: "Google Play production (1.3.0 (43))",
        status: "submitted",
        rawStoreState: "COMMITTED",
      },
      source: "play_api",
    });
    const duringRnReview2 = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      duringRnReview2.submissions.filter((s) => s.store === "play" && s.state.kind !== "live"),
    ).toHaveLength(1);
    expect(
      duringRnReview2.submissions.find(
        (s) => s.targetKey === `play:draft:${rnDraft2.draftId}:production:43`,
      ),
    ).toBeUndefined();
    expect(
      duringRnReview2.submissions.find(
        (s) => s.targetKey === `play:draft:${rnDraft.draftId}:production:43`,
      )?.state.kind,
    ).toBe("submitted");

    // Verify the reset cycle now accepts `reviewing` and `rejected` updates cleanly
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "rejected",
      reason: "German release notes mention restricted promo terms.",
      versionHint: "1.3.0",
      title: "Google Play 1.3.0 update rejected",
      externalEventId: "resend:play-130-rn-rejected",
      source: "resend_email",
    });
    const afterRnRejected = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterRnRejected.submissions.find(
        (s) => s.targetKey === `play:draft:${rnDraft.draftId}:production:43`,
      )?.state.kind,
    ).toBe("rejected");

    // Resubmitting fixes moves `rejected` -> `submitted` on the same cycle
    const rnDraft3 = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "track",
          field: "track.releaseNotes",
          locale: "de-DE",
          track: "production",
          op: "set",
          after: "Fehlerbehebungen und Verbesserungen",
        },
      ],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", rnDraft3.draftId, {
        state: {
          kind: "pushing",
          revision: rnDraft3.revision,
          attemptId: "att-live-rn-3",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: false,
        },
      });
    });
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: rnDraft3.draftId,
      attemptId: "att-live-rn-3",
      ok: true,
      summary: "Committed fixed German release notes.",
      submission: {
        targetKey: "play:track:production:43",
        subjectType: "track_rollout",
        label: "Google Play production (1.3.0 (43))",
        status: "submitted",
        rawStoreState: "COMMITTED",
      },
      source: "play_api",
    });

    // 4. Pushing a separate listing-only draft while `rnSub` is still active (`submitted`) keeps
    //    the listing submission unversioned so a versioned Play email for 1.3.0 still matches `rnSub` uniquely.
    const listDraft = await t.mutation(internal.publish.internal.stage, {
      userId,
      appId,
      store: "play",
      changes: [
        {
          resource: "listing",
          field: "listing.shortDescription",
          locale: "en-US",
          op: "set",
          after: "Fresh short summary",
        },
      ],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("publishDrafts", listDraft.draftId, {
        state: {
          kind: "pushing",
          revision: listDraft.revision,
          attemptId: "att-list-while-active",
          startedAt: Date.now(),
          deadlineAt: Date.now() + 60_000,
          submitForReview: false,
        },
      });
    });
    await t.mutation(internal.publish.internal.recordPushOutcomeInternal, {
      draftId: listDraft.draftId,
      attemptId: "att-list-while-active",
      ok: true,
      summary: "Committed 1 listing change.",
      submission: {
        targetKey: `play:draft:${listDraft.draftId}`,
        subjectType: "listing_update",
        label: "Google Play listing update 1.3.0 (43)",
        status: "submitted",
        rawStoreState: "COMMITTED",
      },
      source: "play_api",
    });
    const afterListPush = await t.query(internal.publish.internal.get, { userId, appId });
    const listSub = afterListPush.submissions.find(
      (s) => s.targetKey === `play:draft:${listDraft.draftId}`,
    );
    expect(listSub?.label).toBe("Google Play listing update");

    // Versioned Play email for 1.3.0 matches `rnSub` uniquely (not dropped as ambiguous)
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      status: "live",
      versionHint: "1.3.0",
      title: "Google Play 1.3.0 release notes update is live",
      externalEventId: "resend:play-130-rn-live",
      source: "resend_email",
    });
    const afterRnLive = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterRnLive.submissions.find(
        (s) => s.targetKey === `play:draft:${rnDraft.draftId}:production:43`,
      )?.state.kind,
    ).toBe("live");
    expect(
      afterRnLive.submissions.find((s) => s.targetKey === `play:draft:${listDraft.draftId}`)?.state
        .kind,
    ).toBe("submitted");

    // 5. Unconfirmed `liveUnconfirmed: true` Play reconcile (e.g. empty/failed Reporting API)
    //    must NOT promote a known pending Play release to terminal `live`, while a confirmed
    //    reconcile (`liveUnconfirmed` omitted/false) DOES promote it to `live`.
    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "play",
      targetKey: "play:track:production:50",
      subjectType: "track_rollout",
      label: "Google Play production (2.0.0 (50))",
      status: "submitted",
      title: "Submitted 2.0.0",
      source: "play_api",
    });
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "dev.disposabl.orbit",
      status: "connected",
      externalId: "dev.disposabl.orbit",
      snapshotJson: "{}",
      reconcileSubmissions: [
        {
          targetKey: "play:track:production:50",
          subjectType: "track_rollout",
          label: "Google Play production (2.0.0 (50))",
          status: "live",
          rawStoreState: "completed",
          liveUnconfirmed: true,
        },
      ],
      expectedExternalId: "dev.disposabl.orbit",
      source: "play_api",
    });
    const afterUnconfirmedSync = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterUnconfirmedSync.submissions.find((s) => s.targetKey === "play:track:production:50")
        ?.state.kind,
    ).toBe("submitted");

    // Confirmed production serving report promotes cleanly to `live`
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "dev.disposabl.orbit",
      status: "connected",
      externalId: "dev.disposabl.orbit",
      snapshotJson: "{}",
      reconcileSubmissions: [
        {
          targetKey: "play:track:production:50",
          subjectType: "track_rollout",
          label: "Google Play production (2.0.0 (50))",
          status: "live",
          rawStoreState: "completed",
        },
      ],
      expectedExternalId: "dev.disposabl.orbit",
      source: "play_api",
    });
    const afterConfirmedSync = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterConfirmedSync.submissions.find((s) => s.targetKey === "play:track:production:50")?.state
        .kind,
    ).toBe("live");

    // 6. Apple webhook classifier routes `BUILD_UPLOAD_STATE_UPDATED` (`COMPLETE`) and beta events
    //    strictly as read-only audit events without creating phantom `apple:version:<build-upload-id>`
    //    rows, while real `APP_STORE_VERSION_APP_VERSION_STATE_UPDATED` events update `apple:version:<id>`.
    const buildUploadEvt = classifyAppleWebhookEvent({
      eventType: "buildUploadStateUpdated",
      instanceId: "bu-999",
      instanceType: "buildUploads",
      newValue: "COMPLETE",
    });
    expect(buildUploadEvt.isBuildUploadEvent).toBe(true);
    expect(buildUploadEvt.isAppVersionEvent).toBe(false);
    expect(buildUploadEvt.mappedStatus).toBeUndefined();
    expect(buildUploadEvt.targetKey).toBeUndefined();
    expect(buildUploadEvt.title).toBe("Apple build upload: COMPLETE");

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      ...(buildUploadEvt.targetKey
        ? {
            targetKey: buildUploadEvt.targetKey,
            subjectType: buildUploadEvt.subjectType,
            label: buildUploadEvt.label,
          }
        : {}),
      ...(buildUploadEvt.mappedStatus ? { status: buildUploadEvt.mappedStatus } : {}),
      rawStoreState: "COMPLETE",
      externalEventId: "apple:evt-bu-1",
      title: buildUploadEvt.title,
      source: "apple_webhook",
    });

    const versionApprovedEvt = classifyAppleWebhookEvent({
      eventType: "appStoreVersionAppVersionStateUpdated",
      instanceId: "ver-130",
      instanceType: "appStoreVersions",
      newValue: "PENDING_DEVELOPER_RELEASE",
    });
    expect(versionApprovedEvt.isAppVersionEvent).toBe(true);
    expect(versionApprovedEvt.targetKey).toBe("apple:version:ver-130");
    expect(versionApprovedEvt.mappedStatus).toBe("approved");

    await t.mutation(internal.publish.internal.recordSubmissionUpdateInternal, {
      appId,
      store: "apple",
      targetKey: versionApprovedEvt.targetKey,
      subjectType: versionApprovedEvt.subjectType,
      label: versionApprovedEvt.label,
      status: versionApprovedEvt.mappedStatus,
      rawStoreState: "PENDING_DEVELOPER_RELEASE",
      externalEventId: "apple:evt-ver-1",
      title: versionApprovedEvt.title,
      source: "apple_webhook",
    });

    const afterAppleWebhooks = await t.query(internal.publish.internal.get, { userId, appId });
    expect(
      afterAppleWebhooks.submissions.find((s) => s.targetKey === "apple:version:bu-999"),
    ).toBeUndefined();
    expect(afterAppleWebhooks.submissions.filter((s) => s.store === "apple")).toHaveLength(1);
    expect(
      afterAppleWebhooks.submissions.find((s) => s.targetKey === "apple:version:ver-130")?.state
        .kind,
    ).toBe("approved");
    expect(
      afterAppleWebhooks.events.some(
        (e) => e.store === "apple" && e.title === "Apple build upload: COMPLETE",
      ),
    ).toBe(true);

    // 7. Play per-track serving confirmation confirms testing tracks (`internal`/`beta`/`alpha`/custom)
    //    on their own track without letting internal serving falsely mark `production` live.
    const servingSnap = {
      tracks: [
        { track: "internal", releases: [{ status: "completed", versionCodes: ["43"], releaseNotes: [] }] },
        { track: "production", releases: [{ status: "completed", versionCodes: ["43"], releaseNotes: [] }] },
        { track: "beta", releases: [{ status: "completed", versionCodes: ["44"], releaseNotes: [] }] },
        { track: "alpha", releases: [{ status: "completed", versionCodes: ["45"], releaseNotes: [] }] },
        { track: "qa-team", releases: [{ status: "completed", versionCodes: ["46"], releaseNotes: [] }] },
      ],
      servingReleases: [
        { track: "Internal testing", versionCodes: ["43"] },
        { track: "Open testing", versionCodes: ["44"] },
        { track: "Closed testing - Alpha", versionCodes: ["45"] },
        { track: "Closed testing - qa-team", versionCodes: ["46"] },
      ],
    };
    expect(isPlayTrackConfirmedServing(servingSnap, "internal", ["43"])).toBe(true);
    expect(isPlayTrackConfirmedServing(servingSnap, "production", ["43"])).toBe(false);
    expect(isPlayTrackConfirmedServing(servingSnap, "beta", ["44"])).toBe(true);
    expect(isPlayTrackConfirmedServing(servingSnap, "alpha", ["45"])).toBe(true);
    expect(isPlayTrackConfirmedServing(servingSnap, "qa-team", ["46"])).toBe(true);
    // Unnamed serving release matching a code shared across internal + production does NOT confirm production
    expect(
      isPlayTrackConfirmedServing(
        { tracks: servingSnap.tracks, servingReleases: [{ versionCodes: ["43"] }] },
        "production",
        ["43"],
      ),
    ).toBe(false);
    // Unnamed serving release unique to beta confirms beta
    expect(
      isPlayTrackConfirmedServing(
        { tracks: servingSnap.tracks, servingReleases: [{ versionCodes: ["44"] }] },
        "beta",
        ["44"],
      ),
    ).toBe(true);
  });
});

export type _UnusedId = Id<"apps">;
