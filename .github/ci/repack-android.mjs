#!/usr/bin/env bun
// Fast zero-Cargo, zero-Gradle Android APK repack for standard Exact TypeScript apps.
// Exits with code 3 ("repack refused: ...") when an app requires custom native/Kotlin/Gradle compilation
// so the caller can seamlessly fall back to a full build.
//
// Usage:
//   bun .github/ci/repack-android.mjs --base <base.apk> --base-manifest <AndroidManifest.xml> \
//     --bake-bin <exact-js-bake> --out <out.apk> [--abis arm64-v8a] [--keystore <p12> --ks-pass <pass> --ks-alias <alias>] <app-dir>

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const { resolveApp, gpuModules } = await import(`${EXACT}/scripts/app.mjs`);
const { ANDROID_ABIS, androidSdk, androidToolchainEnv, stageAndroidBake } = await import(`${EXACT}/scripts/android-abi.mjs`);

const args = process.argv.slice(2);
const at = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
const valueFlags = new Set(['--base', '--base-manifest', '--bake-bin', '--out', '--abis', '--keystore', '--ks-pass', '--ks-alias', '--build-tools', '--platform-jar', '--version-code']);
const appArg = args.find((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1]));

const baseApk = at('--base') && resolve(at('--base'));
const baseManifest = at('--base-manifest') && resolve(at('--base-manifest'));
const bakeBin = at('--bake-bin') ? resolve(at('--bake-bin')) : (process.env.EXACT_BAKE_TOOL && resolve(process.env.EXACT_BAKE_TOOL));
const outApk = at('--out') && resolve(at('--out'));
const abis = (at('--abis') ?? 'arm64-v8a').split(',').filter(Boolean);
const keystore = at('--keystore') ? resolve(at('--keystore')) : (process.env.EXACT_KEYSTORE && resolve(process.env.EXACT_KEYSTORE));
const ksPass = at('--ks-pass') ?? process.env.EXACT_KEYSTORE_PASSWORD ?? '';
const ksAlias = at('--ks-alias') ?? process.env.EXACT_KEY_ALIAS ?? 'android';
const versionCode = at('--version-code') ?? process.env.EXACT_BUILD_NUMBER ?? '1';

if (!baseApk || !baseManifest || !bakeBin || !outApk || !appArg) {
  throw new Error('usage: repack-android.mjs --base <apk> --base-manifest <xml> --bake-bin <bin> --out <apk> [--abis arm64-v8a] <app-dir>');
}

function highestDir(parent, filter = () => true) {
  if (!existsSync(parent)) return null;
  const entries = readdirSync(parent).filter(filter).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return entries.length ? resolve(parent, entries.at(-1)) : null;
}

const sdkRoot = androidSdk(process.env);
const buildTools = at('--build-tools') ? resolve(at('--build-tools')) : highestDir(resolve(sdkRoot, 'build-tools'), (v) => /^\d+\.\d+\.\d+$/.test(v));
const platformDir = at('--platform-jar') ? null : highestDir(resolve(sdkRoot, 'platforms'), (v) => /^android-\d/.test(v) && existsSync(resolve(sdkRoot, 'platforms', v, 'android.jar')));
const platformJar = at('--platform-jar') ? resolve(at('--platform-jar')) : (platformDir && resolve(platformDir, 'android.jar'));

if (!buildTools || !existsSync(resolve(buildTools, 'aapt2'))) throw new Error(`Missing Android build-tools (aapt2) under ${sdkRoot}`);
if (!platformJar || !existsSync(platformJar)) throw new Error(`Missing android.jar under ${sdkRoot}/platforms`);

async function main() {
  const t0 = Date.now(), times = {}, mark = (k) => { times[k] = ((Date.now() - t0) / 1000).toFixed(2); };
  const app = resolveApp(resolve(appArg));

  // Refusal checks: anything needing custom Rust, Kotlin, Maven, GPU, or Android widgets falls back cleanly (exit 3)
  if (app.manifest.game) refuse('a game builds in full');
  if (app.hasGpu || gpuModules(app.manifest).length) refuse('GPU crates require a full Android build');
  if (existsSync(resolve(app.dir, 'data/Cargo.toml'))) refuse('a Rust data crate requires a full Android build');
  if (existsSync(resolve(app.dir, 'modules/android'))) refuse('custom app Kotlin modules require a full Gradle build');
  if (app.manifest?.host?.android?.maven?.length) refuse('custom Maven dependencies require a full Gradle build');
  if (app.manifest?.widgets?.some((w) => !w.family || String(w.family).startsWith('system'))) refuse('Android home-screen widgets require a full Gradle build');
  if (app.manifest?.share_target) refuse('Android share_target activity requires a full Gradle build');

  // Run before_build hooks if declared (e.g., scripts/locales.mjs), unless already run upfront by deploy-all.sh
  if (process.env.EXACT_SKIP_BEFORE_BUILD !== '1' && Array.isArray(app.manifest?.before_build) && app.manifest.before_build.length) {
    const [cmd, ...cmdArgs] = app.manifest.before_build;
    const hook = spawnSync(cmd, cmdArgs, { cwd: app.dir, env: process.env, encoding: 'utf8' });
    if (hook.status !== 0) throw new Error(`before_build failed: ${hook.stderr || hook.stdout}`);
  }

  const pkgId = app.manifest?.host?.android?.id ?? app.id;
  const appName = app.displayName;
  const work = mkdtempSync(resolve(tmpdir(), 'exact-android-repack-'));

  try {
    // 1. Standalone bake via prebuilt exact-js-bake (ZERO Cargo!)
    const bakeOut = resolve(work, 'baked');
    mkdirSync(bakeOut, { recursive: true });
    const primaryTriple = ANDROID_ABIS[abis[0]];
    const bakeEnv = {
      ...process.env,
      EXACT_UPDATE_TRUST: process.env.EXACT_UPDATE_TRUST ?? 'development',
      EXACT_ANDROID_BAKE_LIBRARY: 'libexactbaked.so',
    };
    const b = spawnSync(bakeBin, [app.dir, '--cargo', 'linux', primaryTriple, bakeOut], {
      cwd: EXACT, env: bakeEnv, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    if (b.status !== 0) throw new Error(`exact-js-bake failed:\n${b.stderr}\n${b.stdout}`);
    mark('bake');

    // Check if the app uses native Android @exact/* extensions not pre-compiled in the universal base APK
    const baseExtPath = resolve(dirname(baseApk), 'android-base-extensions.json');
    const baseExts = existsSync(baseExtPath) ? new Set(JSON.parse(readFileSync(baseExtPath, 'utf8'))) : new Set();
    const artifactsPath = resolve(bakeOut, 'artifacts.json');
    const usedAndroidExts = new Set();
    if (existsSync(artifactsPath)) {
      const artifacts = JSON.parse(readFileSync(artifactsPath, 'utf8'));
      const exts = artifacts.extensions ?? {};
      if (Object.keys(exts).length > 0) {
        const { androidImplementations } = await import(`${EXACT}/js/bake/src/typescript.mjs`);
        const bound = androidImplementations(app.dir, exts);
        for (const x of bound) usedAndroidExts.add(x.extension);
        const unsupported = bound.filter((x) => !baseExts.has(x.extension));
        if (unsupported.length > 0) {
          refuse(`native Android extensions (${unsupported.map((x) => x.extension).join(', ')}) are not in the universal base; falling back to full Gradle build`);
        }
      }
    }

    // 2. Unpack base APK (reusing precompiled classes*.dex, generic libexactcanvas.so, libexact_sound.so, res/)
    const apkDir = resolve(work, 'apk');
    const u = spawnSync('unzip', ['-q', '-o', baseApk, '-d', apkDir], { encoding: 'utf8' });
    if (u.status !== 0) throw new Error(`unzip base APK failed: ${u.stderr}`);
    // Strip only APK v1 signature files from META-INF, preserving META-INF/services/* (required by kotlinx-coroutines-android!)
    const metaInf = resolve(apkDir, 'META-INF');
    if (existsSync(metaInf)) {
      for (const f of readdirSync(metaInf)) {
        if (/^(MANIFEST\.MF|.*\.(SF|RSA|DSA|EC))$/i.test(f)) rmSync(resolve(metaInf, f), { force: true });
      }
    }
    rmSync(resolve(apkDir, 'assets/app'), { recursive: true, force: true });

    const jniDir = resolve(apkDir, 'lib');
    // Prune heavy optional MLKit native .so libs when this app doesn't use those extensions (keeps APKs ~45MB lean!)
    const optionalJniByExt = [
      ['barcode-detection', ['libbarhopper_v3.so']],
      ['face-detection', ['libface_detector_v2_jni.so']],
      ['text-detection', ['libmlkit_google_ocr_pipeline.so']],
      ['translation', ['libtranslate_jni.so', 'liblanguage_id_l2c_jni.so']],
    ];
    if (existsSync(jniDir)) {
      for (const abi of readdirSync(jniDir)) {
        if (!abis.includes(abi)) {
          rmSync(resolve(jniDir, abi), { recursive: true, force: true });
          continue;
        }
        for (const [ext, libs] of optionalJniByExt) {
          if (!usedAndroidExts.has(ext)) {
            for (const so of libs) rmSync(resolve(jniDir, abi, so), { force: true });
          }
        }
      }
    }

    // 3. Link fresh app-specific libexactbaked.so (~0.05s via NDK clang!)
    for (const abi of abis) {
      const triple = ANDROID_ABIS[abi];
      const toolchain = androidToolchainEnv(process.env, process.platform, 28, triple);
      const abiDir = resolve(jniDir, abi);
      mkdirSync(abiDir, { recursive: true });
      stageAndroidBake(bakeOut, abiDir, toolchain, triple, [], 'libexactbaked.so');
    }

    // Copy app's static assets
    if (existsSync(resolve(app.dir, 'assets'))) {
      mkdirSync(resolve(apkDir, 'assets/app'), { recursive: true });
      cpSync(resolve(app.dir, 'assets'), resolve(apkDir, 'assets/app/assets'), { recursive: true });
    }
    mark('elf_copy');

    // 4. Recompile AndroidManifest.xml with app's applicationId, displayName, permissions & OAuth callbacks
    const compat = JSON.parse(readFileSync(resolve(bakeOut, 'compat.json'), 'utf8'));
    const extraPerms = [...new Set([
      ...(compat.reach?.android ?? []),
      ...(existsSync(resolve(bakeOut, 'permissions.txt')) ? readFileSync(resolve(bakeOut, 'permissions.txt'), 'utf8').split('\n').filter(Boolean) : []),
      ...(app.manifest?.host?.android?.permissions ?? []),
    ])];

    let xml = readFileSync(baseManifest, 'utf8');
    const basePkgMatch = /package="([^"]+)"/.exec(xml);
    const basePkg = basePkgMatch?.[1] ?? 'dev.disposabl.templatebase';
    // Keep package="<basePkg>" in source XML so @drawable/@mipmap/@style/@xml resolve from -I baseApk;
    // rewrite authorities/permissions referencing basePkg and let aapt2 --rename-manifest-package set applicationId!
    // Strip SuperBase's optional <uses-permission> tags (keep INTERNET & ACCESS_NETWORK_STATE) so every app
    // declares ONLY the exact permissions it actually reaches!
    const keepBasePerms = new Set(['android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE']);
    xml = xml.replace(/^[ \t]*<uses-permission(?:-sdk-23)?\b[^>]*android:name="([^"]+)"[^>]*\/>\r?\n?/gm, (line, name) =>
      keepBasePerms.has(name) || name.endsWith('.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION') ? line : '',
    );
    const versionName = app.manifest.version ?? process.env.EXACT_VERSION ?? '1.0.0';
    xml = xml.replaceAll(`${basePkg}.`, `${pkgId}.`);
    xml = xml.replace(/android:label="[^"]*"/, `android:label="${appName.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`);
    xml = xml.replace(/\bandroid:versionCode="[^"]*"/, `android:versionCode="${String(versionCode)}"`);
    xml = xml.replace(/\bandroid:versionName="[^"]*"/, `android:versionName="${String(versionName).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`);
    for (const perm of extraPerms) {
      if (!xml.includes(`android:name="${perm}"`)) {
        xml = xml.replace('<application', `    <uses-permission android:name="${perm}" />\n    <application`);
      }
    }
    // Add custom-scheme auth callback intent-filters if declared
    const callbacks = (compat.reach?.auth?.callbacks ?? []).filter((cb) => !cb.startsWith('https://') && !cb.startsWith('http://'));
    if (callbacks.length) {
      const filters = callbacks.map((cb) => {
        const u2 = new URL(cb);
        const scheme = u2.protocol.replace(/:$/, '');
        const host = u2.hostname ? ` android:host="${u2.hostname}"` : '';
        const path = u2.pathname && u2.pathname !== '/' ? ` android:path="${u2.pathname}"` : '';
        return `        <intent-filter><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="${scheme}"${host}${path}/></intent-filter>`;
      }).join('\n');
      xml = xml.replace('</activity>', `${filters}\n        </activity>`);
    }

    const manPath = resolve(work, 'AndroidManifest.xml');
    writeFileSync(manPath, xml);

    const stubApk = resolve(work, 'manifest-only.apk');
    const link = spawnSync(resolve(buildTools, 'aapt2'), [
      'link', '-I', platformJar, '-I', baseApk,
      '--manifest', manPath,
      '--rename-manifest-package', pkgId,
      '--version-code', String(versionCode),
      '--version-name', String(versionName),
      '--auto-add-overlay',
      '-o', stubApk,
    ], { encoding: 'utf8' });
    if (link.status !== 0) throw new Error(`aapt2 link failed:\n${link.stderr}\n${link.stdout}`);
    const ex = spawnSync('unzip', ['-q', '-o', stubApk, 'AndroidManifest.xml', '-d', apkDir], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`extract manifest failed: ${ex.stderr}`);
    mark('manifest');

    // 5. Zip with UNCOMPRESSED (-0) .so and resources.arsc (required for Android 15+/16 KB alignment)
    const unaligned = resolve(work, 'unaligned.apk');
    const stored = [];
    if (existsSync(resolve(apkDir, 'resources.arsc'))) stored.push('resources.arsc');
    for (const abi of abis) {
      for (const so of readdirSync(resolve(apkDir, 'lib', abi))) stored.push(`lib/${abi}/${so}`);
    }
    const z0 = spawnSync('zip', ['-q', '-0', unaligned, ...stored], { cwd: apkDir, encoding: 'utf8' });
    if (z0.status !== 0) throw new Error(`zip -0 failed: ${z0.stderr}`);
    const z1 = spawnSync('zip', ['-q', '-1', '-r', unaligned, '.', '-x', 'resources.arsc', '-x', 'lib/*'], { cwd: apkDir, encoding: 'utf8' });
    if (z1.status !== 0) throw new Error(`zip -1 failed: ${z1.stderr}`);
    mark('zip');

    // 6. 16 KB page-aligned zipalign + apksigner sign & verify
    const aligned = resolve(work, 'aligned.apk');
    const za = spawnSync(resolve(buildTools, 'zipalign'), ['-P', '16', '-f', '4', unaligned, aligned], { encoding: 'utf8' });
    if (za.status !== 0) throw new Error(`zipalign failed: ${za.stderr}`);

    let signKs = keystore, signPass = ksPass, signAlias = ksAlias;
    if (!signKs) {
      // Ephemeral debug keystore for local/unsigned testing when no production keystore is provided
      signKs = resolve(work, 'ephemeral.p12');
      signPass = 'android';
      signAlias = 'android';
      const kt = spawnSync('keytool', [
        '-genkeypair', '-noprompt', '-storetype', 'PKCS12', '-keystore', signKs,
        '-storepass', signPass, '-keypass', signPass, '-alias', signAlias,
        '-keyalg', 'RSA', '-keysize', '2048', '-dname', 'CN=Disposabl', '-validity', '365',
      ], { encoding: 'utf8' });
      if (kt.status !== 0) throw new Error(`keytool failed: ${kt.stderr}`);
    }

    mkdirSync(dirname(outApk), { recursive: true });
    const sign = spawnSync(resolve(buildTools, 'apksigner'), [
      'sign', '--ks', signKs, '--ks-pass', `pass:${signPass}`, '--ks-key-alias', signAlias,
      '--out', outApk, aligned,
    ], { encoding: 'utf8' });
    if (sign.status !== 0) throw new Error(`apksigner sign failed: ${sign.stderr}`);
    const ver = spawnSync(resolve(buildTools, 'apksigner'), ['verify', outApk], { encoding: 'utf8' });
    if (ver.status !== 0) throw new Error(`apksigner verify failed: ${ver.stderr}`);
    mark('align_sign');

    if (bakeEnv.EXACT_UPDATE_TRUST === 'production') {
      const { writeRepackBuildReceipt } = await import(new URL('./repack-receipt.mjs', import.meta.url).href);
      await writeRepackBuildReceipt({ app, platform: 'android', target: primaryTriple, bakedDir: bakeOut, artifactPath: outApk, env: bakeEnv });
    }
    console.log(`android repack: ${outApk} (${Object.entries(times).map(([k, v]) => `${k}=${v}s`).join(', ')})`);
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
