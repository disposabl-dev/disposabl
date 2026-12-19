/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    lib: {
      addComment: FunctionReference<
        "mutation",
        "internal",
        {
          appId: string;
          comment: string;
          markStatus?: "rejected" | "additional_review";
          releaseId: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      cancelRelease: FunctionReference<
        "action",
        "internal",
        {
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          releaseId: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      configureStore: FunctionReference<
        "action",
        "internal",
        {
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          autoPublish: boolean;
          identifier: string;
          playServiceAccountJson?: string;
          playTrackSource?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          siteOrigin: string;
          store: "apple" | "play";
          userId: string;
        },
        {
          autoPublish: boolean;
          consoleUrl: string;
          externalAppId?: string;
          identifier: string;
          lastEmailReceivedAt?: number;
          lastLiveBuildNumber?: string;
          lastLiveVersionName?: string;
          lastSyncedAt?: number;
          notificationEmail?: string;
          playManagedPublishingDetected?: boolean;
          playReportingAvailable?: boolean;
          playTrackSource?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          store: "apple" | "play";
          storeAppName?: string;
          updatedAt: number;
          webhookActive: boolean;
          webhookWarning?: string;
        },
        Name
      >;
      getAppDetails: FunctionReference<
        "query",
        "internal",
        { appId: string },
        {
          configs: {
            apple: {
              autoPublish: boolean;
              consoleUrl: string;
              externalAppId?: string;
              identifier: string;
              lastEmailReceivedAt?: number;
              lastLiveBuildNumber?: string;
              lastLiveVersionName?: string;
              lastSyncedAt?: number;
              notificationEmail?: string;
              playManagedPublishingDetected?: boolean;
              playReportingAvailable?: boolean;
              playTrackSource?: string;
              rolloutMode: "full" | "phased" | "staged_10";
              store: "apple" | "play";
              storeAppName?: string;
              updatedAt: number;
              webhookActive: boolean;
              webhookWarning?: string;
            } | null;
            play: {
              autoPublish: boolean;
              consoleUrl: string;
              externalAppId?: string;
              identifier: string;
              lastEmailReceivedAt?: number;
              lastLiveBuildNumber?: string;
              lastLiveVersionName?: string;
              lastSyncedAt?: number;
              notificationEmail?: string;
              playManagedPublishingDetected?: boolean;
              playReportingAvailable?: boolean;
              playTrackSource?: string;
              rolloutMode: "full" | "phased" | "staged_10";
              store: "apple" | "play";
              storeAppName?: string;
              updatedAt: number;
              webhookActive: boolean;
              webhookWarning?: string;
            } | null;
          };
          events: Array<{
            comment?: string;
            fromStatus?:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            id: string;
            rawStoreStatus?: string;
            releaseId: string;
            source:
              | "apple_webhook"
              | "apple_api"
              | "play_api"
              | "play_reporting"
              | "resend_email"
              | "user_action";
            store: "apple" | "play";
            title: string;
            toStatus:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            ts: number;
          }>;
          inboundDomain?: string;
          inboundReady: boolean;
          inboxEmails: Array<{
            from: string;
            id: string;
            matchedStatus?:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            receivedAt: number;
            snippet: string;
            store?: "apple" | "play";
            subject: string;
          }>;
          releases: Array<{
            appId: string;
            approvedAt?: number;
            autoPublish: boolean;
            buildNumber: string;
            consoleUrl?: string;
            errorMessage?: string;
            id: string;
            identifier: string;
            lastComment?: string;
            lastCommentSource?:
              | "apple_webhook"
              | "apple_api"
              | "play_api"
              | "play_reporting"
              | "resend_email"
              | "user_action";
            liveAt?: number;
            phasedReleaseId?: string;
            rawStoreStatus?: string;
            reviewNotes?: string;
            reviewStartedAt?: number;
            reviewSubmissionId?: string;
            rolloutMode: "full" | "phased" | "staged_10";
            rolloutPaused?: boolean;
            rolloutPercent?: number;
            status:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            store: "apple" | "play";
            storeVersionId?: string;
            submittedAt?: number;
            updatedAt: number;
            versionName: string;
            whatsNew?: string;
          }>;
        },
        Name
      >;
      getAppSummary: FunctionReference<
        "query",
        "internal",
        { appId: string },
        {
          apple: {
            buildNumber?: string;
            configured: boolean;
            identifier?: string;
            lastComment?: string;
            liveBuildNumber?: string;
            liveVersionName?: string;
            rolloutPercent?: number;
            status?:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            updatedAt?: number;
            versionName?: string;
          };
          hasActionNeeded: boolean;
          hasReviewInProgress: boolean;
          inboundDomain?: string;
          play: {
            buildNumber?: string;
            configured: boolean;
            identifier?: string;
            lastComment?: string;
            liveBuildNumber?: string;
            liveVersionName?: string;
            rolloutPercent?: number;
            status?:
              | "preparing"
              | "submitted"
              | "reviewing"
              | "additional_review"
              | "approved"
              | "rolling_out"
              | "live"
              | "rejected"
              | "canceled"
              | "failed";
            updatedAt?: number;
            versionName?: string;
          };
        },
        Name
      >;
      goLive: FunctionReference<
        "action",
        "internal",
        {
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          playServiceAccountJson?: string;
          releaseId: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      listBuilds: FunctionReference<
        "action",
        "internal",
        {
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          playServiceAccountJson?: string;
          store: "apple" | "play";
        },
        {
          builds: Array<{
            buildNumber: string;
            id: string;
            ready: boolean;
            state: string;
            track: string;
            uploadedDate?: string;
            versionName: string;
          }>;
          liveBuildNumber?: string;
          liveVersionName?: string;
          reportingAvailable?: boolean;
        },
        Name
      >;
      listDueReconciliations: FunctionReference<
        "query",
        "internal",
        { limit?: number; now: number },
        Array<{
          appId: string;
          releaseId: string;
          store: "apple" | "play";
          userId: string;
        }>,
        Name
      >;
      purgeApp: FunctionReference<
        "mutation",
        "internal",
        { appId: string },
        {
          deletedConfigs: number;
          deletedEvents: number;
          deletedReleases: number;
        },
        Name
      >;
      reconcileRelease: FunctionReference<
        "action",
        "internal",
        {
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          playServiceAccountJson?: string;
          releaseId: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      submitRelease: FunctionReference<
        "action",
        "internal",
        {
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          autoPublish?: boolean;
          buildId?: string;
          buildNumber: string;
          playServiceAccountJson?: string;
          replaceInReview?: boolean;
          reviewNotes?: string;
          rolloutMode?: "full" | "phased" | "staged_10";
          store: "apple" | "play";
          userId: string;
          versionName: string;
          whatsNew?: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      updateRollout: FunctionReference<
        "action",
        "internal",
        {
          action: "expand" | "complete" | "pause" | "resume";
          appId: string;
          appleCreds?: { issuerId: string; keyId: string; privateKey: string };
          percent?: number;
          playServiceAccountJson?: string;
          releaseId: string;
        },
        {
          appId: string;
          approvedAt?: number;
          autoPublish: boolean;
          buildNumber: string;
          consoleUrl?: string;
          errorMessage?: string;
          id: string;
          identifier: string;
          lastComment?: string;
          lastCommentSource?:
            | "apple_webhook"
            | "apple_api"
            | "play_api"
            | "play_reporting"
            | "resend_email"
            | "user_action";
          liveAt?: number;
          phasedReleaseId?: string;
          rawStoreStatus?: string;
          reviewNotes?: string;
          reviewStartedAt?: number;
          reviewSubmissionId?: string;
          rolloutMode: "full" | "phased" | "staged_10";
          rolloutPaused?: boolean;
          rolloutPercent?: number;
          status:
            | "preparing"
            | "submitted"
            | "reviewing"
            | "additional_review"
            | "approved"
            | "rolling_out"
            | "live"
            | "rejected"
            | "canceled"
            | "failed";
          store: "apple" | "play";
          storeVersionId?: string;
          submittedAt?: number;
          updatedAt: number;
          versionName: string;
          whatsNew?: string;
        },
        Name
      >;
      verifyAppleKey: FunctionReference<
        "action",
        "internal",
        { creds: { issuerId: string; keyId: string; privateKey: string } },
        {
          apps: Array<{ bundleId: string; id: string; name: string }>;
          ok: boolean;
        },
        Name
      >;
      verifyPlayKey: FunctionReference<
        "action",
        "internal",
        { packageName: string; serviceAccountJson: string },
        {
          ok: boolean;
          productionCount: number;
          reportingAvailable: boolean;
          testingCount: number;
        },
        Name
      >;
    };
  };
