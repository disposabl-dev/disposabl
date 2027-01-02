import { v } from "convex/values";

export const platform = v.union(
  v.literal("web"),
  v.literal("android"),
  v.literal("ios"),
  v.literal("macos"),
  v.literal("api"),
  v.literal("mcp"),
  v.literal("cli"),
  v.literal("sdk"),
  v.literal("claude-plugin"),
  v.literal("codex-plugin"),
);
export const oauthProvider = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("cloudflare"),
  v.literal("googleCloud"),
  v.literal("posthog"),
);
export const posthogRegion = v.union(v.literal("us"), v.literal("eu"));
export const posthogIntegrationsStatus = v.union(
  v.literal("active"),
  v.literal("pro_plan_required"),
  v.literal("skipped"),
  v.literal("failed"),
);
export const posthogProjectChoice = v.object({
  id: v.number(),
  name: v.string(),
});
export const analyticsErrorCode = v.union(
  v.literal("posthog_not_connected"),
  v.literal("posthog_project_limit"),
  v.literal("posthog_auth_revoked"),
  v.literal("posthog_permission_denied"),
  v.literal("posthog_error"),
  v.literal("cleanup_failed"),
  v.literal("app_not_ready"),
);
export const analyticsErrorView = v.object({
  code: analyticsErrorCode,
  title: v.string(),
  message: v.string(),
  action: v.union(
    v.literal("connect_posthog"),
    v.literal("upgrade_or_link_project"),
    v.literal("retry"),
    v.literal("retry_cleanup"),
  ),
  connectUrl: v.optional(v.string()),
  connectUrlError: v.optional(v.string()),
  billingUrl: v.optional(v.string()),
  limitTier: v.optional(v.union(v.literal("free"), v.literal("pay_as_you_go"), v.literal("other"))),
  projectLimit: v.optional(v.number()),
  existingProjects: v.optional(v.array(posthogProjectChoice)),
  cliCommand: v.optional(v.string()),
});
export const deploymentType = v.union(v.literal("ota"), v.literal("native"));

export const connectionFlowState = v.union(
  v.object({
    kind: v.literal("pending"),
    stateHash: v.string(),
    codeVerifier: v.optional(v.string()),
    expiresAt: v.number(),
  }),
  v.object({
    kind: v.literal("claimed"),
    codeVerifier: v.optional(v.string()),
    claimedAt: v.number(),
    expiresAt: v.number(),
  }),
  v.object({ kind: v.literal("completed"), completedAt: v.number() }),
  v.object({ kind: v.literal("superseded") }),
  v.object({ kind: v.literal("expired") }),
);

export const domainDnsRecordType = v.union(v.literal("CNAME"), v.literal("TXT"));
export const domainDnsRecord = v.object({
  type: domainDnsRecordType,
  name: v.string(),
  host: v.string(),
  value: v.string(),
  verified: v.boolean(),
});
export const domainState = v.union(
  v.object({
    kind: v.literal("unverified"),
    lastCheckedAt: v.number(),
    nextCheckAt: v.number(),
    checkCount: v.number(),
  }),
  v.object({ kind: v.literal("verified"), verifiedAt: v.number(), lastCheckedAt: v.number() }),
);

export const appFeature = v.union(
  v.literal("authentication"),
  v.literal("payments"),
  v.literal("notifications"),
  v.literal("analytics"),
);
export const appVisibility = v.union(
  v.literal("private"),
  v.literal("unlisted"),
  v.literal("public"),
);
export const appMemberRole = v.union(v.literal("read"), v.literal("write"));
export const appAccessLevel = v.union(v.literal("owner"), v.literal("write"), v.literal("read"));
export const appGithubInfo = v.object({
  owner: v.string(),
  installationId: v.string(),
  repoName: v.string(),
  repositoryId: v.number(),
});
export const appConvexInfo = v.object({
  teamId: v.number(),
  projectId: v.number(),
  deploymentName: v.string(),
  siteUrl: v.string(),
});
export const appStage = v.union(
  v.literal("creating_github"),
  v.literal("creating_convex"),
  v.literal("syncing_secrets"),
);
export const appErrorCode = v.union(
  v.literal("github_auth_revoked"),
  v.literal("github_permission_denied"),
  v.literal("github_rate_limited"),
  v.literal("github_error"),
  v.literal("slug_exhausted"),
  v.literal("convex_auth_revoked"),
  v.literal("convex_project_limit"),
  v.literal("convex_permission_denied"),
  v.literal("convex_error"),
  v.literal("secrets_sync_error"),
  v.literal("timeout"),
);

const appTargetMeta = {
  slug: v.string(),
  slugAttempt: v.number(),
  githubOwner: v.string(),
  githubInstallationId: v.string(),
  convexTeamId: v.number(),
};
const appCheckpointBase = {
  ...appTargetMeta,
  resumeStage: appStage,
  github: v.optional(appGithubInfo),
  convex: v.optional(appConvexInfo),
  convexAttemptedAt: v.optional(v.number()),
  convexPendingProjectId: v.optional(v.number()),
};
const appErrorMeta = { opSeq: v.number(), errorCode: appErrorCode, errorMessage: v.string() };
const appRetryWaitState = v.object({
  kind: v.literal("retry_wait"),
  ...appCheckpointBase,
  retryCount: v.number(),
  ...appErrorMeta,
  nextRetryAt: v.number(),
});
const appNeedsAttentionState = v.object({
  kind: v.literal("needs_attention"),
  ...appCheckpointBase,
  ...appErrorMeta,
  pausedAt: v.number(),
});
const appReadyState = v.object({
  kind: v.literal("ready"),
  slug: v.string(),
  github: appGithubInfo,
  convex: appConvexInfo,
  readyAt: v.number(),
});
const appDeleteRestore = v.union(appReadyState, appRetryWaitState, appNeedsAttentionState);
const appStepMeta = { retryCount: v.number(), opSeq: v.number(), deadlineAt: v.number() };

export const appState = v.union(
  v.object({ kind: v.literal("creating_github"), ...appTargetMeta, ...appStepMeta }),
  v.object({
    kind: v.literal("creating_convex"),
    slug: v.string(),
    github: appGithubInfo,
    convexTeamId: v.number(),
    convexAttemptedAt: v.optional(v.number()),
    convexPendingProjectId: v.optional(v.number()),
    ...appStepMeta,
  }),
  v.object({
    kind: v.literal("syncing_secrets"),
    slug: v.string(),
    github: appGithubInfo,
    convex: appConvexInfo,
    ...appStepMeta,
  }),
  appRetryWaitState,
  appNeedsAttentionState,
  appReadyState,
  v.object({
    kind: v.literal("deleting"),
    slug: v.string(),
    githubOwner: v.string(),
    githubDeleted: v.boolean(),
    github: v.optional(appGithubInfo),
    convexProjectId: v.optional(v.number()),
    convexTeamId: v.optional(v.number()),
    deleteSeq: v.number(),
    restore: v.optional(appDeleteRestore),
    deletingAt: v.number(),
  }),
);

export const previewState = v.union(
  v.object({ kind: v.literal("pending") }),
  v.object({
    kind: v.literal("published"),
    siteUrl: v.string(),
    publishedAt: v.number(),
    archiveAt: v.number(),
  }),
  v.object({
    kind: v.literal("archiving"),
    siteUrl: v.string(),
    archivedAt: v.number(),
    pauseAttempts: v.number(),
    pauseRetryAt: v.number(),
  }),
  v.object({ kind: v.literal("archived"), siteUrl: v.string(), archivedAt: v.number() }),
);

export const deploymentArtifact = v.object({ fileId: v.string(), name: v.string() });
const runMeta = { runId: v.number(), updatedAt: v.number() };
export const deploymentState = v.union(
  v.object({ kind: v.literal("pending"), ...runMeta, staleAt: v.number() }),
  v.object({
    kind: v.literal("building"),
    ...runMeta,
    artifacts: v.optional(v.array(deploymentArtifact)),
    staleAt: v.number(),
  }),
  v.object({
    kind: v.literal("success"),
    ...runMeta,
    url: v.optional(v.string()),
    artifacts: v.optional(v.array(deploymentArtifact)),
  }),
  v.object({ kind: v.literal("error"), ...runMeta, errorMessage: v.string() }),
  v.object({ kind: v.literal("skipped"), ...runMeta }),
);

export const pushProvider = v.union(
  v.literal("web"),
  v.literal("androidPush"),
  v.literal("applePush"),
);
export const pushErrorCode = v.union(
  v.literal("google_cloud_not_connected"),
  v.literal("apns_not_connected"),
  v.literal("apple_push_asc_required"),
  v.literal("invalid_identifier"),
  v.literal("android_push_auth_revoked"),
  v.literal("android_push_permission_denied"),
  v.literal("android_push_quota_exceeded"),
  v.literal("android_push_firebase_terms_required"),
  v.literal("android_push_error"),
  v.literal("android_push_transient"),
  v.literal("apple_push_auth_revoked"),
  v.literal("apple_push_permission_denied"),
  v.literal("apple_push_bundle_id_taken"),
  v.literal("apple_push_error"),
  v.literal("apple_push_transient"),
  v.literal("timeout"),
);
export const pushCheckpoint = v.object({
  accountKey: v.optional(v.string()),
  projectId: v.optional(v.string()),
  projectNumber: v.optional(v.string()),
  androidAppId: v.optional(v.string()),
  bundleResourceId: v.optional(v.string()),
});
const pushOpMeta = {
  targetId: v.string(),
  opSeq: v.number(),
  checkpoint: v.optional(pushCheckpoint),
};
const pushErrMeta = { errorCode: pushErrorCode, errorMessage: v.string() };

export const notificationProviderState = v.union(
  v.object({
    kind: v.literal("disabled"),
    opSeq: v.number(),
    targetId: v.optional(v.string()),
    checkpoint: v.optional(pushCheckpoint),
  }),
  v.object({
    kind: v.literal("awaiting_connection"),
    opSeq: v.number(),
    targetId: v.optional(v.string()),
    checkpoint: v.optional(pushCheckpoint),
    ...pushErrMeta,
    updatedAt: v.number(),
  }),
  v.object({
    kind: v.literal("provisioning"),
    ...pushOpMeta,
    retryCount: v.number(),
    staleWrite: v.optional(v.boolean()),
    deadlineAt: v.number(),
  }),
  v.object({
    kind: v.literal("retry_wait"),
    ...pushOpMeta,
    retryCount: v.number(),
    ...pushErrMeta,
    nextRetryAt: v.number(),
  }),
  v.object({
    kind: v.literal("needs_attention"),
    ...pushOpMeta,
    ...pushErrMeta,
    pausedAt: v.number(),
  }),
  v.object({
    kind: v.literal("ready"),
    opSeq: v.number(),
    targetId: v.string(),
    verifiedAt: v.number(),
  }),
);

export const publishStoreKind = v.union(v.literal("apple"), v.literal("play"));

export const publishSubjectType = v.union(
  v.literal("app_version"),
  v.literal("listing_update"),
  v.literal("in_app_event"),
  v.literal("custom_product_page"),
  v.literal("experiment"),
  v.literal("iap"),
  v.literal("subscription"),
  v.literal("beta_build"),
  v.literal("background_asset"),
  v.literal("track_rollout"),
);

export const publishChangeOpKind = v.union(
  v.literal("set"),
  v.literal("upload"),
  v.literal("replace"),
  v.literal("delete"),
  v.literal("reorder"),
);

export const publishChangeOp = v.object({
  resource: v.string(),
  field: v.string(),
  locale: v.optional(v.string()),
  platform: v.optional(v.string()),
  track: v.optional(v.string()),
  targetId: v.optional(v.string()),
  op: publishChangeOpKind,
  before: v.optional(v.string()),
  after: v.optional(v.string()),
  slotType: v.optional(v.string()),
  mediaStorageId: v.optional(v.id("_storage")),
  mediaFileName: v.optional(v.string()),
  mediaMimeType: v.optional(v.string()),
  externalMediaId: v.optional(v.string()),
});

export const publishDryRunIssue = v.object({
  severity: v.union(v.literal("error"), v.literal("warning")),
  fieldKey: v.string(),
  locale: v.optional(v.string()),
  message: v.string(),
});

export const publishDryRunSummary = v.object({
  revision: v.number(),
  ok: v.boolean(),
  checkedAt: v.number(),
  remoteValidated: v.boolean(),
  rateLimitOk: v.boolean(),
  cooldownRemainingMs: v.number(),
  targetExternalId: v.optional(v.string()),
  issues: v.array(publishDryRunIssue),
});

export const publishStoreState = v.union(
  v.object({
    kind: v.literal("unlinked"),
    identifier: v.string(),
  }),
  v.object({
    kind: v.literal("connected"),
    identifier: v.string(),
    externalId: v.string(),
    snapshotJson: v.string(),
    syncedAt: v.number(),
  }),
  v.object({
    kind: v.literal("error"),
    identifier: v.string(),
    externalId: v.optional(v.string()),
    snapshotJson: v.optional(v.string()),
    syncedAt: v.optional(v.number()),
    errorMessage: v.string(),
    failedAt: v.number(),
  }),
);

export const publishDraftState = v.union(
  v.object({
    kind: v.literal("draft"),
    revision: v.number(),
    dryRun: v.optional(publishDryRunSummary),
  }),
  v.object({
    kind: v.literal("pushing"),
    revision: v.number(),
    attemptId: v.string(),
    targetExternalId: v.optional(v.string()),
    startedAt: v.number(),
    deadlineAt: v.number(),
    submitForReview: v.boolean(),
    createNewVersionString: v.optional(v.string()),
    attachBuildId: v.optional(v.string()),
    changesNotSentForReview: v.optional(v.boolean()),
  }),
  v.object({
    kind: v.literal("pushed"),
    revision: v.number(),
    pushedAt: v.number(),
    submissionId: v.optional(v.id("publishSubmissions")),
    summary: v.string(),
  }),
  v.object({
    kind: v.literal("failed"),
    revision: v.number(),
    targetExternalId: v.optional(v.string()),
    failedAt: v.number(),
    error: v.string(),
  }),
);

export const publishSubmissionState = v.union(
  v.object({
    kind: v.literal("submitted"),
    submittedAt: v.number(),
    pollAt: v.number(),
    pollCount: v.number(),
    rawStoreState: v.string(),
  }),
  v.object({
    kind: v.literal("reviewing"),
    startedAt: v.number(),
    pollAt: v.number(),
    pollCount: v.number(),
    rawStoreState: v.string(),
  }),
  v.object({
    kind: v.literal("approved"),
    approvedAt: v.number(),
    pollAt: v.number(),
    pollCount: v.number(),
    rawStoreState: v.string(),
  }),
  v.object({
    kind: v.literal("rolling_out"),
    startedAt: v.number(),
    pollAt: v.number(),
    pollCount: v.number(),
    rolloutPercent: v.optional(v.number()),
    rawStoreState: v.string(),
  }),
  v.object({
    kind: v.literal("live"),
    liveAt: v.number(),
    rawStoreState: v.string(),
  }),
  v.object({
    kind: v.literal("rejected"),
    rejectedAt: v.number(),
    reason: v.string(),
    rawStoreState: v.string(),
  }),
);

export const publishEventKind = v.union(
  v.literal("edit"),
  v.literal("dry_run"),
  v.literal("status"),
  v.literal("comment"),
  v.literal("email"),
  v.literal("error"),
);

export const publishEventSource = v.union(
  v.literal("web"),
  v.literal("cli"),
  v.literal("mcp"),
  v.literal("api"),
  v.literal("apple_webhook"),
  v.literal("apple_api"),
  v.literal("play_api"),
  v.literal("resend_email"),
);
