#!/usr/bin/env bun
// Fast zero-Cargo Linux x64 release repacker using the R2 Universal SuperBase.
// Runs prebuilt `exact-js-bake` + appends an EXACT_REPACK_V1 trailer to the precompiled
// SuperBase ELF binary, verifies it live with `--exact-receipt`, packages `app-linux-x64.tar.gz`,
// and writes the production `.build.json` receipt for `updates.mjs seed linux`.
// Exits 3 ("repack refused: ...") when an app requires custom Rust/GPU/native packages.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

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
const valueFlags = new Set(['--base', '--bake-bin', '--out']);
const appArg = args.find((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1])) ?? process.cwd();

const baseBin = at('--base') && resolve(at('--base'));
const bakeBin = at('--bake-bin') ? resolve(at('--bake-bin')) : (process.env.EXACT_BAKE_TOOL && resolve(process.env.EXACT_BAKE_TOOL));
const outArchive = at('--out') && resolve(at('--out'));
if (!baseBin || !bakeBin || !outArchive) {
  throw new Error('usage: repack-linux.mjs --base <TemplateBase-linux> --bake-bin <exact-js-bake> --out <app-linux-x64.tar.gz> <app-dir>');
}

const [{ copyShaders, executableName, gpuModules, resolveApp }, { desktopEntry }] = await Promise.all([
  import(`${EXACT}/scripts/app.mjs`),
  import(`${EXACT}/scripts/desktop-entry.mjs`),
]);

const TARGET = 'x86_64-unknown-linux-gnu';
const MAGIC = Buffer.from('EXACT_REPACK_V1\0', 'ascii');

function appendPayload(basePath, destPath, { plan, compat, hbc, meta }) {
  const base = readFileSync(basePath);
  const footer = Buffer.alloc(48);
  footer.writeBigUInt64LE(BigInt(plan.length), 0);
  footer.writeBigUInt64LE(BigInt(compat.length), 8);
  footer.writeBigUInt64LE(BigInt(hbc.length), 16);
  footer.writeBigUInt64LE(BigInt(meta.length), 24);
  MAGIC.copy(footer, 32);
  writeFileSync(destPath, Buffer.concat([base, plan, compat, hbc, meta, footer]));
  chmodSync(destPath, 0o755);
}

async function main() {
  const t0 = Date.now(), times = {}, mark = (k) => { times[k] = ((Date.now() - t0) / 1000).toFixed(2); };
  const app = resolveApp(resolve(appArg));

  if (app.manifest.game) refuse('a game builds in full');
  if (app.hasGpu || gpuModules(app.manifest).length) refuse('GPU crates require a full Linux build');
  if (existsSync(resolve(app.dir, 'data/Cargo.toml'))) refuse('a Rust data crate requires a full Linux build');
  if (existsSync(resolve(app.dir, 'modules/linux'))) refuse('custom Linux hatches require a full build');
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package library requires a full build');
  if (app.manifest.launch?.length) refuse('launch modules require a full Linux build');

  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-linux-repack-'));
  try {
    const bakeOut = resolve(work, 'baked');
    mkdirSync(bakeOut, { recursive: true });
    const bakeEnv = {
      ...process.env,
      EXACT_UPDATE_TRUST: process.env.EXACT_UPDATE_TRUST ?? 'production',
    };
    const b = spawnSync(bakeBin, [app.dir, '--cargo', 'linux', TARGET, bakeOut], {
      cwd: EXACT, env: bakeEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (b.status !== 0) throw new Error(`exact-js-bake failed:\n${b.stderr}\n${b.stdout}`);
    mark('bake');

    // Refuse cleanly if the app needs native Linux packages not pre-compiled in the universal SuperBase, custom hatches, preloads, or native JS shim
    const packagesRs = existsSync(resolve(bakeOut, 'packages.rs')) ? readFileSync(resolve(bakeOut, 'packages.rs'), 'utf8') : '';
    const hatchesRs = existsSync(resolve(bakeOut, 'hatches.rs')) ? readFileSync(resolve(bakeOut, 'hatches.rs'), 'utf8') : '';
    const moduleRs = existsSync(resolve(bakeOut, 'module.rs')) ? readFileSync(resolve(bakeOut, 'module.rs'), 'utf8') : '';
    if (packagesRs && !/vec!\[\s*\]/.test(packagesRs)) {
      const extPaths = [
        resolve(baseBin, '../linux-base-extensions.json'),
        resolve(baseBin, '../../linux-base-extensions.json'),
      ];
      const extFile = extPaths.find(p => existsSync(p));
      const baseExts = extFile ? new Set(JSON.parse(readFileSync(extFile, 'utf8'))) : new Set();
      const needed = [...packagesRs.matchAll(/Entry::of::<[^>]+>\("([^"]+)"\)/g)].map(m => m[1]);
      const unsupported = needed.filter(ext => !baseExts.has(ext));
      if (needed.length === 0 || unsupported.length > 0) {
        refuse(`native Linux @exact/* packages (${(unsupported.length ? unsupported : ['unknown']).join(', ')}) are not in the universal base; falling back to full Cargo build`);
      }
    }
    if (hatchesRs && !hatchesRs.includes('None')) refuse('custom Linux hatches require a full build');
    if (moduleRs.includes('pub const PRELOAD') || moduleRs.includes('exact_native_shim')) {
      refuse('preloads or native module shims require a full Linux build');
    }

    const plan = readFileSync(resolve(bakeOut, 'app.plan'));
    const compatBytes = readFileSync(resolve(bakeOut, 'compat.json'));
    const compat = JSON.parse(compatBytes.toString('utf8'));
    const hbc = existsSync(resolve(bakeOut, 'app.hbc')) ? readFileSync(resolve(bakeOut, 'app.hbc')) : refuse('bake produced no app.hbc');
    const modMeta = JSON.parse(readFileSync(resolve(bakeOut, 'app.module.json'), 'utf8'));

    const surfaces = Object.entries(modMeta.surfaces ?? {}).map(([k, v]) => `${k}:${Number(v) || 0}`).join(',');
    const worker = compat.inputs?.typescriptPlacement === 'worker' ? '1' : '0';
    const metaText = [
      String(modMeta.appId ?? app.id),
      String(app.displayName ?? app.id),
      worker,
      '1280,720,0,0,0',
      surfaces,
      String(modMeta.grants ?? ''),
    ].join('\n');
    const meta = Buffer.from(metaText, 'utf8');

    const exeName = executableName(app).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'app';
    const stageRoot = resolve(work, 'stage');
    const bundleDir = resolve(stageRoot, exeName);
    mkdirSync(bundleDir, { recursive: true });

    const stagedBinary = resolve(bundleDir, exeName);
    appendPayload(baseBin, stagedBinary, { plan, compat: compatBytes, hbc, meta });
    mark('append');

    // Live runtime verification: execute the repacked ELF binary with --exact-receipt
    const check = spawnSync(stagedBinary, ['--exact-receipt'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (check.status !== 0) throw new Error(`repacked Linux binary --exact-receipt failed (exit ${check.status}): ${check.stderr}`);
    const printed = JSON.parse(check.stdout);
    if (printed.id !== compat.id || printed.inputs?.app !== app.id) {
      throw new Error(`repacked Linux binary compat mismatch (expected ${app.id}/${compat.id}, got ${printed.inputs?.app}/${printed.id})`);
    }
    mark('verify');

    for (const tree of ['assets', 'deck']) {
      const src = resolve(app.dir, tree);
      if (existsSync(src)) cpSync(src, resolve(bundleDir, tree), { recursive: true });
    }
    copyShaders(app, resolve(bundleDir, 'shaders'), { replace: true });
    writeFileSync(resolve(bundleDir, 'compat.json'), JSON.stringify(compat, null, 2) + '\n');
    writeFileSync(resolve(bundleDir, `${app.id}.desktop`), desktopEntry(app, `./${exeName}`));

    mkdirSync(resolve(outArchive, '..'), { recursive: true });
    rmSync(outArchive, { force: true });
    const packed = spawnSync('tar', ['-czf', outArchive, '-C', stageRoot, exeName], {
      env: { ...process.env, GZIP: '-1' }, encoding: 'utf8',
    });
    if (packed.status !== 0) throw new Error(`tar failed: ${packed.stderr}`);
    mark('pack');

    if (bakeEnv.EXACT_UPDATE_TRUST === 'production') {
      const { writeRepackBuildReceipt } = await import(new URL('./repack-receipt.mjs', import.meta.url).href);
      await writeRepackBuildReceipt({ app, platform: 'linux', target: TARGET, bakedDir: bakeOut, artifactPath: stagedBinary, env: bakeEnv });
    }
    console.log(`linux repack: ${outArchive} (id=${app.id}, ${Object.entries(times).map(([k, v]) => `${k}=${v}s`).join(', ')})`);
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
