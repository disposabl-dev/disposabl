import { describe, expect, test } from 'bun:test'
import {
  compileProofContract,
  evaluateProofConfidence,
  extractEmbeddedProofManifest,
  scanDiffForTampering,
  serializeEmbeddedProofManifest,
  type ProofManifestV2,
} from '../scripts/proof-contract'

describe('proof-contract deterministic compiler & confidence engine', () => {
  test('skips visual proof for pure backend, docs, and script PRs', () => {
    const backend = compileProofContract({
      changedFiles: ['packages/backend/convex/tasks.ts', 'packages/backend/convex/tasks.test.ts'],
      prTitle: 'feat: add task archive mutation',
    })
    expect(backend.needsVisualProof).toBe(false)
    expect(backend.riskLevel).toBe('LOW')
    expect(backend.classes).toContain('backend_api')
    expect(backend.requiredPlatforms).toEqual([])

    const docs = compileProofContract({
      changedFiles: ['docs/getting-started.md', 'CHANGELOG.md'],
      prTitle: 'docs: clarify setup steps',
    })
    expect(docs.needsVisualProof).toBe(false)
    expect(docs.classes).toContain('docs_only')
    expect(docs.riskLevel).toBe('LOW')
  })

  test('infers routes and required platforms for UI changes and marks protected paths HIGH RISK', () => {
    const ui = compileProofContract({
      changedFiles: ['apps/app/routes/settings/index.tsx', 'apps/app/components/ProfileCard.ios.tsx'],
      prTitle: 'feat: polish settings profile card',
    })
    expect(ui.needsVisualProof).toBe(true)
    expect(ui.requiredRoutes).toContain('/settings')
    expect(ui.requiredPlatforms).toContain('ios')
    expect(ui.requiredPlatforms).toContain('web')
    expect(ui.riskLevel).toBe('LOW')

    const authPr = compileProofContract({
      changedFiles: ['packages/disposabl-kit/server/auth/providers.ts'],
      prTitle: 'fix: oauth state validation',
    })
    expect(authPr.riskLevel).toBe('HIGH')
    expect(authPr.hardVetoes.length).toBeGreaterThan(0)
    expect(authPr.classes).toContain('auth_or_secrets')
  })

  test('enables red-on-base requirement for bug fix PRs with test changes', () => {
    const bugfix = compileProofContract({
      changedFiles: ['packages/disposabl-kit/server/feedback.ts', 'packages/disposabl-kit/tests/feedback.test.ts'],
      prTitle: 'fix: deduplicate crash reports (Fixes #42)',
    })
    expect(bugfix.classes).toContain('bug_or_crash_fix')
    expect(bugfix.redOnBaseRequired).toBe(true)
    expect(bugfix.claims.some((c) => c.id === 'bugfix-red-on-base')).toBe(true)
  })

  test('detects test skipping, gate-file edits, lint suppression, and empty catches', () => {
    const diff = [
      'diff --git a/packages/disposabl-kit/tests/foo.test.ts b/packages/disposabl-kit/tests/foo.test.ts',
      '+++ b/packages/disposabl-kit/tests/foo.test.ts',
      '+test.skip("broken case", () => {})',
      'diff --git a/apps/app/components/Card.tsx b/apps/app/components/Card.tsx',
      '+++ b/apps/app/components/Card.tsx',
      '+// eslint-disable-next-line',
      '+try { work() } catch {}',
    ].join('\n')

    const findings = scanDiffForTampering(diff, [
      'packages/disposabl-kit/tests/foo.test.ts',
      'apps/app/components/Card.tsx',
      '.github/workflows/pipeline.yml',
    ])
    expect(findings.some((f) => f.kind === 'gate_file_edit' && f.severity === 'veto')).toBe(true)
    expect(findings.some((f) => f.kind === 'skipped_test' && f.severity === 'veto')).toBe(true)
    expect(findings.some((f) => f.kind === 'weakened_lint' && f.severity === 'warn')).toBe(true)
    expect(findings.some((f) => f.kind === 'silent_catch' && f.severity === 'warn')).toBe(true)
  })

  test('routes low-risk proven PRs to auto_merge, fixable failures to auto_fix, and protected/stale PRs to human_review', () => {
    const lowContract = compileProofContract({
      changedFiles: ['apps/app/components/Banner.web.tsx'],
      prTitle: 'feat: refine web banner spacing',
    })
    const cleanChecks = {
      checkErrors: 0,
      verifyPassed: 4,
      verifyFailed: 0,
      overflows: 0,
      slowFramePct: 0,
      consoleErrors: 0,
      propertyTestsPassed: 12,
      propertyTestsFailed: 0,
      designScore: 100,
      p0Count: 0,
      p1Count: 0,
      assertionsPassed: 3,
      assertionsFailed: 0,
    }
    const autoMerge = evaluateProofConfidence({
      contract: lowContract,
      producer: 'agent-web',
      checks: cleanChecks,
      claimVerdicts: lowContract.claims.map((c) => ({ id: c.id, verdict: 'held', evidence: 'ok' })),
      tamperingFindings: [],
      stepTrace: [{ index: 0, action: 'click', ok: true, effectDetected: true, tsOffsetMs: 120 }],
      networkErrors: [],
      serverErrors: [],
      headShaMatches: true,
    })
    expect(autoMerge.tier).toBe('auto_merge')
    expect(autoMerge.verdict).toBe('held')
    expect(autoMerge.score).toBeGreaterThanOrEqual(90)

    const autoFix = evaluateProofConfidence({
      contract: lowContract,
      producer: 'agent-web',
      checks: { ...cleanChecks, assertionsFailed: 1 },
      claimVerdicts: [{ id: 'web-visual-proof', verdict: 'broken', evidence: 'assertion failed' }],
      tamperingFindings: [],
      stepTrace: [],
      networkErrors: [],
      serverErrors: [],
      headShaMatches: true,
    })
    expect(autoFix.tier).toBe('auto_fix')
    expect(autoFix.verdict).toBe('broken')

    const staleHuman = evaluateProofConfidence({
      contract: lowContract,
      producer: 'agent-web',
      checks: cleanChecks,
      claimVerdicts: lowContract.claims.map((c) => ({ id: c.id, verdict: 'held', evidence: 'ok' })),
      tamperingFindings: [],
      stepTrace: [],
      networkErrors: [],
      serverErrors: [],
      headShaMatches: false,
    })
    expect(staleHuman.tier).toBe('human_review')
    expect(staleHuman.vetoes.some((v) => v.includes('stale'))).toBe(true)
  })

  test('round-trips embedded ProofManifestV2 inside PR comment markdown', () => {
    const contract = compileProofContract({ changedFiles: ['README.md'] })
    const manifest: ProofManifestV2 = {
      schemaVersion: 'disposabl.proof.v2',
      generatedAt: '2026-12-21T00:00:00.000Z',
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      baseRef: 'origin/main',
      policyRef: 'b'.repeat(40),
      producer: 'agent-web',
      contract,
      checks: {
        checkErrors: 0,
        verifyPassed: 0,
        verifyFailed: 0,
        overflows: 0,
        slowFramePct: null,
        consoleErrors: 0,
        propertyTestsPassed: 5,
        propertyTestsFailed: 0,
        designScore: null,
        p0Count: 0,
        p1Count: 0,
        assertionsPassed: 0,
        assertionsFailed: 0,
      },
      claimVerdicts: [{ id: 'deterministic-checks', verdict: 'held', evidence: 'ok' }],
      stepTrace: [],
      networkErrors: [],
      serverErrors: [],
      tamperingFindings: [],
      artifacts: [],
      confidence: {
        score: 98,
        tier: 'auto_merge',
        verdict: 'held',
        vetoes: [],
        breakdown: { deterministic: 40, proofIntegrity: 25, critic: 18, blastRadius: 15 },
        reasons: [],
      },
    }
    const comment = `### Proof\n\n${serializeEmbeddedProofManifest(manifest)}\n`
    const parsed = extractEmbeddedProofManifest(comment)
    expect(parsed?.headSha).toBe('a'.repeat(40))
    expect(parsed?.confidence.tier).toBe('auto_merge')
  })
})
