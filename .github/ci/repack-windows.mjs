#!/usr/bin/env bun
// Fast zero-Cargo, zero-xwin, zero-Wine Windows x64 release repacker using the R2 Universal SuperBase.
// Runs prebuilt `exact-js-bake` + appends an EXACT_REPACK_V1 trailer to the precompiled Windows PE
// SuperBase executable, bundles the pre-extracted Microsoft VC++ Redistributable DLLs, assets, and
// compat.json, verifies PE headers, and zips `app-windows-x64.zip`.
// Exits 3 ("repack refused: ...") when an app requires custom Rust/GPU/native packages.
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { downloadCachedReleaseAsset, downloadCustomWindowsBase, windowsHelperTag } from './windows-custom-base.mjs';

class RepackRefused extends Error {
  constructor(why) {
    super(`repack refused: ${why}`);
  }
}
const refuse = (why) => { throw new RepackRefused(why); };

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');

const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const valueFlags = new Set(['--base-dir', '--bake-bin', '--out']);
const appArg = args.find((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1])) ?? process.cwd();

const baseDir = at('--base-dir') && resolve(at('--base-dir'));
const bakeBin = at('--bake-bin') ? resolve(at('--bake-bin')) : (process.env.EXACT_BAKE_TOOL && resolve(process.env.EXACT_BAKE_TOOL));
const outArchive = at('--out') && resolve(at('--out'));
if (!baseDir || !bakeBin || !outArchive) {
  throw new Error('usage: repack-windows.mjs --base-dir <windows-repack-base> --bake-bin <exact-js-bake> --out <app-windows-x64.zip> <app-dir>');
}

const { copyShaders, gpuModules, resolveApp } = await import(`${EXACT}/scripts/app.mjs`);

const TARGET = 'x86_64-pc-windows-msvc';
const MAGIC = Buffer.from('EXACT_REPACK_V1\0', 'ascii');

function appendPayload(basePath, destPath, { plan, compat, hbc, meta }) {
  const base = readFileSync(basePath);
  if (base.length < 0x40 || base[0] !== 0x4d || base[1] !== 0x5a) {
    throw new Error(`Base Windows executable missing MZ header: ${basePath}`);
  }
  const footer = Buffer.alloc(48);
  footer.writeBigUInt64LE(BigInt(plan.length), 0);
  footer.writeBigUInt64LE(BigInt(compat.length), 8);
  footer.writeBigUInt64LE(BigInt(hbc.length), 16);
  footer.writeBigUInt64LE(BigInt(meta.length), 24);
  MAGIC.copy(footer, 32);
  writeFileSync(destPath, Buffer.concat([base, plan, compat, hbc, meta, footer]));
}

async function main() {
  const t0 = Date.now(), times = {}, mark = (k) => { times[k] = ((Date.now() - t0) / 1000).toFixed(2); };
  const app = resolveApp(resolve(appArg));

  if (app.manifest.game) refuse('a game builds in full');
  if (app.hasGpu || gpuModules(app.manifest).length) refuse('GPU crates require a full Windows build');
  if (existsSync(resolve(app.dir, 'data/Cargo.toml'))) refuse('a Rust data crate requires a full Windows build');
  if (existsSync(resolve(app.dir, 'modules/windows')) || existsSync(resolve(app.dir, 'modules/linux'))) {
    refuse('custom Windows hatches require a full build');
  }
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package library requires a full build');
  if (app.manifest.launch?.length) refuse('launch modules require a full Windows build');
  if (app.manifest?.host?.windows?.painter === 'cpu') refuse('CPU Windows painter requires a full build');

  const baseExe = resolve(baseDir, 'TemplateBase-windows.exe');
  if (!existsSync(baseExe)) throw new Error(`Missing Windows SuperBase executable at ${baseExe}`);

  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-windows-repack-'));
  try {
    const bakeOut = resolve(work, 'baked');
    mkdirSync(bakeOut, { recursive: true });
    const bakeEnv = {
      ...process.env,
      EXACT_UPDATE_TRUST: process.env.EXACT_UPDATE_TRUST ?? 'production',
    };
    const b = spawnSync(bakeBin, [app.dir, '--cargo', 'windows', TARGET, bakeOut], {
      cwd: EXACT, env: bakeEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (b.status !== 0) throw new Error(`exact-js-bake failed:\n${b.stderr}\n${b.stdout}`);
    mark('bake');

    let selectedBaseExe = baseExe;
    let customBaseUsed = null;
    const packagesRs = existsSync(resolve(bakeOut, 'packages.rs')) ? readFileSync(resolve(bakeOut, 'packages.rs'), 'utf8') : '';
    const hatchesRs = existsSync(resolve(bakeOut, 'hatches.rs')) ? readFileSync(resolve(bakeOut, 'hatches.rs'), 'utf8') : '';
    const moduleRs = existsSync(resolve(bakeOut, 'module.rs')) ? readFileSync(resolve(bakeOut, 'module.rs'), 'utf8') : '';
    if (packagesRs && !/vec!\[\s*\]/.test(packagesRs)) {
      const extPaths = [
        resolve(baseDir, 'windows-base-extensions.json'),
        resolve(baseDir, '../windows-base-extensions.json'),
      ];
      const extFile = extPaths.find(p => existsSync(p));
      const baseExts = extFile ? new Set(JSON.parse(readFileSync(extFile, 'utf8'))) : new Set();
      const needed = [...packagesRs.matchAll(/Entry::of::<[^>]+>\("([^"]+)"\)/g)].map(m => m[1]);
      const unsupported = needed.filter(ext => !baseExts.has(ext));
      if (needed.length === 0 || unsupported.length > 0) {
        const customBasePath = resolve(work, 'CustomBase-windows.exe');
        const custom = unsupported.length > 0
          ? downloadCustomWindowsBase(app.dir, process.env.EXACT_REF, customBasePath)
          : null;
        if (custom && unsupported.every((ext) => custom.extensions.includes(ext))) {
          selectedBaseExe = customBasePath;
          customBaseUsed = custom.tag;
          mark('customBase');
        } else {
          refuse(`native Windows @exact/* packages (${(unsupported.length ? unsupported : ['unknown']).join(', ')}) are not in the universal base; falling back to full Cargo build`);
        }
      }
    }
    if (hatchesRs && !hatchesRs.includes('None')) refuse('custom Windows hatches require a full build');
    if (moduleRs.includes('pub const PRELOAD') || moduleRs.includes('exact_native_shim')) {
      refuse('preloads or native module shims require a full Windows build');
    }

    const plan = readFileSync(resolve(bakeOut, 'app.plan'));
    const compatBytes = readFileSync(resolve(bakeOut, 'compat.json'));
    const compat = JSON.parse(compatBytes.toString('utf8'));
    const hbc = existsSync(resolve(bakeOut, 'app.hbc')) ? readFileSync(resolve(bakeOut, 'app.hbc')) : refuse('bake produced no app.hbc');
    const modMeta = JSON.parse(readFileSync(resolve(bakeOut, 'app.module.json'), 'utf8'));

    const winCfg = app.manifest?.host?.windows?.window ?? {};
    const windowSpec = [
      Number(winCfg.width ?? 1280),
      Number(winCfg.height ?? 720),
      Number(winCfg.minWidth ?? winCfg.min_width ?? 0),
      Number(winCfg.minHeight ?? winCfg.min_height ?? 0),
      winCfg.keepRunning ? 1 : 0,
    ].join(',');
    const surfaces = Object.entries(modMeta.surfaces ?? {}).map(([k, v]) => `${k}:${Number(v) || 0}`).join(',');
    const worker = compat.inputs?.typescriptPlacement === 'worker' ? '1' : '0';
    const metaText = [
      String(modMeta.appId ?? app.id),
      String(app.displayName ?? app.id),
      worker,
      windowSpec,
      surfaces,
      String(modMeta.grants ?? ''),
    ].join('\n');
    const meta = Buffer.from(metaText, 'utf8');

    const distDir = resolve(work, 'dist');
    mkdirSync(distDir, { recursive: true });
    const exeName = String(app.displayName || app.id).replace(/[^a-zA-Z0-9._ -]+/g, '').trim() || 'App';
    const stagedExe = resolve(distDir, `${exeName}.exe`);
    appendPayload(selectedBaseExe, stagedExe, { plan, compat: compatBytes, hbc, meta });
    mark('append');

    // Bundle cached disposabl-ios-helper.exe when the app ships the desktop iPhone signing helper.
    const helperTag = windowsHelperTag(app.dir);
    if (helperTag) {
      const stagedHelper = resolve(distDir, 'disposabl-ios-helper.exe');
      if (!downloadCachedReleaseAsset(helperTag, stagedHelper)) {
        refuse(`cached Windows helper ${helperTag} not found; falling back to full build`);
      }
      mark('helper');
    }

    // Verify PE signature + trailer integrity
    const outBytes = readFileSync(stagedExe);
    const peOff = outBytes.readUInt32LE(0x3c);
    if (outBytes.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('Invalid Windows PE header');
    if (!outBytes.subarray(-16).equals(MAGIC)) throw new Error('Windows trailer verification failed');
    mark('verify');

    // Bundle Microsoft VC++ Redistributable DLLs pre-extracted into windows-repack-base
    const redistDir = resolve(baseDir, 'redist');
    if (existsSync(redistDir)) {
      for (const f of readdirSync(redistDir)) {
        if (/\.dll$/i.test(f)) copyFileSync(resolve(redistDir, f), resolve(distDir, f));
      }
    }
    for (const tree of ['assets', 'deck']) {
      const src = resolve(app.dir, tree);
      if (existsSync(src)) cpSync(src, resolve(distDir, tree), { recursive: true });
    }
    copyShaders(app, resolve(distDir, 'shaders'), { replace: true });
    writeFileSync(resolve(distDir, 'compat.json'), JSON.stringify(compat, null, 2) + '\n');

    mkdirSync(resolve(outArchive, '..'), { recursive: true });
    rmSync(outArchive, { force: true });
    const zipLevel = process.env.GITHUB_EVENT_NAME === 'pull_request' ? '-0' : '-1';
    const zipped = spawnSync('zip', ['-q', zipLevel, '-r', outArchive, '.'], { cwd: distDir, encoding: 'utf8' });
    if (zipped.status !== 0) throw new Error(`zip failed: ${zipped.stderr}`);
    mark('zip');

    console.log(`windows repack: ${outArchive} (id=${app.id}, exe=${exeName}.exe${customBaseUsed ? `, customBase=${customBaseUsed}` : ''}, ${Object.entries(times).map(([k, v]) => `${k}=${v}s`).join(', ')})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (err) {
  console.error(err instanceof RepackRefused ? err.message : (err.stack ?? String(err)));
  process.exit(err instanceof RepackRefused ? 3 : 1);
}
