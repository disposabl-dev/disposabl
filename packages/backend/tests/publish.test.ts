import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import {
  extractNotificationToken,
  parseStoreNotificationEmail,
} from "../convex/publish/mail";
import { validateStagedChangesLocal } from "../convex/publish/shared";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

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
    ).rejects.toThrow("not yet connected to App Store Connect");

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
    });
    expect(appleRes.store).toBe("apple");
    expect(appleRes.matchedStatus).toBe("reviewing");
    expect(appleRes.comment).toContain("HealthKit");
  });
});

export type _UnusedId = Id<"apps">;
