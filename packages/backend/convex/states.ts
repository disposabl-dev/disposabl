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
);
export const deploymentType = v.union(v.literal("ota"), v.literal("native"));

export const connectionFlowState = v.union(
  v.object({
    kind: v.literal("pending"),
    stateHash: v.string(),
    expiresAt: v.number(),
  }),
  v.object({
    kind: v.literal("claimed"),
    claimedAt: v.number(),
    expiresAt: v.number(),
  }),
  v.object({
    kind: v.literal("completed"),
    completedAt: v.number(),
  }),
  v.object({ kind: v.literal("superseded") }),
  v.object({ kind: v.literal("expired") }),
);

// === Domains ===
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
  v.object({
    kind: v.literal("verified"),
    verifiedAt: v.number(),
    lastCheckedAt: v.number(),
  }),
);

// === Apps ===
export const appFeature = v.union(
  v.literal("authentication"),
  v.literal("payments"),
  v.literal("notifications"),
);
export const appVisibility = v.union(v.literal("private"), v.literal("unlisted"), v.literal("public"));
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

const appRetryWaitState = v.object({
  kind: v.literal("retry_wait"),
  ...appTargetMeta,
  resumeStage: appStage,
  github: v.optional(appGithubInfo),
  convex: v.optional(appConvexInfo),
  convexAttemptedAt: v.optional(v.number()),
  convexPendingProjectId: v.optional(v.number()),
  retryCount: v.number(),
  opSeq: v.number(),
  errorCode: appErrorCode,
  errorMessage: v.string(),
  nextRetryAt: v.number(),
});

const appNeedsAttentionState = v.object({
  kind: v.literal("needs_attention"),
  ...appTargetMeta,
  resumeStage: appStage,
  github: v.optional(appGithubInfo),
  convex: v.optional(appConvexInfo),
  convexAttemptedAt: v.optional(v.number()),
  convexPendingProjectId: v.optional(v.number()),
  opSeq: v.number(),
  errorCode: appErrorCode,
  errorMessage: v.string(),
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

export const appState = v.union(
  v.object({
    kind: v.literal("creating_github"),
    ...appTargetMeta,
    retryCount: v.number(),
    opSeq: v.number(),
    deadlineAt: v.number(),
  }),
  v.object({
    kind: v.literal("creating_convex"),
    slug: v.string(),
    github: appGithubInfo,
    convexTeamId: v.number(),
    convexAttemptedAt: v.optional(v.number()),
    convexPendingProjectId: v.optional(v.number()),
    retryCount: v.number(),
    opSeq: v.number(),
    deadlineAt: v.number(),
  }),
  v.object({
    kind: v.literal("syncing_secrets"),
    slug: v.string(),
    github: appGithubInfo,
    convex: appConvexInfo,
    retryCount: v.number(),
    opSeq: v.number(),
    deadlineAt: v.number(),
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

// === Previews & Deployments ===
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
  v.object({
    kind: v.literal("archived"),
    siteUrl: v.string(),
    archivedAt: v.number(),
  }),
);

export const deploymentArtifact = v.object({
  fileId: v.string(),
  name: v.string(),
});

const runMeta = {
  runId: v.number(),
  updatedAt: v.number(),
};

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
