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

export const oauthProvider = v.union(v.literal("github"), v.literal("convex"));
export const provider = v.union(v.literal("github"), v.literal("convex"), v.literal("apple"), v.literal("play"));
export const deploymentType = v.union(v.literal("ota"), v.literal("native"));

export const deploymentArtifact = v.object({
  fileId: v.string(),
  name: v.string(),
  url: v.string(),
});

export const proofStage = v.union(v.literal("before"), v.literal("after"));
export const proofItem = v.object({
  storageId: v.id("_storage"),
  contentType: v.optional(v.string()),
  label: v.optional(v.string()),
  device: v.optional(v.string()),
  stage: v.optional(proofStage),
});

export const proofProducer = v.union(
  v.literal("agent-peach"),
  v.literal("agent-web"),
  v.literal("dev-local"),
  v.literal("ci-smoke"),
);
export const proofMergeTier = v.union(
  v.literal("auto_merge"),
  v.literal("auto_fix"),
  v.literal("human_review"),
);
export const proofVerdict = v.union(
  v.literal("held"),
  v.literal("broken"),
  v.literal("needs_human"),
  v.literal("unverified"),
);

export const verificationChecks = v.object({
  checkErrors: v.optional(v.number()),
  verifyPassed: v.optional(v.number()),
  verifyFailed: v.optional(v.number()),
  overflows: v.optional(v.number()),
  slowFramePct: v.optional(v.number()),
  consoleErrors: v.optional(v.number()),
  propertyTestsPassed: v.optional(v.number()),
  propertyTestsFailed: v.optional(v.number()),
  designScore: v.optional(v.number()),
  p0Count: v.optional(v.number()),
  p1Count: v.optional(v.number()),
  assertionsPassed: v.optional(v.number()),
  assertionsFailed: v.optional(v.number()),
});

export const previewVerification = v.object({
  summary: v.optional(v.string()),
  baseRef: v.optional(v.string()),
  baseSha: v.optional(v.string()),
  commitSha: v.optional(v.string()),
  producer: v.optional(proofProducer),
  confidenceScore: v.optional(v.number()),
  mergeTier: v.optional(proofMergeTier),
  verdict: v.optional(proofVerdict),
  checks: v.optional(verificationChecks),
  updatedAt: v.number(),
});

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

export const agentThreadState = v.union(
  v.object({
    kind: v.literal("idle"),
    stoppedThroughOrder: v.number(),
  }),
  v.object({
    kind: v.literal("running"),
    workflowId: v.string(),
    activeOrder: v.number(),
    stoppedThroughOrder: v.number(),
  }),
  v.object({
    kind: v.literal("stopping"),
    workflowId: v.string(),
    activeOrder: v.number(),
    stoppedThroughOrder: v.number(),
  }),
);

export const previewState = v.union(
  v.object({ kind: v.literal("pending") }),
  v.object({ kind: v.literal("published"), publishedAt: v.number() }),
  v.object({ kind: v.literal("archived"), archivedAt: v.number() }),
);

const runMeta = {
  runId: v.number(),
  runCreatedAt: v.number(),
  updatedAt: v.number(),
};

export const deploymentState = v.union(
  v.object({
    kind: v.literal("pending"),
    ...runMeta,
    staleAt: v.number(),
  }),
  v.object({
    kind: v.literal("building"),
    ...runMeta,
    artifacts: v.array(deploymentArtifact),
    staleAt: v.number(),
  }),
  v.object({
    kind: v.literal("success"),
    ...runMeta,
    artifacts: v.array(deploymentArtifact),
    url: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal("error"),
    ...runMeta,
    errorMessage: v.string(),
  }),
  v.object({
    kind: v.literal("failed"),
    ...runMeta,
    errorMessage: v.string(),
  }),
  v.object({
    kind: v.literal("skipped"),
    ...runMeta,
  }),
);

export const presentedDeployment = v.object({
  _id: v.id("deployments"),
  _creationTime: v.number(),
  appId: v.id("apps"),
  previewId: v.optional(v.id("previews")),
  environment: v.union(v.literal("preview"), v.literal("production")),
  platform,
  commitSha: v.string(),
  runCreatedAt: v.optional(v.number()),
  runId: v.optional(v.number()),
  status: v.union(
    v.literal("pending"),
    v.literal("building"),
    v.literal("success"),
    v.literal("error"),
    v.literal("skipped"),
    v.literal("failed"),
  ),
  type: deploymentType,
  artifacts: v.optional(
    v.array(v.object({ fileId: v.string(), name: v.string(), url: v.optional(v.string()) })),
  ),
  errorMessage: v.optional(v.string()),
  url: v.optional(v.string()),
  updatedAt: v.number(),
});

export const presentedPreview = v.object({
  _id: v.id("previews"),
  _creationTime: v.number(),
  appId: v.id("apps"),
  branchId: v.optional(v.string()),
  previewSlug: v.string(),
  hostname: v.optional(v.string()),
  status: v.union(v.literal("pending"), v.literal("published"), v.literal("archived")),
  proofs: v.optional(v.array(proofItem)),
  verification: v.optional(previewVerification),
});

export const domainRoutingMode = v.union(v.literal("convex"), v.literal("gateway"));
export const domainSource = v.union(v.literal("purchased"), v.literal("external"));
export const domainDnsRecordType = v.union(
  v.literal("CNAME"),
  v.literal("A"),
  v.literal("ALIAS"),
  v.literal("TXT"),
);
export const domainDnsRecordPurpose = v.union(
  v.literal("routing"),
  v.literal("verification"),
  v.literal("ssl"),
);

export const domainDnsRecord = v.object({
  type: domainDnsRecordType,
  host: v.string(),
  name: v.string(),
  value: v.string(),
  purpose: domainDnsRecordPurpose,
  verified: v.boolean(),
  observed: v.optional(v.string()),
});

export const convexDomainSyncStatus = v.union(
  v.literal("synced"),
  v.literal("pending_verification"),
  v.literal("pro_plan_required"),
  v.literal("not_connected"),
  v.literal("error"),
);

export const appDomainState = v.union(
  v.object({
    kind: v.literal("pending_dns"),
    dnsRecords: v.array(domainDnsRecord),
    convexSyncStatus: convexDomainSyncStatus,
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- Convex Pro plan guidance is optional across every domain state
    convexPlanNote: v.optional(v.string()),
    statusSummary: v.string(),
    lastCheckedAt: v.number(),
    nextCheckAt: v.number(),
    checkoutUrl: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal("active"),
    dnsRecords: v.array(domainDnsRecord),
    convexSyncStatus: convexDomainSyncStatus,
    convexPlanNote: v.optional(v.string()),
    statusSummary: v.string(),
    verifiedAt: v.number(),
    lastCheckedAt: v.number(),
    convexVerifiedAt: v.optional(v.number()),
  }),
  v.object({
    kind: v.literal("error"),
    errorMessage: v.string(),
    dnsRecords: v.array(domainDnsRecord),
    convexSyncStatus: convexDomainSyncStatus,
    convexPlanNote: v.optional(v.string()),
    failedAt: v.number(),
    lastCheckedAt: v.number(),
    checkoutUrl: v.optional(v.string()),
  }),
);

export const presentedAppDomain = v.object({
  _id: v.id("appDomains"),
  appId: v.id("apps"),
  hostname: v.string(),
  apexDomain: v.string(),
  isApex: v.boolean(),
  url: v.string(),
  routingMode: domainRoutingMode,
  source: domainSource,
  isPrimary: v.boolean(),
  status: v.union(
    v.literal("pending_dns"),
    v.literal("active"),
    v.literal("error"),
  ),
  statusSummary: v.string(),
  convexSyncStatus: convexDomainSyncStatus,
  convexPlanNote: v.optional(v.string()),
  dnsRecords: v.array(domainDnsRecord),
  errorMessage: v.optional(v.string()),
  checkoutUrl: v.optional(v.string()),
  verifiedAt: v.optional(v.number()),
  convexVerifiedAt: v.optional(v.number()),
  lastCheckedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
});
