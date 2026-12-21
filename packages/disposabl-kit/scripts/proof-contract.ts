import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ChangeClass =
  | "docs_only"
  | "backend_api"
  | "web_ui"
  | "native_ui"
  | "state_machine"
  | "db_schema"
  | "bug_or_crash_fix"
  | "auth_or_secrets"
  | "billing_or_payments"
  | "ci_or_verifier"
  | "large_blast_radius";

export type ClaimVerdict = "held" | "broken" | "needs_human" | "unverified";
export type MergeTier = "auto_merge" | "auto_fix" | "human_review";
export type ProofProducer = "agent-peach" | "agent-web" | "dev-local" | "ci-smoke";
export type ProofPlatform = "web" | "ios" | "android" | "macos";

export type EvidenceRequirement =
  | "checks"
  | "tests"
  | "red_on_base"
  | "video"
  | "peach"
  | "assertions"
  | "network"
  | "human_review";

export interface ProofClaim {
  id: string;
  kind: ChangeClass;
  statement: string;
  sourceHash: string;
  requiredEvidence: EvidenceRequirement[];
}

export interface TamperingFinding {
  kind: "skipped_test" | "deleted_test" | "weakened_lint" | "silent_catch" | "gate_file_edit";
  file: string;
  detail: string;
  severity: "veto" | "warn";
}

export interface ProofContract {
  schemaVersion: "disposabl.contract.v2";
  classes: ChangeClass[];
  changedFiles: string[];
  needsVisualProof: boolean;
  requiredPlatforms: ProofPlatform[];
  requiredRoutes: string[];
  protectedPaths: string[];
  redOnBaseRequired: boolean;
  riskLevel: "LOW" | "HIGH";
  hardVetoes: string[];
  claims: ProofClaim[];
}

export interface ProofArtifactV2 {
  kind: "video" | "poster" | "video-sheet" | "screenshot" | "sheet";
  path: string;
  sha256: string;
  bytes: number;
  device?: string;
  stage?: "before" | "after";
  viewport?: { width: number; height: number; dpr: number };
  url?: string;
  storageId?: string;
}

export interface StepTraceV2 {
  index: number;
  action: string;
  target?: string;
  ok: boolean;
  detail?: string;
  effectDetected?: boolean;
  tsOffsetMs: number;
}

export interface NetworkErrorV2 {
  url: string;
  status: number;
  method: string;
  tsOffsetMs: number;
}

export interface RedOnBaseResult {
  checked: boolean;
  passed: boolean;
  testedFiles: string[];
  detail: string;
}

export interface ConfidenceResult {
  score: number;
  tier: MergeTier;
  verdict: ClaimVerdict;
  vetoes: string[];
  breakdown: {
    deterministic: number;
    proofIntegrity: number;
    critic: number;
    blastRadius: number;
  };
  reasons: string[];
}

export interface ProofManifestV2 {
  schemaVersion: "disposabl.proof.v2";
  generatedAt: string;
  headSha: string;
  baseSha: string;
  baseRef: string;
  policyRef: string;
  producer: ProofProducer;
  summary?: string;
  previewUrl?: string;
  contract: ProofContract;
  checks: {
    checkErrors: number;
    verifyPassed: number;
    verifyFailed: number;
    overflows: number;
    slowFramePct: number | null;
    consoleErrors: number | null;
    propertyTestsPassed: number | null;
    propertyTestsFailed: number | null;
    designScore: number | null;
    p0Count: number | null;
    p1Count: number | null;
    assertionsPassed: number;
    assertionsFailed: number;
  };
  claimVerdicts: Array<{ id: string; verdict: ClaimVerdict; evidence: string }>;
  stepTrace: StepTraceV2[];
  networkErrors: NetworkErrorV2[];
  serverErrors: string[];
  tamperingFindings: TamperingFinding[];
  redOnBase?: RedOnBaseResult;
  artifacts: ProofArtifactV2[];
  confidence: ConfidenceResult;
}

export const PROOF_MANIFEST_PREFIX = "<!-- disposabl-proof-manifest:";
export const PROOF_MANIFEST_SUFFIX = "-->";

const GATE_FILES = new Set([
  ".github/workflows/pipeline.yml",
  "scripts/verify-proof.ts",
  "packages/disposabl-kit/scripts/proof-contract.ts",
  "packages/disposabl-kit/scripts/plan-release.ts",
]);

function sha256Hex(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function inferRouteFromPath(file: string): string | null {
  const m = /^apps\/app\/routes\/(.+)\.[cm]?[jt]sx?$/i.exec(file);
  if (!m) return null;
  const raw = m[1];
  const segments = raw.split("/").filter((s) => s && !s.startsWith("(") && !s.startsWith("_"));
  if (raw.split("/").some((s) => s.startsWith("_") || s.includes("["))) return null;
  if (segments.length === 0) return "/";
  if (segments[segments.length - 1] === "index") segments.pop();
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function isProtectedPath(file: string): { protected: boolean; reason?: string; cls?: ChangeClass } {
  if (GATE_FILES.has(file) || file.startsWith(".github/workflows/")) {
    return { protected: true, reason: `Modifies CI / verification gate (${file})`, cls: "ci_or_verifier" };
  }
  if (
    /(?:^|\/)(?:auth|oauth|platformKeys|appSecrets|secrets|signing)[^/]*\.(?:[cm]?[jt]sx?)$/i.test(file) ||
    file.startsWith("packages/disposabl-kit/server/auth/") ||
    file.startsWith("packages/backend/convex/connections/")
  ) {
    return { protected: true, reason: `Touches authentication / secrets (${file})`, cls: "auth_or_secrets" };
  }
  if (
    /(?:^|\/)(?:payments?|billing|stores?|PlayBilling)[^/]*\.(?:[cm]?[jt]sx?|kt|swift)$/i.test(file) ||
    file.startsWith("packages/disposabl-kit/server/payments/")
  ) {
    return { protected: true, reason: `Touches billing / payments (${file})`, cls: "billing_or_payments" };
  }
  if (file === "packages/backend/convex/schema.ts") {
    return { protected: true, reason: `Touches database schema (${file})`, cls: "db_schema" };
  }
  if (file === "packages/backend/convex/machines.ts" || file === "packages/backend/convex/states.ts") {
    return { protected: true, reason: `Touches state-machine contract (${file})`, cls: "state_machine" };
  }
  if (file === "disposabl.json" || file === "apps/app/one.config.ts" || file.startsWith("apps/app/native/")) {
    return { protected: true, reason: `Touches native release/runtime configuration (${file})`, cls: "native_ui" };
  }
  return { protected: false };
}

export function compileProofContract(options: {
  changedFiles: string[];
  prTitle?: string;
  prBody?: string;
  labels?: string[];
  linesChanged?: number;
}): ProofContract {
  const changedFiles = [...new Set(options.changedFiles.map((f) => f.trim()).filter(Boolean))].sort();
  const classes = new Set<ChangeClass>();
  const requiredPlatforms = new Set<ProofPlatform>();
  const requiredRoutes = new Set<string>();
  const protectedPaths: string[] = [];
  const hardVetoes: string[] = [];

  const addVeto = (msg: string) => {
    if (!hardVetoes.includes(msg)) hardVetoes.push(msg);
  };

  let hasNonDocs = false;
  let hasWebUi = false;
  let hasNativeUi = false;

  for (const file of changedFiles) {
    const prot = isProtectedPath(file);
    if (prot.protected) {
      protectedPaths.push(file);
      if (prot.reason) addVeto(prot.reason);
      if (prot.cls) classes.add(prot.cls);
    }

    const isDoc =
      file.startsWith("docs/") ||
      file.startsWith("blog/") ||
      file.startsWith(".agents/") ||
      /\.md$/i.test(file) ||
      file === "LICENSE";
    if (!isDoc) hasNonDocs = true;

    if (file.startsWith("packages/backend/") || file.startsWith("packages/disposabl-kit/server/")) {
      classes.add("backend_api");
    }

    const isTest = file.startsWith("apps/app/tests/") || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file);
    if (!isTest) {
      if (file.startsWith("apps/app/native/") || file.startsWith("packages/disposabl-kit/macos/")) {
        hasNativeUi = true;
        classes.add("native_ui");
        if (file.includes("/ios/")) requiredPlatforms.add("ios");
        else if (file.includes("/android/") || /\.kt$|\.d\.kt\.ts$/i.test(file)) requiredPlatforms.add("android");
        else if (file.includes("/macos/") || file.startsWith("packages/disposabl-kit/macos/")) requiredPlatforms.add("macos");
        else {
          requiredPlatforms.add("ios");
          requiredPlatforms.add("android");
        }
      } else if (file.startsWith("apps/app/") || file.startsWith("packages/disposabl-kit/client/")) {
        const route = inferRouteFromPath(file);
        if (route) requiredRoutes.add(route);
        if (/\.web\.[cm]?[jt]sx?$|\.web\.css$/i.test(file)) {
          hasWebUi = true;
          requiredPlatforms.add("web");
          classes.add("web_ui");
        } else if (/\.ios\.[cm]?[jt]sx?$/i.test(file)) {
          hasNativeUi = true;
          requiredPlatforms.add("ios");
          classes.add("native_ui");
        } else if (/\.android\.[cm]?[jt]sx?$/i.test(file)) {
          hasNativeUi = true;
          requiredPlatforms.add("android");
          classes.add("native_ui");
        } else if (/\.macos\.[cm]?[jt]sx?$/i.test(file) || file === "apps/app/routes/_desktop.ts" || file === "apps/app/routes/_commands.ts") {
          hasNativeUi = true;
          requiredPlatforms.add("macos");
          classes.add("native_ui");
        } else {
          hasWebUi = true;
          hasNativeUi = true;
          requiredPlatforms.add("web");
          requiredPlatforms.add("ios");
          requiredPlatforms.add("android");
          classes.add("web_ui");
          classes.add("native_ui");
        }
      }
    }
  }

  if (!hasNonDocs && changedFiles.length > 0) classes.add("docs_only");

  const titleAndBody = `${options.prTitle ?? ""}\n${options.prBody ?? ""}`;
  const lowerLabels = (options.labels ?? []).map((l) => l.toLowerCase());
  const isBugFix =
    /^fix(?:\([^)]*\))?:/i.test((options.prTitle ?? "").trim()) ||
    /\b(?:fixes|closes|resolves)\s+#\d+/i.test(titleAndBody) ||
    lowerLabels.includes("bug") ||
    lowerLabels.includes("crash");
  if (isBugFix) classes.add("bug_or_crash_fix");

  if (changedFiles.length > 25 || (options.linesChanged ?? 0) > 1000) {
    classes.add("large_blast_radius");
    addVeto(`Large blast radius (${changedFiles.length} files${options.linesChanged ? `, ${options.linesChanged} LOC` : ""})`);
  }

  const needsVisualProof = hasWebUi || hasNativeUi;
  if (needsVisualProof && requiredRoutes.size === 0) requiredRoutes.add("/");

  const hasNewOrChangedTests = changedFiles.some((f) => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(f));
  const redOnBaseRequired = isBugFix && hasNewOrChangedTests;

  const claims: ProofClaim[] = [];
  const addClaim = (id: string, kind: ChangeClass, statement: string, requiredEvidence: EvidenceRequirement[]) => {
    claims.push({
      id,
      kind,
      statement,
      sourceHash: sha256Hex(`${id}:${kind}:${statement}`).slice(0, 16),
      requiredEvidence,
    });
  };

  addClaim(
    "deterministic-checks",
    classes.has("docs_only") ? "docs_only" : "backend_api",
    "Typecheck, lint, formatting, and existing unit test suite pass with zero errors",
    ["checks", "tests"],
  );

  if (hasWebUi) {
    addClaim(
      "web-visual-proof",
      "web_ui",
      `Web UI renders cleanly across routes (${[...requiredRoutes].join(", ")}) with zero P0 overflow, broken images, console errors, or HTTP 5xx`,
      ["video", "assertions", "network"],
    );
  }
  if (hasNativeUi) {
    const nativePlats = [...requiredPlatforms].filter((p) => p !== "web");
    addClaim(
      "native-platform-proof",
      "native_ui",
      `Platform-native UI (${nativePlats.join(", ") || "ios, android"}) compiles cleanly and has verified native/Peach captures`,
      ["checks", "peach"],
    );
  }
  if (redOnBaseRequired) {
    addClaim(
      "bugfix-red-on-base",
      "bug_or_crash_fix",
      "New or updated regression test fails on base commit and passes on head commit",
      ["red_on_base"],
    );
  }
  if (protectedPaths.length > 0) {
    addClaim(
      "protected-surface-signoff",
      classes.has("ci_or_verifier")
        ? "ci_or_verifier"
        : classes.has("auth_or_secrets")
          ? "auth_or_secrets"
          : classes.has("billing_or_payments")
            ? "billing_or_payments"
            : "db_schema",
      `Protected surfaces (${protectedPaths.slice(0, 4).join(", ")}) require explicit human review`,
      ["human_review"],
    );
  }

  return {
    schemaVersion: "disposabl.contract.v2",
    classes: [...classes],
    changedFiles,
    needsVisualProof,
    requiredPlatforms: [...requiredPlatforms],
    requiredRoutes: [...requiredRoutes],
    protectedPaths,
    redOnBaseRequired,
    riskLevel: hardVetoes.length > 0 ? "HIGH" : "LOW",
    hardVetoes,
    claims,
  };
}

/**
 * Scan unified git diff for test-skipping, test deletion, lint suppression, silent error swallowing,
 * or self-modification of verification gate files.
 */
export function scanDiffForTampering(diffText: string, changedFiles: string[]): TamperingFinding[] {
  const findings: TamperingFinding[] = [];
  const addedTestFiles = new Set<string>();
  const deletedTestFiles = new Set<string>();

  for (const file of changedFiles) {
    if (GATE_FILES.has(file)) {
      findings.push({
        kind: "gate_file_edit",
        file,
        detail: `Modifies verification/CI gate file ${file}; must execute under base-branch policy and require human review.`,
        severity: "veto",
      });
    }
  }

  let currentFile = "";
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("--- a/") && line.endsWith("/dev/null")) continue;
    if (line.startsWith("deleted file mode") && /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(currentFile)) {
      deletedTestFiles.add(currentFile);
      continue;
    }
    if (line.startsWith("new file mode") && /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(currentFile)) {
      addedTestFiles.add(currentFile);
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const content = line.slice(1);
    if (!currentFile) continue;

    // Skip scanning self-referential pattern definitions inside proof-contract or its test.
    if (
      currentFile === "packages/disposabl-kit/scripts/proof-contract.ts" ||
      currentFile === "packages/disposabl-kit/tests/proof-contract.test.ts"
    ) {
      continue;
    }

    if (
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(currentFile) &&
      /\b(?:test|it|describe)\.skip\s*\(|\b(?:xit|xdescribe|test\.todo)\s*\(/.test(content)
    ) {
      findings.push({
        kind: "skipped_test",
        file: currentFile,
        detail: `Added skipped test directive: ${content.trim().slice(0, 100)}`,
        severity: "veto",
      });
    }

    if (/eslint-disable|@ts-ignore|@ts-nocheck/.test(content)) {
      findings.push({
        kind: "weakened_lint",
        file: currentFile,
        detail: `Added static-analysis suppression: ${content.trim().slice(0, 100)}`,
        severity: "warn",
      });
    }

    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(content)) {
      findings.push({
        kind: "silent_catch",
        file: currentFile,
        detail: `Added empty catch block: ${content.trim().slice(0, 100)}`,
        severity: "warn",
      });
    }
  }

  for (const deleted of deletedTestFiles) {
    if (addedTestFiles.size === 0) {
      findings.push({
        kind: "deleted_test",
        file: deleted,
        detail: `Deleted test file ${deleted} without adding a replacement test.`,
        severity: "veto",
      });
    }
  }

  return findings;
}

export function evaluateProofConfidence(input: {
  contract: ProofContract;
  producer: ProofProducer;
  checks: ProofManifestV2["checks"];
  claimVerdicts: ProofManifestV2["claimVerdicts"];
  tamperingFindings: TamperingFinding[];
  stepTrace: StepTraceV2[];
  networkErrors: NetworkErrorV2[];
  serverErrors: string[];
  redOnBase?: RedOnBaseResult;
  criticScore?: number | null;
  criticVerdict?: "PASS" | "FAIL" | "ABSTAIN" | null;
  headShaMatches?: boolean;
}): ConfidenceResult {
  const {
    contract,
    checks,
    claimVerdicts,
    tamperingFindings,
    stepTrace,
    networkErrors,
    serverErrors,
    redOnBase,
    criticScore = null,
    criticVerdict = null,
    headShaMatches = true,
  } = input;

  const vetoes: string[] = [...contract.hardVetoes];
  const reasons: string[] = [];

  if (!headShaMatches) vetoes.push("Proof headSha does not match PR head commit (stale proof)");
  for (const t of tamperingFindings) {
    if (t.severity !== "veto") continue;
    // Avoid duplicating protected-path gate vetoes already reported by compileProofContract.
    if (t.kind === "gate_file_edit" && contract.protectedPaths.includes(t.file)) continue;
    if (!vetoes.includes(t.detail)) vetoes.push(t.detail);
  }
  if (criticVerdict === "ABSTAIN") vetoes.push("Independent critic abstained");

  const hasBrokenClaim = claimVerdicts.some((c) => c.verdict === "broken");
  const hasUnverifiedClaim = claimVerdicts.some((c) => c.verdict === "unverified");
  const hasNeedsHumanClaim = claimVerdicts.some((c) => c.verdict === "needs_human");

  // 1. Deterministic checks (0..40)
  let deterministic = 40;
  if (checks.checkErrors > 0) {
    deterministic -= 25;
    reasons.push(`one check failed (${checks.checkErrors} errors)`);
  }
  if (checks.verifyFailed > 0) {
    deterministic -= 15;
    reasons.push(`one verify failed (${checks.verifyFailed})`);
  }
  if ((checks.propertyTestsFailed ?? 0) > 0) {
    deterministic -= 20;
    reasons.push(`unit tests failed (${checks.propertyTestsFailed})`);
  }
  if (redOnBase?.checked && !redOnBase.passed) {
    deterministic -= 15;
    reasons.push(`Red-on-base regression gate failed: ${redOnBase.detail}`);
  }
  deterministic = Math.max(0, deterministic);

  // 2. Proof & side-effect integrity (0..25)
  let proofIntegrity = 25;
  if ((checks.p0Count ?? 0) > 0 || checks.overflows > 0) {
    proofIntegrity -= 18;
    reasons.push(`P0 layout/design failures (${checks.p0Count ?? checks.overflows})`);
  }
  if (checks.assertionsFailed > 0) {
    proofIntegrity -= 15;
    reasons.push(`Proof step assertions failed (${checks.assertionsFailed})`);
  }
  if ((checks.consoleErrors ?? 0) > 0) {
    proofIntegrity -= 12;
    reasons.push(`Browser console errors (${checks.consoleErrors})`);
  }
  if (networkErrors.length > 0) {
    proofIntegrity -= 10;
    reasons.push(`HTTP error responses (${networkErrors.length})`);
  }
  if (serverErrors.length > 0) {
    proofIntegrity -= 10;
    reasons.push(`Dev-server errors (${serverErrors.length})`);
  }
  const missedSteps = stepTrace.filter((s) => !s.ok).length;
  if (missedSteps > 0) {
    proofIntegrity -= 10;
    reasons.push(`Failed/missed proof steps (${missedSteps})`);
  }
  if (hasUnverifiedClaim) {
    proofIntegrity -= 10;
    reasons.push("One or more required proof claims remain unverified");
  }
  proofIntegrity = Math.max(0, proofIntegrity);

  // 3. Critic score (0..20)
  const critic =
    typeof criticScore === "number"
      ? Math.round((Math.max(0, Math.min(100, criticScore)) / 100) * 20)
      : Math.round(((deterministic + proofIntegrity) / 65) * 20);

  // 4. Inverse blast radius (0..15)
  const fileCount = contract.changedFiles.length;
  const blastRadius = fileCount <= 3 ? 15 : fileCount <= 8 ? 13 : fileCount <= 15 ? 10 : fileCount <= 25 ? 7 : 3;

  const warnTampering = tamperingFindings.filter((t) => t.severity === "warn").length;
  const score = Math.max(0, Math.min(100, deterministic + proofIntegrity + critic + blastRadius - warnTampering * 3));

  const machineFixableFailure =
    checks.checkErrors > 0 ||
    checks.verifyFailed > 0 ||
    (checks.propertyTestsFailed ?? 0) > 0 ||
    (checks.p0Count ?? 0) > 0 ||
    checks.overflows > 0 ||
    checks.assertionsFailed > 0 ||
    missedSteps > 0 ||
    (checks.consoleErrors ?? 0) > 0 ||
    networkErrors.length > 0 ||
    hasBrokenClaim ||
    criticVerdict === "FAIL" ||
    Boolean(redOnBase?.checked && !redOnBase.passed);

  let tier: MergeTier;
  let verdict: ClaimVerdict;

  if (vetoes.length > 0 || hasNeedsHumanClaim) {
    tier = "human_review";
    verdict = machineFixableFailure ? "broken" : "needs_human";
  } else if (machineFixableFailure) {
    tier = "auto_fix";
    verdict = "broken";
  } else if (hasUnverifiedClaim || score < 90) {
    tier = "human_review";
    verdict = hasUnverifiedClaim ? "unverified" : "needs_human";
  } else {
    tier = "auto_merge";
    verdict = "held";
  }

  return {
    score,
    tier,
    verdict,
    vetoes,
    breakdown: { deterministic, proofIntegrity, critic, blastRadius },
    reasons,
  };
}

export function extractEmbeddedProofManifest(commentBody: string): ProofManifestV2 | null {
  const start = commentBody.indexOf(PROOF_MANIFEST_PREFIX);
  if (start < 0) return null;
  const end = commentBody.indexOf(PROOF_MANIFEST_SUFFIX, start + PROOF_MANIFEST_PREFIX.length);
  if (end < 0) return null;
  const raw = commentBody.slice(start + PROOF_MANIFEST_PREFIX.length, end).trim();
  try {
    const parsed = JSON.parse(raw) as ProofManifestV2;
    return parsed?.schemaVersion === "disposabl.proof.v2" ? parsed : null;
  } catch {
    return null;
  }
}

export function serializeEmbeddedProofManifest(manifest: ProofManifestV2): string {
  // Keep comment payload compact while preserving full attestation, contract, checks, and digests.
  const compact: ProofManifestV2 = {
    ...manifest,
    stepTrace: manifest.stepTrace.slice(0, 40),
    networkErrors: manifest.networkErrors.slice(0, 20),
    serverErrors: manifest.serverErrors.slice(0, 20),
    tamperingFindings: manifest.tamperingFindings.slice(0, 20),
  };
  return `${PROOF_MANIFEST_PREFIX}${JSON.stringify(compact)}${PROOF_MANIFEST_SUFFIX}`;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  const baseRef = flag("--base") ?? "origin/main";
  const headRef = flag("--head") ?? "HEAD";
  const cwd = process.cwd();
  const diffFiles = Bun.spawnSync(["git", "diff", "--name-only", "--no-renames", baseRef, headRef], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const changedFiles = diffFiles.exitCode === 0 ? diffFiles.stdout.toString().split("\n").map((s) => s.trim()).filter(Boolean) : [];
  const diffStat = Bun.spawnSync(["git", "diff", "--shortstat", baseRef, headRef], { cwd, stdout: "pipe", stderr: "pipe" });
  const statText = diffStat.stdout.toString();
  const ins = Number(/(\d+)\s+insertion/.exec(statText)?.[1] ?? 0);
  const del = Number(/(\d+)\s+deletion/.exec(statText)?.[1] ?? 0);
  const labelsRaw = flag("--labels") ?? process.env.PR_LABELS ?? "[]";
  let labels: string[] = [];
  try {
    const parsed = JSON.parse(labelsRaw);
    if (Array.isArray(parsed)) labels = parsed.map(String);
  } catch {
    labels = labelsRaw.split(",").map((s) => s.trim()).filter(Boolean);
  }

  const contract = compileProofContract({
    changedFiles,
    prTitle: flag("--title") ?? process.env.PR_TITLE,
    prBody: flag("--body") ?? process.env.PR_BODY,
    labels,
    linesChanged: ins + del,
  });

  if (argv.includes("--github-output") && process.env.GITHUB_OUTPUT) {
    const out = [
      `needs_visual_proof=${contract.needsVisualProof}`,
      `risk_level=${contract.riskLevel}`,
      `red_on_base_required=${contract.redOnBaseRequired}`,
      `required_routes=${contract.requiredRoutes.join(",")}`,
      `changed_count=${contract.changedFiles.length}`,
    ].join("\n") + "\n";
    const existing = existsSync(process.env.GITHUB_OUTPUT) ? readFileSync(process.env.GITHUB_OUTPUT, "utf8") : "";
    await Bun.write(process.env.GITHUB_OUTPUT, existing + out);
  }
  console.log(JSON.stringify(contract, null, 2));
}
