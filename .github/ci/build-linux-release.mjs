#!/usr/bin/env bun
// Build a production Linux release executable and package it as a portable .tar.gz archive.
// Uses Exact's buildBake(..., { profile: 'release' }) so the production .build.json receipt is
// written for `updates.mjs seed linux` (signed foreground OTA updates via exact-linux-update).
//
// Usage:
//   EXACT=<sdk> EXACT_UPDATE_TRUST=production bun .github/ci/build-linux-release.mjs --out <dir> [--json] [app-dir]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');

const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const outDir = resolve(at('--out') ?? 'dist-linux');
const wantJson = args.includes('--json');
const appArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out') ?? process.cwd();

const [
  { bakeTarget, bakeWatchEnv, buildBake, copyShaders, executableName, resolveApp },
  { desktopEntry },
  { placeLibrary, prepareLibrary },
  { recordBuiltSettings },
] = await Promise.all([
  import(resolve(EXACT, 'scripts/app.mjs')),
  import(resolve(EXACT, 'scripts/desktop-entry.mjs')),
  import(resolve(EXACT, 'scripts/package-libraries.mjs')),
  import(resolve(EXACT, 'js/bake/src/__exact_env.mjs')),
]);

async function main() {
  const app = resolveApp(resolve(appArg));
  const target = bakeTarget('linux');
  const trust = process.env.EXACT_UPDATE_TRUST ?? 'production';

  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  const library = prepareLibrary(app.dir, target);
  const build = buildBake(app, 'linux', target, {
    profile: 'release',
    env: {
      ...bakeWatchEnv(app),
      EXACT_UPDATE_TRUST: trust,
    },
  });

  const crateBin = app.crate('linux');
  const product = build.products.find((p) => basename(p.path) === crateBin);
  if (!product || !existsSync(product.path)) {
    throw new Error(`Linux release bake produced no executable (${crateBin})`);
  }

  recordBuiltSettings(product.path, app);

  const stageRoot = mkdtempSync(resolve(tmpdir(), 'exact-linux-release-'));
  try {
    const exeName = executableName(app).replace(/\s+/g, '-').toLowerCase() || crateBin;
    const bundleDir = resolve(stageRoot, exeName);
    mkdirSync(bundleDir, { recursive: true });

    const stagedBinary = resolve(bundleDir, exeName);
    copyFileSync(product.path, stagedBinary);
    chmodSync(stagedBinary, 0o755);

    if (library) placeLibrary(library, bundleDir);

    const helperSrc = resolve(app.dir, 'scripts/signing-engine/src/bin/disposabl-ios-helper.rs');
    if (existsSync(helperSrc)) {
      const engineDir = resolve(app.dir, 'scripts/signing-engine');
      const hash = createHash('sha256');
      const walkHash = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = resolve(dir, entry.name);
          if (entry.isDirectory()) walkHash(full);
          else if (entry.name.endsWith('.rs')) {
            hash.update(full.slice(engineDir.length));
            hash.update(readFileSync(full));
          }
        }
      };
      for (const f of ['Cargo.toml', 'Cargo.lock']) {
        const p = resolve(engineDir, f);
        if (existsSync(p)) { hash.update(f); hash.update(readFileSync(p)); }
      }
      walkHash(resolve(engineDir, 'src'));
      const helperTag = `disposabl-ios-helper-linux-x64-${hash.digest('hex').slice(0, 12)}`;
      const stagedHelper = resolve(bundleDir, 'disposabl-ios-helper');
      let restored = false;
      if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
        const dlDir = mkdtempSync(resolve(tmpdir(), 'helper-dl-'));
        try {
          const dl = spawnSync('gh', ['release', 'download', 'desktop-signing-engine-v1', '-p', helperTag, '-D', dlDir, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' });
          if (dl.status === 0 && existsSync(resolve(dlDir, helperTag))) {
            copyFileSync(resolve(dlDir, helperTag), stagedHelper);
            chmodSync(stagedHelper, 0o755);
            restored = true;
            console.error(`Restored cached Linux helper ${helperTag}`);
          }
        } finally {
          rmSync(dlDir, { recursive: true, force: true });
        }
      }
      if (!restored) {
        const helperManifest = resolve(engineDir, 'Cargo.toml');
        const helperTargetDir = resolve(engineDir, 'target');
        const pin = Bun.TOML.parse(await Bun.file(resolve(EXACT, 'rust-toolchain.toml')).text()).toolchain.channel;
        const built = spawnSync('cargo', [`+${pin}`, 'build', '--release', '--target', target, '--bin', 'disposabl-ios-helper', '--manifest-path', helperManifest, '--target-dir', helperTargetDir], {
          cwd: app.dir,
          env: { ...process.env, CARGO_TARGET_DIR: helperTargetDir },
          stdio: ['ignore', 'pipe', 'inherit'],
        });
        if (built.status !== 0) throw new Error('Building disposabl-ios-helper for Linux failed');
        const helperBin = resolve(helperTargetDir, target, 'release', 'disposabl-ios-helper');
        copyFileSync(helperBin, stagedHelper);
        chmodSync(stagedHelper, 0o755);
        if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY && process.env.GITHUB_EVENT_NAME === 'push') {
          const upDir = mkdtempSync(resolve(tmpdir(), 'helper-up-'));
          try {
            const taggedPath = resolve(upDir, helperTag);
            copyFileSync(stagedHelper, taggedPath);
            spawnSync('gh', ['release', 'upload', 'desktop-signing-engine-v1', taggedPath, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' });
          } finally {
            rmSync(upDir, { recursive: true, force: true });
          }
        }
        rmSync(helperTargetDir, { recursive: true, force: true });
      }
    }

    for (const extra of build.products) {
      if (extra.path !== product.path && /\.(so|so\.\d.*)$/.test(extra.path) && existsSync(extra.path)) {
        copyFileSync(extra.path, resolve(bundleDir, basename(extra.path)));
      }
    }

    for (const tree of ['assets', 'deck']) {
      const src = resolve(app.dir, tree);
      if (existsSync(src)) cpSync(src, resolve(bundleDir, tree), { recursive: true });
    }
    copyShaders(app, resolve(bundleDir, 'shaders'), { replace: true });
    writeFileSync(resolve(bundleDir, 'compat.json'), JSON.stringify(build.compat, null, 2) + '\n');
    writeFileSync(resolve(bundleDir, `${app.id}.desktop`), desktopEntry(app, `./${exeName}`));

    mkdirSync(outDir, { recursive: true });
    const archive = resolve(outDir, 'app-linux-x64.tar.gz');
    rmSync(archive, { force: true });
    const packed = spawnSync('tar', ['-czf', archive, '-C', stageRoot, exeName], { encoding: 'utf8' });
    if (packed.status !== 0) throw new Error(`tar failed: ${packed.stderr}`);

    const verify = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    if (verify.status !== 0) throw new Error(`tar verification failed: ${verify.stderr}`);

    const result = { path: archive, binary: product.path, target, trust: build.trust };
    if (wantJson) console.log(JSON.stringify(result));
    else console.log(`Linux release: ${archive}`);
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
}

await main();
