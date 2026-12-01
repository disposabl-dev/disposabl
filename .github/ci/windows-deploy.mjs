// Fast source-fingerprint planner for Ubuntu-built Windows x64 releases.
// Exact does not yet provide a Windows OTA update store (deploy.store.windows stays "0"), so
// deploy-all.sh calls `windows-deploy.mjs plan` to skip rebuilding unchanged commits in seconds
// and pass `EXACT_WINDOWS_FINGERPRINT` to `native.sh publish windows` when a new build is needed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appInputs, ensureAppEntry } from './updates.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function windowsFingerprint(env, exactRef, { dir = process.cwd(), generatedEntry = false } = {}) {
  const inputs = appInputs(env, exactRef, { dir, generatedEntry, platform: 'windows' });
  return sha256(JSON.stringify([
    inputs.fingerprint,
    env.CONVEX_ORIGIN ?? '',
    env.CONVEX_SITE_ORIGIN ?? '',
  ]));
}

export function extractWindowsFingerprint(releaseBody) {
  const match = /\bwindows-fingerprint:([a-f0-9]{64})\b/.exec(String(releaseBody ?? ''));
  return match?.[1] ?? null;
}

export function findMatchingWindowsRelease(releases, fingerprint) {
  if (!Array.isArray(releases)) return null;
  for (const release of releases) {
    if (release?.draft || release?.prerelease) continue;
    if (typeof release?.tag_name !== 'string' || !release.tag_name.startsWith('exact-windows-')) continue;
    if (extractWindowsFingerprint(release.body) !== fingerprint) continue;
    const asset = release.assets?.find((a) => a?.name === 'app-windows-x64.zip' && a?.browser_download_url);
    if (asset) return { tag: release.tag_name, url: asset.browser_download_url };
  }
  return null;
}

function listWindowsReleases(repo, env) {
  try {
    const out = execFileSync('gh', ['api', `repos/${repo}/releases?per_page=30`], { env, encoding: 'utf8' });
    return JSON.parse(out);
  } catch {
    return [];
  }
}

async function main() {
  const [phase, ...extra] = process.argv.slice(2);
  if (phase !== 'plan' || extra.length) {
    throw new Error('Expected: windows-deploy.mjs plan');
  }
  const env = process.env;
  const { EXACT_REF, CONVEX_ORIGIN, CONVEX_SITE_ORIGIN, GITHUB_REPOSITORY, GITHUB_SHA } = env;
  if (!/^[a-f0-9]{40}$/.test(EXACT_REF ?? '') || !/^[a-f0-9]{40}$/.test(GITHUB_SHA ?? '') ||
      !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY ?? '') || !/^wss:\/\/[a-z0-9.-]+$/.test(CONVEX_ORIGIN ?? '') ||
      !/^https:\/\/[a-z0-9.-]+$/.test(CONVEX_SITE_ORIGIN ?? '')) {
    throw new Error('Missing pinned SDK, commit, repository or Convex origins for Windows planning');
  }

  const appDir = process.cwd();
  const manifest = JSON.parse(readFileSync(resolve(appDir, 'app.json'), 'utf8'));
  const version = manifest.version ?? '0.1.0';
  const generatedEntry = ensureAppEntry(appDir, manifest);
  const fingerprint = windowsFingerprint(env, EXACT_REF, { dir: appDir, generatedEntry });

  const existing = findMatchingWindowsRelease(listWindowsReleases(GITHUB_REPOSITORY, env), fingerprint);
  if (existing) {
    console.log(`windows already serves this source (${existing.tag}: ${existing.url})`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=false\nmode=current\n');
    return;
  }

  if (env.GITHUB_ENV) {
    appendFileSync(
      env.GITHUB_ENV,
      `EXACT_WINDOWS_FINGERPRINT=${fingerprint}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${version}\n`,
    );
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
  console.log(`windows requires a native cross-build (fingerprint ${fingerprint.slice(0, 12)})`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
