#!/usr/bin/env bun
/**
 * Generate a Before / After Verification Proof for any Disposabl app or PR.
 *
 * Usage:
 *   bun scripts/verify-proof.ts [options]
 *
 * Options:
 *   --base <ref>                  Git ref for Before comparison (e.g. main, origin/main)
 *   --slots <list>                Peach Canvas slots (default: ios-17-pro,and-pixel-10,ios-duo-book)
 *   --all                         Capture all 10 Peach Canvas slots
 *   --no-peach                    Skip Peach Canvas visual capture
 *   --no-verify                   Skip `one verify --fps`
 *   --summary <text>              Short human-readable summary of the change
 *   --out <dir>                   Output directory (default: .verify)
 *   --attach-preview <appId:slug> Upload PNGs + checks to Disposabl Preview Proofs via `disposabl` CLI
 *   --post-pr                     Create or update the pinned PR comment via `gh`
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const MARKER = '<!-- disposabl-verify-proof -->'
const DEFAULT_SLOTS = 'ios-17-pro,and-pixel-10,ios-duo-book'

interface CheckMetrics {
  checkErrors: number
  verifyPassed: number
  verifyFailed: number
  overflows: number
  slowFramePct: number | null
  consoleErrors: number | null
  propertyTestsPassed: number | null
  propertyTestsFailed: number | null
}

interface ProofImage {
  file: string
  device: string
  label: string
  stage: 'before' | 'after'
  url?: string
  storageId?: string
}

interface StageResult {
  ref: string
  commitSha: string
  checks: CheckMetrics
  images: ProofImage[]
}

function getFlag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name)
}

function runCmd(cmd: string[], cwd: string, timeoutMs = 180_000): { ok: boolean; code: number; stdout: string; stderr: string } {
  const res = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs })
  return {
    ok: res.exitCode === 0,
    code: res.exitCode,
    stdout: new TextDecoder().decode(res.stdout),
    stderr: new TextDecoder().decode(res.stderr),
  }
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>
      } catch {
        return null
      }
    }
    return null
  }
}

function countDiagnostics(json: Record<string, unknown> | null, fallbackOk: boolean, output: string): number {
  if (json) {
    if (typeof json.errors === 'number') return json.errors
    if (Array.isArray(json.errors)) return json.errors.length
    if (Array.isArray(json.diagnostics)) {
      return json.diagnostics.filter((d) => !d || typeof d !== 'object' || (d as { severity?: string }).severity !== 'warning').length
    }
  }
  if (fallbackOk) return 0
  const matches = output.match(/\berror\b/gi)
  return Math.max(1, matches?.length ?? 1)
}

function parseVerifyOutput(json: Record<string, unknown> | null, fallbackOk: boolean): Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> {
  if (!json) {
    return { verifyPassed: fallbackOk ? 1 : 0, verifyFailed: fallbackOk ? 0 : 1, overflows: 0, slowFramePct: null }
  }
  const audits = Array.isArray(json.audits) ? (json.audits as Array<Record<string, unknown>>) : []
  const tests = Array.isArray(json.tests) ? (json.tests as Array<Record<string, unknown>>) : []

  let verifyPassed = 0
  let verifyFailed = 0
  let overflows = 0
  const slowPcts: number[] = []

  for (const a of audits) {
    if (a.passed === true) verifyPassed++
    else if (a.passed === false) verifyFailed++
    if (Array.isArray(a.overflow)) overflows += a.overflow.length
    if (Array.isArray(a.dynamicTypeOverflow)) overflows += a.dynamicTypeOverflow.length
    const scroll = a.scroll as { performance?: { overRefreshPct?: number } } | undefined
    if (typeof scroll?.performance?.overRefreshPct === 'number') {
      slowPcts.push(scroll.performance.overRefreshPct)
    }
  }

  for (const t of tests) {
    if (t.passed === true || t.status === 'passed') verifyPassed++
    else if (t.passed === false || t.status === 'failed') verifyFailed++
  }

  if (audits.length === 0 && tests.length === 0) {
    verifyPassed = json.passed === true || fallbackOk ? 1 : 0
    verifyFailed = json.passed === true || fallbackOk ? 0 : 1
  }

  const slowFramePct =
    slowPcts.length > 0 ? Number((slowPcts.reduce((s, n) => s + n, 0) / slowPcts.length).toFixed(1)) : null

  return { verifyPassed, verifyFailed, overflows, slowFramePct }
}

function findTestFiles(root: string): string[] {
  const glob = new Bun.Glob('**/*.test.{ts,tsx,js,mjs}')
  const found: string[] = []
  for (const p of glob.scanSync({ cwd: root })) {
    if (p.includes('node_modules/') || p.includes('/dist/') || p.includes('.one/') || p.endsWith('.one.test.ts')) continue
    found.push(p)
  }
  return found
}

async function isPeachCanvasReady(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:7670/health', { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function capturePeachCanvas(
  repoRoot: string,
  outDir: string,
  stage: 'before' | 'after',
  slots: string,
): Promise<{ consoleErrors: number | null; images: ProofImage[] }> {
  const appDir = join(repoRoot, 'apps/app')
  if (!existsSync(appDir) || !(await isPeachCanvasReady())) {
    return { consoleErrors: null, images: [] }
  }

  const peachBin = existsSync(join(repoRoot, 'scripts/peach-canvas.ts'))
    ? [process.execPath, join(repoRoot, 'scripts/peach-canvas.ts')]
    : ['peach-canvas']

  const port = 3400 + Math.floor(Math.random() * 400)
  const devProc = Bun.spawn(['bunx', 'one', 'dev', '--port', String(port)], {
    cwd: appDir,
    stdout: 'ignore',
    stderr: 'ignore',
  })

  try {
    let up = false
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) })
        if (res.ok || res.status < 500) {
          up = true
          break
        }
      } catch {
        // wait
      }
      await Bun.sleep(500)
    }
    if (!up) return { consoleErrors: null, images: [] }

    runCmd([...peachBin, 'load', String(port), '--slots', slots], repoRoot, 60_000)
    await Bun.sleep(2500)

    const errRes = runCmd([...peachBin, 'errors', '--slots', slots], repoRoot, 20_000)
    const errLines = errRes.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/0 errors|no errors|clean/i.test(l) && /error|exception|uncaught|failed/i.test(l))
    const consoleErrors = errRes.ok ? errLines.length : null

    const shotDir = join(outDir, stage)
    mkdirSync(shotDir, { recursive: true })
    runCmd([...peachBin, 'capture', '--dir', shotDir, '--slots', slots], repoRoot, 60_000)

    const images: ProofImage[] = existsSync(shotDir)
      ? readdirSync(shotDir)
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .sort()
          .map((f) => {
            const device = f.replace(/\.(png|jpe?g|webp)$/i, '')
            return { file: join(shotDir, f), device, label: `${stage.toUpperCase()} · ${device}`, stage }
          })
      : []

    return { consoleErrors, images }
  } finally {
    devProc.kill()
  }
}

async function runStage(opts: {
  repoRoot: string
  outDir: string
  stage: 'before' | 'after'
  ref: string
  slots: string
  skipVerify: boolean
  skipPeach: boolean
}): Promise<StageResult> {
  const { repoRoot, outDir, stage, ref, slots, skipVerify, skipPeach } = opts
  const appDir = join(repoRoot, 'apps/app')
  const shaRes = runCmd(['git', 'rev-parse', '--short', 'HEAD'], repoRoot, 10_000)
  const commitSha = shaRes.ok ? shaRes.stdout.trim() : ref

  const checkRes = runCmd(['bunx', 'one', 'check', '--format', 'json'], appDir, 120_000)
  const checkErrors = countDiagnostics(parseJsonSafe(checkRes.stdout), checkRes.ok, `${checkRes.stdout}\n${checkRes.stderr}`)

  let verifyMetrics: Pick<CheckMetrics, 'verifyPassed' | 'verifyFailed' | 'overflows' | 'slowFramePct'> = {
    verifyPassed: 0,
    verifyFailed: 0,
    overflows: 0,
    slowFramePct: null,
  }
  if (!skipVerify) {
    const verifyRes = runCmd(['bunx', 'one', 'verify', '--fps', '--json'], appDir, 180_000)
    verifyMetrics = parseVerifyOutput(parseJsonSafe(verifyRes.stdout), verifyRes.ok)
  }

  let propertyTestsPassed: number | null = null
  let propertyTestsFailed: number | null = null
  const unitTests = findTestFiles(repoRoot)
  if (unitTests.length > 0) {
    const tRes = runCmd(['bun', 'test', ...unitTests], repoRoot, 120_000)
    const combined = `${tRes.stdout}\n${tRes.stderr}`
    const passMatch = combined.match(/(\d+)\s+pass/i)
    const failMatch = combined.match(/(\d+)\s+fail/i)
    propertyTestsPassed = passMatch ? Number(passMatch[1]) : tRes.ok ? unitTests.length : 0
    propertyTestsFailed = failMatch ? Number(failMatch[1]) : tRes.ok ? 0 : 1
  }

  const peach = skipPeach
    ? { consoleErrors: null, images: [] }
    : await capturePeachCanvas(repoRoot, outDir, stage, slots)

  return {
    ref,
    commitSha,
    checks: {
      checkErrors,
      ...verifyMetrics,
      consoleErrors: peach.consoleErrors,
      propertyTestsPassed,
      propertyTestsFailed,
    },
    images: peach.images,
  }
}

function fmtDelta(before: number | null, after: number | null, lowerIsBetter = true, suffix = ''): string {
  if (before === null || after === null) return '—'
  const diff = Number((after - before).toFixed(1))
  if (diff === 0) return '—'
  const sign = diff > 0 ? '+' : ''
  const improved = lowerIsBetter ? diff < 0 : diff > 0
  return `${improved ? '✅' : '⚠️'} ${sign}${diff}${suffix}`
}

function buildMarkdown(after: StageResult, before: StageResult | null, summary?: string): string {
  const lines: string[] = [
    MARKER,
    before
      ? `## Verification Proof (\`${after.ref}\` \`${after.commitSha}\` vs \`${before.ref}\` \`${before.commitSha}\`)`
      : `## Verification Proof (\`${after.ref}\` \`${after.commitSha}\`)`,
    '',
  ]

  if (summary?.trim()) {
    lines.push(summary.trim(), '')
  }

  if (before) {
    lines.push('| Check | Before | After | Delta |', '| --- | --- | --- | --- |')
    lines.push(
      `| \`one check\` errors | ${before.checks.checkErrors} | ${after.checks.checkErrors} | ${fmtDelta(before.checks.checkErrors, after.checks.checkErrors, true)} |`,
    )
    lines.push(
      `| \`one verify\` tests | ${before.checks.verifyPassed} pass / ${before.checks.verifyFailed} fail | ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail | ${fmtDelta(before.checks.verifyFailed, after.checks.verifyFailed, true)} |`,
    )
    lines.push(
      `| Layout overflows | ${before.checks.overflows} | ${after.checks.overflows} | ${fmtDelta(before.checks.overflows, after.checks.overflows, true)} |`,
    )
    if (before.checks.slowFramePct !== null || after.checks.slowFramePct !== null) {
      lines.push(
        `| Slow frames (>16ms) | ${before.checks.slowFramePct ?? '—'}% | ${after.checks.slowFramePct ?? '—'}% | ${fmtDelta(before.checks.slowFramePct, after.checks.slowFramePct, true, '%')} |`,
      )
    }
    if (before.checks.consoleErrors !== null || after.checks.consoleErrors !== null) {
      lines.push(
        `| Peach console errors | ${before.checks.consoleErrors ?? '—'} | ${after.checks.consoleErrors ?? '—'} | ${fmtDelta(before.checks.consoleErrors, after.checks.consoleErrors, true)} |`,
      )
    }
    if (before.checks.propertyTestsPassed !== null || after.checks.propertyTestsPassed !== null) {
      lines.push(
        `| Unit / property tests | ${before.checks.propertyTestsPassed ?? 0} pass / ${before.checks.propertyTestsFailed ?? 0} fail | ${after.checks.propertyTestsPassed ?? 0} pass / ${after.checks.propertyTestsFailed ?? 0} fail | ${fmtDelta(before.checks.propertyTestsFailed, after.checks.propertyTestsFailed, true)} |`,
      )
    }
  } else {
    lines.push('| Check | Result |', '| --- | --- |')
    lines.push(`| \`one check\` errors | ${after.checks.checkErrors === 0 ? '✅ 0' : `❌ ${after.checks.checkErrors}`} |`)
    lines.push(`| \`one verify\` tests | ${after.checks.verifyPassed} pass / ${after.checks.verifyFailed} fail |`)
    lines.push(`| Layout overflows | ${after.checks.overflows === 0 ? '✅ 0' : `⚠️ ${after.checks.overflows}`} |`)
    if (after.checks.slowFramePct !== null) lines.push(`| Slow frames (>16ms) | ${after.checks.slowFramePct}% |`)
    if (after.checks.consoleErrors !== null) lines.push(`| Peach console errors | ${after.checks.consoleErrors} |`)
    if (after.checks.propertyTestsPassed !== null) {
      lines.push(`| Unit / property tests | ${after.checks.propertyTestsPassed} pass / ${after.checks.propertyTestsFailed ?? 0} fail |`)
    }
  }

  const devices = [...new Set([...(before?.images.map((i) => i.device) ?? []), ...after.images.map((i) => i.device)])]
  if (devices.length > 0) {
    lines.push('', '### Visual Proof', '')
    if (before && before.images.length > 0) {
      lines.push('| Device | Before | After |', '| --- | --- | --- |')
      for (const dev of devices) {
        const b = before.images.find((i) => i.device === dev)
        const a = after.images.find((i) => i.device === dev)
        const bCell = b?.url ? `![Before ${dev}](${b.url})` : b ? `\`${b.file}\`` : '—'
        const aCell = a?.url ? `![After ${dev}](${a.url})` : a ? `\`${a.file}\`` : '—'
        lines.push(`| \`${dev}\` | ${bCell} | ${aCell} |`)
      }
    } else {
      lines.push('| Device | Screenshot |', '| --- | --- |')
      for (const a of after.images) {
        lines.push(`| \`${a.device}\` | ${a.url ? `![${a.device}](${a.url})` : `\`${a.file}\``} |`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}

async function attachToPreview(
  target: string,
  after: StageResult,
  before: StageResult | null,
  summary: string | undefined,
  repoRoot: string,
): Promise<void> {
  const [appId, previewSlug] = target.split(':')
  if (!appId || !previewSlug) throw new Error('--attach-preview expects <appId>:<previewSlug>')

  const allImages = [...(before?.images ?? []), ...after.images]
  const uploaded: Array<{ storageId: string; label: string; device: string; stage: 'before' | 'after' }> = []

  for (const img of allImages) {
    const upUrlRes = runCmd(['disposabl', 'previews', 'create-proof-upload-url', '--no-update'], repoRoot, 30_000)
    const upJson = parseJsonSafe(upUrlRes.stdout)
    const uploadUrl = typeof upJson?.uploadUrl === 'string' ? upJson.uploadUrl : undefined
    if (!uploadUrl) continue

    const bytes = readFileSync(img.file)
    const put = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: bytes })
    const resJson = (await put.json().catch(() => null)) as { storageId?: string } | null
    if (resJson?.storageId) {
      img.storageId = resJson.storageId
      uploaded.push({ storageId: resJson.storageId, label: img.label, device: img.device, stage: img.stage })
    }
  }

  const payload = {
    appId,
    previewSlug,
    proofs: uploaded,
    verification: {
      ...(summary && { summary }),
      ...(before && { baseRef: before.ref }),
      commitSha: after.commitSha,
      checks: {
        checkErrors: after.checks.checkErrors,
        verifyPassed: after.checks.verifyPassed,
        verifyFailed: after.checks.verifyFailed,
        overflows: after.checks.overflows,
        ...(after.checks.slowFramePct !== null && { slowFramePct: after.checks.slowFramePct }),
        ...(after.checks.consoleErrors !== null && { consoleErrors: after.checks.consoleErrors }),
        ...(after.checks.propertyTestsPassed !== null && { propertyTestsPassed: after.checks.propertyTestsPassed }),
      },
    },
  }

  const attachRes = runCmd(['disposabl', 'previews', 'attach-proof', '--no-update', '--json', JSON.stringify(payload)], repoRoot, 30_000)
  const attachJson = parseJsonSafe(attachRes.stdout)
  const proofUrls = Array.isArray(attachJson?.proofUrls)
    ? (attachJson.proofUrls as Array<{ storageId?: string; url?: string }>)
    : []
  for (const img of allImages) {
    const match = proofUrls.find((u) => u.storageId === img.storageId)
    if (match?.url) img.url = match.url
  }
}

function postOrUpdatePrComment(repoRoot: string, markdown: string): void {
  const view = runCmd(['gh', 'pr', 'view', '--json', 'number,url'], repoRoot, 15_000)
  const pr = parseJsonSafe(view.stdout)
  const num = typeof pr?.number === 'number' ? pr.number : null
  if (!num) {
    console.warn('[verify-proof] No open PR found for current branch; skipping --post-pr.')
    return
  }

  const commentsRes = runCmd(['gh', 'api', `repos/{owner}/{repo}/issues/${num}/comments`], repoRoot, 15_000)
  let existingId: number | null = null
  try {
    const list = JSON.parse(commentsRes.stdout) as Array<{ id?: number; body?: string }>
    existingId = list.find((c) => typeof c.body === 'string' && c.body.includes(MARKER))?.id ?? null
  } catch {
    // ignore
  }

  if (existingId) {
    const res = runCmd(['gh', 'api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existingId}`, '-f', `body=${markdown}`], repoRoot, 20_000)
    if (!res.ok) console.warn('[verify-proof] Failed to update PR comment:', res.stderr)
    else console.log(`[verify-proof] Updated PR #${num} verification comment.`)
  } else {
    const res = runCmd(['gh', 'pr', 'comment', String(num), '--body', markdown], repoRoot, 20_000)
    if (!res.ok) console.warn('[verify-proof] Failed to post PR comment:', res.stderr)
    else console.log(`[verify-proof] Posted PR #${num} verification comment.`)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const repoRoot = resolve(process.cwd())
  const outDir = resolve(repoRoot, getFlag(argv, '--out') ?? '.verify')
  const baseRef = getFlag(argv, '--base')
  const slots = hasFlag(argv, '--all') ? 'all' : (getFlag(argv, '--slots') ?? DEFAULT_SLOTS)
  const skipPeach = hasFlag(argv, '--no-peach')
  const skipVerify = hasFlag(argv, '--no-verify')
  const summary = getFlag(argv, '--summary')
  const attachTarget = getFlag(argv, '--attach-preview')
  const postPr = hasFlag(argv, '--post-pr')

  mkdirSync(outDir, { recursive: true })
  const branchRes = runCmd(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000)
  const currentRef = branchRes.ok ? branchRes.stdout.trim() : 'HEAD'

  console.log(`[verify-proof] Running After checks on ${currentRef}...`)
  const after = await runStage({ repoRoot, outDir, stage: 'after', ref: currentRef, slots, skipVerify, skipPeach })

  let before: StageResult | null = null
  if (baseRef) {
    const hasBase = runCmd(['git', 'rev-parse', '--verify', baseRef], repoRoot, 10_000).ok
    if (hasBase) {
      const wtDir = join(tmpdir(), `disposabl-verify-before-${Date.now()}`)
      const addWt = runCmd(['git', 'worktree', 'add', '--detach', wtDir, baseRef], repoRoot, 30_000)
      if (addWt.ok) {
        try {
          for (const rel of [
            'node_modules',
            'apps/app/node_modules',
            'packages/disposabl-kit/node_modules',
            'packages/backend/node_modules',
            'packages/cli/node_modules',
          ]) {
            const src = join(repoRoot, rel)
            const dst = join(wtDir, rel)
            if (existsSync(src) && !existsSync(dst)) {
              mkdirSync(resolve(dst, '..'), { recursive: true })
              symlinkSync(src, dst, 'dir')
            }
          }
          console.log(`[verify-proof] Running Before checks on ${baseRef}...`)
          before = await runStage({ repoRoot: wtDir, outDir, stage: 'before', ref: baseRef, slots, skipVerify, skipPeach })
        } finally {
          runCmd(['git', 'worktree', 'remove', '--force', wtDir], repoRoot, 20_000)
          rmSync(wtDir, { recursive: true, force: true })
        }
      }
    }
  }

  if (attachTarget) {
    console.log(`[verify-proof] Attaching proofs to preview ${attachTarget}...`)
    await attachToPreview(attachTarget, after, before, summary, repoRoot)
  }

  const markdown = buildMarkdown(after, before, summary)
  writeFileSync(join(outDir, 'report.json'), JSON.stringify({ before, after, summary: summary ?? null }, null, 2))
  writeFileSync(join(outDir, 'report.md'), markdown)

  console.log(`\n${markdown}`)
  if (postPr) postOrUpdatePrComment(repoRoot, markdown)

  if (after.checks.checkErrors > 0 || after.checks.verifyFailed > 0 || (after.checks.propertyTestsFailed ?? 0) > 0) {
    process.exitCode = 1
  }
}

await main()
