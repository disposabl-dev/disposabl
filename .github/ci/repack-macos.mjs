#!/usr/bin/env bun
// Fast zero-Cargo, zero-Swift macOS .app -> .zip repack for standard Exact TypeScript apps.
// Mirrors host/apple/repack.mjs for macOS arm64 bundles using Exact's __TEXT linked sections.
// Exits with code 3 ("repack refused: ...") when an app requires custom native/Swift/Rust compilation.
//
// Usage:
//   EXACT_EXPERIMENTAL=1 bun .github/ci/repack-macos.mjs --base <TemplateBase.app> --zip <out.zip> <app-dir>

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

class RepackRefused extends Error {
  constructor(why) {
    super(`repack refused: ${why}`);
  }
}
const refuse = (why) => { throw new RepackRefused(why); };

const EXACT = process.env.EXACT;
if (!EXACT) throw new Error('Set EXACT to the Exact SDK checkout');

const { resolveApp, appleExecutableName, bakeOutput, bakeWatchEnv, developmentBuildEnv, gpuModules } = await import(`${EXACT}/scripts/app.mjs`);
const { bakeOutside, bakedEntryAssets } = await import(`${EXACT}/scripts/linked-plan.mjs`);
const { withHostDeployment, HOST_MACOS } = await import(`${EXACT}/scripts/filesystem.mjs`);
const { fitLinkedSections, readLinkedSections } = await import(`${EXACT}/host/apple/sections.mjs`);
const { nativeExtras } = await import(`${EXACT}/host/apple/native-extras.mjs`);
const { appleCargo } = await import(`${EXACT}/scripts/cargo-check.mjs`);
const { copyAppleStaticTrees } = await import(`${EXACT}/host/apple/build.mjs`);
const { appleAssets, bakedAssetInputs } = await import(`${EXACT}/host/apple/assets.mjs`);
const { spawnSync: appleSpawn } = await import(`${EXACT}/host/apple/toolchain.mjs`);

const args = process.argv.slice(2);
const at = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
const baseApp = at('--base') && resolve(at('--base'));
const outZip = at('--zip') && resolve(at('--zip'));
const appArg = args.find((a, i) => !a.startsWith('--') && !['--base', '--zip'].includes(args[i - 1]));

if (!baseApp || !outZip || !appArg) {
  throw new Error('usage: repack-macos.mjs --base <TemplateBase.app> --zip <out.zip> <app-dir>');
}

const tool = (cmd, cmdArgs, opts = {}) => {
  const r = appleSpawn(...appleCargo(cmd, cmdArgs, { cwd: EXACT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts }));
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs[0] ?? ''} failed: ${(r.stderr ?? '').trim().slice(-1000)}`);
  return r;
};

async function main() {
  const t0 = Date.now(), times = {}, mark = (k) => { times[k] = ((Date.now() - t0) / 1000).toFixed(2); };
  const app = resolveApp(resolve(appArg));
  const TARGET = 'aarch64-apple-darwin';

  if (app.manifest.game) refuse('a game builds in full');
  if (app.hasGpu || gpuModules(app.manifest).length) refuse('GPU crates require a full macOS build');
  if (existsSync(resolve(app.dir, 'data/Cargo.toml'))) refuse('a Rust data crate requires a full macOS build');
  if (existsSync(resolve(app.dir, 'library')) || app.manifest.library) refuse('a package framework builds in full');
  if (app.manifest?.host?.macos?.presenter === 'painted') refuse('painted macOS presenter builds in full');
  if (app.manifest?.widgets?.length) refuse('macOS widgets build in full');
  if (existsSync(resolve(app.dir, 'macos/modules')) || existsSync(resolve(app.dir, 'modules/apple'))) refuse('custom macOS Swift modules require a full macOS build');

  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  const sdk = tool('xcrun', ['--sdk', 'macosx', '--show-sdk-path']).stdout.trim();
  const trust = process.env.EXACT_UPDATE_TRUST || 'development';
  const env = withHostDeployment({
    ...process.env,
    ...(trust === 'production' ? {} : developmentBuildEnv()),
    EXACT_WIDGET_GALLERY: '0',
    SDKROOT: sdk,
    MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS,
    EXACT_APPLE_LINK: 'all',
    EXACT_UPDATE_TRUST: trust,
  });
  env.CARGO_TARGET_DIR = app.target;
  env.EXACT_BAKE_OUTPUT = bakeOutput(app, env);
  mkdirSync(env.EXACT_BAKE_OUTPUT, { recursive: true });
  Object.assign(env, bakeWatchEnv(app));

  const baked = bakeOutside(app, 'macos', TARGET, env, undefined, { toolBuilt: true });
  const plan = readFileSync(resolve(baked, 'app.plan'));
  const compatText = readFileSync(resolve(baked, 'compat.json'));
  const compat = JSON.parse(compatText);
  const bytecode = existsSync(resolve(baked, 'app.hbc')) ? readFileSync(resolve(baked, 'app.hbc')) : refuse('bake produced no app.hbc');
  const graph = JSON.parse(readFileSync(resolve(baked, 'artifacts.json'), 'utf8'));
  mark('bake');

  // Check native Swift extras match base receipt OR are a subset of the universal macOS SuperBase
  const baseReceiptPath = resolve(baseApp, 'Contents/Resources/receipt.json');
  const baseExtPath = resolve(dirname(baseApp), 'macos-base-extensions.json');
  const baseExts = existsSync(baseExtPath) ? new Set(JSON.parse(readFileSync(baseExtPath, 'utf8'))) : new Set();
  if (existsSync(baseReceiptPath)) {
    const baseReceipt = JSON.parse(readFileSync(baseReceiptPath, 'utf8'));
    if (baseReceipt.build?.nativeExtras) {
      const extras = nativeExtras(app, 'macos', graph.extensions, graph.contractSources);
      if (baseReceipt.build.nativeExtras !== extras) {
        const mods = app.modulesFor('macos');
        const { appleImplementations } = await import(`${EXACT}/js/bake/src/typescript.mjs`);
        const impls = appleImplementations(app.dir, 'macos', graph.extensions ?? {}, graph.contractSources ?? []);
        const hasCustomSwift = (mods.apple?.length ?? 0) > 0 || (mods.frameworks?.length ?? 0) > 0 || existsSync(resolve(app.dir, 'app.forma')) || Boolean(app.manifest?.data?.length);
        const unknownExt = impls.find((x) => !baseExts.has(x.extension))?.extension;
        if (hasCustomSwift || unknownExt || baseExts.size === 0) {
          refuse(unknownExt ? `extension ${unknownExt} is not pre-compiled in the universal macOS base` : 'custom Swift/forma/data inputs require a full build');
        }
      }
    }
  }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-mac-repack-'));
  try {
    const exe = appleExecutableName(app, false);
    const bundleName = `${exe}.app`;
    const bundle = resolve(work, bundleName);
    cpSync(baseApp, bundle, { recursive: true, verbatimSymlinks: true });

    const contents = resolve(bundle, 'Contents');
    const macosDir = resolve(contents, 'MacOS');
    const basePlistText = readFileSync(resolve(contents, 'Info.plist'), 'utf8');
    const baseExe = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(basePlistText)?.[1] ?? readdirSync(macosDir).find((f) => !f.endsWith('.dylib'));
    if (!baseExe || !existsSync(resolve(macosDir, baseExe))) throw new Error(`Base macOS bundle missing executable ${baseExe}`);
    if (baseExe !== exe) renameSync(resolve(macosDir, baseExe), resolve(macosDir, exe));
    mark('copy');

    try {
      fitLinkedSections(resolve(macosDir, exe), { plan, compat: compatText, bytecode }, { renewUuid: true });
    } catch (error) {
      if (error.code === 'EXACT_SECTION_ROOM') refuse(`plan outgrew reserved __TEXT room (${error.message})`);
      throw error;
    }
    const fitted = JSON.parse(readLinkedSections(resolve(macosDir, exe)).compat.toString('utf8'));
    if (fitted.inputs?.app !== app.id) throw new Error('fitted macOS executable compat mismatch');
    mark('sections');

    const resDir = resolve(contents, 'Resources');
    mkdirSync(resDir, { recursive: true });
    rmSync(resolve(resDir, 'assets'), { recursive: true, force: true });
    rmSync(resolve(resDir, 'deck'), { recursive: true, force: true });
    copyAppleStaticTrees(app.dir, resDir, [['assets', 'assets'], ['deck', 'deck']]);
    for (const card of bakedEntryAssets(compat)) {
      const target = resolve(resDir, card.name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(resolve(baked, card.name)));
    }
    appleAssets(app, resDir, { platform: 'macos', device: false, catalog: false, ...bakedAssetInputs(graph) });

    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let plist = readFileSync(resolve(contents, 'Info.plist'), 'utf8');
    plist = plist
      .replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]*/, `$1${esc(app.id)}`)
      .replace(/(<key>CFBundleExecutable<\/key>\s*<string>)[^<]*/, `$1${esc(exe)}`)
      .replace(/(<key>CFBundleName<\/key>\s*<string>)[^<]*/, `$1${esc(app.displayName)}`)
      .replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*/, `$1${esc(app.displayName)}`)
      .replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*/, `$1${esc(app.manifest.version ?? '1.0.0')}`)
      .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*/, `$1${esc(process.env.EXACT_BUILD_NUMBER ?? '1')}`);
    // Inject per-app Apple NS*UsageDescription keys ONLY for device grants this app actually reaches
    const appleUsage = compat.reach?.apple?.usage ?? compat.reach?.ios?.usage ?? {};
    const grantUsage = {
      'device.camera': ['NSCameraUsageDescription', `${app.displayName} uses the camera.`],
      'device.microphone': ['NSMicrophoneUsageDescription', `${app.displayName} uses the microphone.`],
      'device.speech-recognition': ['NSSpeechRecognitionUsageDescription', `${app.displayName} uses speech recognition.`],
      'device.geolocation': ['NSLocationWhenInUseUsageDescription', `${app.displayName} uses your location.`],
      'device.contacts': ['NSContactsUsageDescription', `${app.displayName} accesses contacts.`],
      'device.calendar': ['NSCalendarsUsageDescription', `${app.displayName} accesses calendar events.`],
      'device.photos': ['NSPhotoLibraryUsageDescription', `${app.displayName} accesses photos.`],
    };
    const grants = new Set([...(compat.reach?.grants ?? []), ...(compat.inputs?.grants ?? [])]);
    const usageEntries = { ...appleUsage };
    for (const [grant, [key, desc]] of Object.entries(grantUsage)) {
      if (grants.has(grant) && !usageEntries[key]) usageEntries[key] = desc;
    }
    const extraUsageXml = Object.entries(usageEntries)
      .filter(([k]) => !plist.includes(`<key>${k}</key>`))
      .map(([k, v]) => `\t<key>${esc(k)}</key>\n\t<string>${esc(v)}</string>`)
      .join('\n');
    if (extraUsageXml) plist = plist.replace(/<\/dict>\s*<\/plist>/, `${extraUsageXml}\n</dict>\n</plist>`);
    writeFileSync(resolve(contents, 'Info.plist'), plist);
    mark('resources');

    tool('codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], { stdio: 'ignore' });
    mark('sign');

    rmSync(outZip, { force: true });
    mkdirSync(dirname(outZip), { recursive: true });
    const z = spawnSync('zip', ['-q', '-1', '-r', '-y', outZip, bundleName], { cwd: work, encoding: 'utf8' });
    if (z.status !== 0) throw new Error(`zip failed: ${z.stderr}`);
    mark('zip');

    if (trust === 'production') {
      const { writeRepackBuildReceipt } = await import(new URL('./repack-receipt.mjs', import.meta.url).href);
      await writeRepackBuildReceipt({ app, platform: 'macos', target: TARGET, bakedDir: baked, artifactPath: outZip, env });
    }
    console.log(`macos repack: ${outZip} (${Object.entries(times).map(([k, v]) => `${k}=${v}s`).join(', ')})`);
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
