#!/usr/bin/env bun
// Cross-compile a production Windows x64 executable (`x86_64-pc-windows-msvc`) on Ubuntu
// using Exact's own exported buildBake / prepareShaders / prepareWindowsIcon / windowsRuntime
// helpers, then package the executable, VC++ runtime DLLs, assets, shaders, and compat.json
// into a portable `app-windows-x64.zip` archive.
//
// Usage:
//   EXACT=<sdk> EXACT_UPDATE_TRUST=production bun .github/ci/build-windows-release.mjs --out <dir> [--json] [app-dir]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');

const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const outDir = resolve(at('--out') ?? 'dist-windows');
const wantJson = args.includes('--json');
const appArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out') ?? process.cwd();

const TARGET = 'x86_64-pc-windows-msvc';

const [
  { bakeWatchEnv, buildBake, copyShaders, resolveApp, windowsFile },
  { assertNoVcRuntimeImports, peImports, prepareShaders, prepareWindowsIcon, windowsRuntime, writeAtomic, writePackagedReceipt },
  { syncStaticTree },
] = await Promise.all([
  import(resolve(EXACT, 'scripts/app.mjs')),
  import(resolve(EXACT, 'host/windows/build.mjs')),
  import(resolve(EXACT, 'host/web/serve.mjs')),
]);

async function main() {
  const app = resolveApp(resolve(appArg));
  const trust = process.env.EXACT_UPDATE_TRUST ?? 'production';

  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  prepareShaders(app.manifest);
  const iconRes = prepareWindowsIcon(app);

  const stageDir = mkdtempSync(resolve(tmpdir(), 'exact-windows-release-'));
  try {
    const distDir = resolve(stageDir, 'dist');
    mkdirSync(distDir, { recursive: true });

    let runtime = [];
    let useStaticCrt = false;

    const build = buildBake(app, 'windows', TARGET, {
      profile: 'release',
      env: {
        ...bakeWatchEnv(app),
        EXACT_UPDATE_TRUST: trust,
        EXACT_WINDOWS_ICON_RES: iconRes,
      },
      beforeBuild({ staticCrt }) {
        useStaticCrt = staticCrt;
        runtime = !staticCrt ? windowsRuntime(TARGET) : [];
      },
    });

    const exe = build.products.find((p) => p.path.endsWith(`${app.crate('windows')}.exe`));
    if (!exe || !existsSync(exe.path)) {
      throw new Error(`Windows cross-bake produced no executable (${app.crate('windows')}.exe)`);
    }

    const packaged = build.products.filter((p) => /\.(exe|dll)$/i.test(p.path)).concat(runtime);
    for (const product of packaged) {
      const bytes = readFileSync(product.path);
      if (createHash('sha256').update(bytes).digest('hex') !== product.sha256) {
        throw new Error(`Product digest mismatch before Windows packaging: ${product.path}`);
      }
      const name = windowsFile(app, product.path);
      if (name.toLowerCase().endsWith('.exe') && peImports(bytes) === null) {
        throw new Error(`Invalid Windows PE executable: ${product.path}`);
      }
      if (useStaticCrt) assertNoVcRuntimeImports(name, bytes);
      copyFileSync(product.path, resolve(distDir, name));
    }

    for (const tree of ['assets', 'deck']) {
      syncStaticTree(resolve(app.dir, tree), resolve(distDir, tree));
    }
    copyShaders(app, resolve(distDir, 'shaders'), { replace: true });
    writeAtomic(resolve(distDir, 'compat.json'), JSON.stringify(build.compat, null, 2) + '\n');
    writePackagedReceipt(app, build, distDir, runtime);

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
      const helperTag = `disposabl-ios-helper-windows-x64-${hash.digest('hex').slice(0, 12)}.exe`;
      const stagedHelper = resolve(distDir, 'disposabl-ios-helper.exe');
      let restored = false;
      if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
        const dlDir = mkdtempSync(resolve(tmpdir(), 'helper-dl-'));
        try {
          const dl = spawnSync('gh', ['release', 'download', 'desktop-signing-engine-v1', '-p', helperTag, '-D', dlDir, '-R', process.env.GITHUB_REPOSITORY, '--clobber'], { encoding: 'utf8' });
          if (dl.status === 0 && existsSync(resolve(dlDir, helperTag))) {
            copyFileSync(resolve(dlDir, helperTag), stagedHelper);
            restored = true;
            console.log(`Restored cached Windows helper ${helperTag}`);
          }
        } finally {
          rmSync(dlDir, { recursive: true, force: true });
        }
      }
      if (!restored) {
        const helperManifest = resolve(engineDir, 'Cargo.toml');
        const helperTargetDir = resolve(engineDir, 'target');
        const pin = Bun.TOML.parse(await Bun.file(resolve(EXACT, 'rust-toolchain.toml')).text()).toolchain.channel;
        const built = spawnSync('cargo', [`+${pin}`, 'build', '--release', '--target', TARGET, '--bin', 'disposabl-ios-helper', '--manifest-path', helperManifest, '--target-dir', helperTargetDir], {
          cwd: app.dir,
          env: { ...process.env, CARGO_TARGET_DIR: helperTargetDir },
          stdio: 'inherit',
        });
        if (built.status !== 0) throw new Error('Building disposabl-ios-helper.exe for Windows failed');
        const helperBin = resolve(helperTargetDir, TARGET, 'release', 'disposabl-ios-helper.exe');
        copyFileSync(helperBin, stagedHelper);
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

    mkdirSync(outDir, { recursive: true });
    const archive = resolve(outDir, 'app-windows-x64.zip');
    rmSync(archive, { force: true });
    const zipped = spawnSync('zip', ['-q', '-r', archive, '.'], { cwd: distDir, encoding: 'utf8' });
    if (zipped.status !== 0) throw new Error(`zip failed: ${zipped.stderr}`);
    const verify = spawnSync('unzip', ['-tq', archive], { encoding: 'utf8' });
    if (verify.status !== 0) throw new Error(`zip verification failed: ${verify.stderr}`);

    const result = { path: archive, executable: exe.path, target: TARGET, trust: build.trust };
    if (wantJson) console.log(JSON.stringify(result));
    else console.log(`Windows x64 release: ${archive}`);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

await main();
