// Shared custom Windows SuperBase + iOS helper caching for repos with local Windows packages
// (e.g. Disposabl's @disposabl/desktop-ios-installer).
// Allows `repack-windows.mjs` to repack in ~4 seconds with zero Cargo/xwin/Wine whenever
// only TypeScript/contract/strings/UI changed, while automatically rebuilding & uploading
// a new custom base when EXACT_REF or local Windows Rust package sources change.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

const TARGET = 'x86_64-pc-windows-msvc';
const SIGNING_ENGINE_RELEASE_TAG = 'desktop-signing-engine-v1';
const GENERIC_BASE_RELEASE_TAG = 'exact-windows-repack-base-v1';

export function cacheReleaseTag(appDir) {
  return existsSync(resolve(appDir, 'scripts/signing-engine'))
    ? SIGNING_ENGINE_RELEASE_TAG
    : GENERIC_BASE_RELEASE_TAG;
}

function walkRustFiles(dir, onFile) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) walkRustFiles(full, onFile);
    else if (entry.name.endsWith('.rs')) onFile(full);
  }
}

function extensionNameFromImplements(implementsSpec, fallback) {
  if (typeof implementsSpec !== 'string' || !implementsSpec.trim()) return fallback;
  const spec = implementsSpec.trim();
  const slash = spec.lastIndexOf('/');
  const afterScope = slash >= 0 ? spec.slice(slash + 1) : spec;
  const at = afterScope.indexOf('@');
  const name = (at >= 0 ? afterScope.slice(0, at) : afterScope).trim();
  return name || fallback;
}

export function discoverCustomWindowsPackages(appDir) {
  const pkgsRoot = resolve(appDir, 'packages');
  if (!existsSync(pkgsRoot)) return [];
  const out = [];
  for (const entry of readdirSync(pkgsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const winDir = resolve(pkgsRoot, entry.name, 'windows');
    const manifestPath = resolve(winDir, 'exact.json');
    if (!existsSync(manifestPath)) continue;
    const meta = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!meta?.sources?.rust?.[0] || !meta?.class) continue;
    const root = realpathSync(resolve(winDir, meta.sources.rust[0]));
    const extension = extensionNameFromImplements(meta.implements, entry.name);
    out.push({
      dirName: entry.name,
      extension,
      className: String(meta.class),
      manifestPath,
      root,
    });
  }
  return out;
}

export function customWindowsBaseTag(appDir, exactRef, customPkgs = discoverCustomWindowsPackages(appDir)) {
  if (!exactRef || customPkgs.length === 0) return null;
  const hash = createHash('sha256');
  hash.update('windows-custom-base-v1\0');
  hash.update(String(exactRef));
  hash.update('\0');
  for (const pkg of [...customPkgs].sort((a, b) => a.extension.localeCompare(b.extension))) {
    hash.update(pkg.extension);
    hash.update('\0');
    hash.update(pkg.className);
    hash.update('\0');
    hash.update(readFileSync(pkg.manifestPath));
    hash.update('\0');
    const srcRoot = dirname(pkg.root);
    walkRustFiles(srcRoot, (file) => {
      hash.update(file.slice(srcRoot.length));
      hash.update('\0');
      hash.update(readFileSync(file));
      hash.update('\0');
    });
  }
  const iconPng = resolve(appDir, 'assets/icon.png');
  if (existsSync(iconPng)) {
    hash.update('icon.png\0');
    hash.update(readFileSync(iconPng));
  }
  return `disposabl-windows-repack-base-${hash.digest('hex').slice(0, 12)}.exe.zst`;
}

export function windowsHelperTag(appDir) {
  const helperSrc = resolve(appDir, 'scripts/signing-engine/src/bin/disposabl-ios-helper.rs');
  if (!existsSync(helperSrc)) return null;
  const engineDir = resolve(appDir, 'scripts/signing-engine');
  const hash = createHash('sha256');
  for (const f of ['Cargo.toml', 'Cargo.lock']) {
    const p = resolve(engineDir, f);
    if (existsSync(p)) {
      hash.update(f);
      hash.update(readFileSync(p));
    }
  }
  walkRustFiles(resolve(engineDir, 'src'), (file) => {
    hash.update(file.slice(engineDir.length));
    hash.update(readFileSync(file));
  });
  return `disposabl-ios-helper-windows-x64-${hash.digest('hex').slice(0, 12)}.exe`;
}

export function downloadCachedReleaseAsset(assetName, destPath, env = process.env, releaseTag = SIGNING_ENGINE_RELEASE_TAG) {
  if (!assetName || !env.GH_TOKEN || !env.GITHUB_REPOSITORY) return false;
  const dlDir = mkdtempSync(resolve(tmpdir(), 'win-cache-dl-'));
  try {
    const dl = spawnSync(
      'gh',
      ['release', 'download', releaseTag, '-p', assetName, '-D', dlDir, '-R', env.GITHUB_REPOSITORY, '--clobber'],
      { env, encoding: 'utf8' },
    );
    const downloaded = resolve(dlDir, assetName);
    if (dl.status === 0 && existsSync(downloaded)) {
      copyFileSync(downloaded, destPath);
      return true;
    }
    return false;
  } finally {
    rmSync(dlDir, { recursive: true, force: true });
  }
}

export function downloadCustomWindowsBase(appDir, exactRef, destExePath, env = process.env) {
  const customPkgs = discoverCustomWindowsPackages(appDir);
  const tag = customWindowsBaseTag(appDir, exactRef, customPkgs);
  if (!tag) return null;
  const releaseTag = cacheReleaseTag(appDir);
  const work = mkdtempSync(resolve(tmpdir(), 'win-custom-base-dl-'));
  try {
    const zstPath = resolve(work, tag);
    if (!downloadCachedReleaseAsset(tag, zstPath, env, releaseTag)) return null;
    const dec = spawnSync('zstd', ['-dc', zstPath, '-o', destExePath], { env, encoding: 'utf8' });
    if (dec.status !== 0 || !existsSync(destExePath)) return null;
    return { tag, extensions: customPkgs.map((p) => p.extension) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function getReleaseAssets(releaseTag, env = process.env) {
  const r = spawnSync(
    'gh',
    ['release', 'view', releaseTag, '-R', env.GITHUB_REPOSITORY, '--json', 'assets'],
    { env, encoding: 'utf8' },
  );
  if (r.status !== 0) return null;
  try {
    const parsed = JSON.parse(r.stdout);
    return Array.isArray(parsed.assets) ? parsed.assets : [];
  } catch {
    return [];
  }
}

function ensureCacheRelease(releaseTag, env = process.env) {
  const existing = getReleaseAssets(releaseTag, env);
  if (existing !== null) return existing;
  const create = spawnSync(
    'gh',
    [
      'release', 'create', releaseTag,
      '-R', env.GITHUB_REPOSITORY,
      '--title', 'Exact Windows Custom Repack Base Cache',
      '--notes', 'Automated cache of custom Windows EXACT_REPACK_V1 base executables for fast CI repacking.',
      '--prerelease',
      '--latest=false',
    ],
    { env, encoding: 'utf8' },
  );
  if (create.status !== 0) {
    throw new Error(`gh release create ${releaseTag} failed: ${create.stderr}`);
  }
  return [];
}

function pruneOldCustomBases(releaseTag, keepAssetName, env = process.env) {
  const assets = getReleaseAssets(releaseTag, env);
  if (!assets) return;
  const bases = assets
    .filter((a) => typeof a?.name === 'string' && /^disposabl-windows-repack-base-[a-f0-9]+\.exe\.zst$/.test(a.name))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  const keep = new Set([keepAssetName, ...bases.slice(0, 2).map((a) => a.name)]);
  for (const asset of bases) {
    if (keep.has(asset.name)) continue;
    spawnSync('gh', ['release', 'delete-asset', releaseTag, asset.name, '-R', env.GITHUB_REPOSITORY, '--yes'], { env, encoding: 'utf8' });
  }
}

const SUPERBASE_MAIN_HEAD = `#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::io::{Read, Seek, SeekFrom};
use std::sync::OnceLock;

const MAGIC: &[u8; 16] = b"EXACT_REPACK_V1\\0";

struct Payload {
    plan: Vec<u8>,
    compat: String,
    hbc: Vec<u8>,
    app_id: String,
    title: String,
    worker: bool,
    window: [f32; 4],
    keep_running: bool,
    surfaces: Vec<(String, usize)>,
    grants: String,
}

static PAYLOAD: OnceLock<Payload> = OnceLock::new();

fn read_u64(buf: &[u8]) -> u64 {
    u64::from_le_bytes(buf.try_into().expect("u64"))
}

fn load_payload() -> Payload {
    let exe = std::env::current_exe().expect("current_exe");
    let mut f = std::fs::File::open(&exe).expect("open executable");
    let total = f.metadata().expect("exe metadata").len();
    assert!(total >= 48, "exact repack: missing trailer");
    f.seek(SeekFrom::End(-48)).expect("seek footer");
    let mut footer = [0u8; 48];
    f.read_exact(&mut footer).expect("read footer");
    assert_eq!(&footer[32..48], MAGIC, "exact repack: invalid trailer magic");
    let plan_len = read_u64(&footer[0..8]);
    let compat_len = read_u64(&footer[8..16]);
    let hbc_len = read_u64(&footer[16..24]);
    let meta_len = read_u64(&footer[24..32]);
    let payload_len = plan_len + compat_len + hbc_len + meta_len;
    assert!(total >= payload_len + 48, "exact repack: truncated payload");
    f.seek(SeekFrom::Start(total - 48 - payload_len)).expect("seek payload");
    let mut plan = vec![0u8; plan_len as usize];
    let mut compat_bytes = vec![0u8; compat_len as usize];
    let mut hbc = vec![0u8; hbc_len as usize];
    let mut meta_bytes = vec![0u8; meta_len as usize];
    f.read_exact(&mut plan).expect("read plan");
    f.read_exact(&mut compat_bytes).expect("read compat");
    f.read_exact(&mut hbc).expect("read hbc");
    f.read_exact(&mut meta_bytes).expect("read meta");
    let compat = String::from_utf8(compat_bytes).expect("compat utf8");
    let meta = String::from_utf8(meta_bytes).expect("meta utf8");
    let mut lines = meta.splitn(6, '\\n');
    let app_id = lines.next().unwrap_or("app").to_owned();
    let title = lines.next().unwrap_or(&app_id).to_owned();
    let worker = lines.next().unwrap_or("0") == "1";
    let win_parts: Vec<&str> = lines.next().unwrap_or("1280,720,0,0,0").split(',').collect();
    let window = [
        win_parts.first().and_then(|s| s.parse().ok()).unwrap_or(1280.0),
        win_parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(720.0),
        win_parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(0.0),
        win_parts.get(3).and_then(|s| s.parse().ok()).unwrap_or(0.0),
    ];
    let keep_running = win_parts.get(4).copied().unwrap_or("0") == "1";
    let surfaces = lines
        .next()
        .unwrap_or("")
        .split(',')
        .filter(|s| !s.is_empty())
        .filter_map(|item| {
            let (name, arity) = item.rsplit_once(':')?;
            Some((name.to_owned(), arity.parse::<usize>().ok()?))
        })
        .collect();
    let grants = lines.next().unwrap_or("").to_owned();
    Payload { plan, compat, hbc, app_id, title, worker, window, keep_running, surfaces, grants }
}

type ExactEmbeddedData = exact_js::Placed<exact_js::Module>;

fn embedded_data() -> ExactEmbeddedData {
    let p = PAYLOAD.get().expect("payload loaded");
    let placement = if p.worker {
        exact_logic::exact_runner::Placement::Worker
    } else {
        exact_logic::exact_runner::Placement::Main
    };
    let surface_refs: Vec<(&str, usize)> = p.surfaces.iter().map(|(n, a)| (n.as_str(), *a)).collect();
    exact_js::Module::new(p.hbc.clone(), p.app_id.as_str(), p.grants.as_str())
        .with_canvas_surfaces(surface_refs.as_slice())
        .placed(placement)
}

exact_logic::configured!(AppData, ExactEmbeddedData, || {
    ibex2_sqlite::link();
    let p = PAYLOAD.get().expect("payload loaded");
    exact_logic::Swappable::off(embedded_data()).named(&p.app_id)
});
`;

const SUPERBASE_MAIN_TAIL = `
fn main() {
    let p = PAYLOAD.get().or_else(|| Some(PAYLOAD.get_or_init(load_payload))).expect("payload");
    let composed = exact_painted::Composed { packages: exact_packages(), hatches: None };
    let win = exact_windows::Window {
        width: p.window[0],
        height: p.window[1],
        min_width: p.window[2],
        min_height: p.window[3],
        keep_running: p.keep_running,
    };
    std::process::exit(exact_windows::run_baked::<AppData, false>(
        &p.title,
        win,
        &p.plan,
        &p.compat,
        composed,
        exact_windows::Services::default(),
    ));
}
`;

export async function buildAndUploadCustomWindowsBase({ appDir, exactDir, exactRef, iconRes, peImports, env = process.env }) {
  if (!exactRef || !env.GH_TOKEN || !env.GITHUB_REPOSITORY || env.GITHUB_EVENT_NAME !== 'push') return false;
  const customPkgs = discoverCustomWindowsPackages(appDir);
  if (customPkgs.length === 0) return false;
  const tag = customWindowsBaseTag(appDir, exactRef, customPkgs);
  if (!tag) return false;

  const releaseTag = cacheReleaseTag(appDir);
  const existingAssets = getReleaseAssets(releaseTag, env);
  if (existingAssets?.some((a) => a?.name === tag)) {
    console.error(`Custom Windows repack base ${tag} already cached on ${releaseTag}`);
    return true;
  }

  const work = mkdtempSync(resolve(tmpdir(), 'exact-custom-win-base-'));
  try {
    const sbDir = resolve(work, 'superbase-windows');
    mkdirSync(resolve(sbDir, 'src'), { recursive: true });
    const exactLock = resolve(exactDir, 'Cargo.lock');
    if (existsSync(exactLock)) copyFileSync(exactLock, resolve(sbDir, 'Cargo.lock'));

    const exactToml = readFileSync(resolve(exactDir, 'Cargo.toml'), 'utf8');
    const patchStart = exactToml.search(/^\[patch\.crates-io\]\s*$/m);
    let patchBlock = '';
    if (patchStart >= 0) {
      const rest = exactToml.slice(patchStart);
      const nextSection = rest.slice(1).search(/^\[/m);
      const rawBlock = nextSection >= 0 ? rest.slice(0, nextSection + 1) : rest;
      patchBlock = rawBlock.replace(/path\s*=\s*"([^"]+)"/g, (_m, rel) => `path = "${resolve(exactDir, rel)}"`).trim();
    }

    const cargoToml = `[workspace]

[package]
name = "exact-custom-superbase-windows"
version = "0.1.0"
edition = "2021"
build = "build.rs"

[[bin]]
name = "CustomBase-windows"
path = "src/main.rs"

[dependencies]
ibex2-sqlite = { path = "${resolve(exactDir, 'vendor/ibex/crates/ibex2-sqlite')}" }
exact-logic = { path = "${resolve(exactDir, 'logic')}" }
exact-windows = { path = "${resolve(exactDir, 'host/windows')}" }
exact-painted = { path = "${resolve(exactDir, 'host/painted')}" }
exact-js = { path = "${resolve(exactDir, 'js')}" }

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
strip = true
panic = "abort"

[profile.release.build-override]
strip = false

${patchBlock}
`;
    writeFileSync(resolve(sbDir, 'Cargo.toml'), cargoToml);

    writeFileSync(
      resolve(sbDir, 'build.rs'),
      `fn main() {\n    println!("cargo:rerun-if-env-changed=EXACT_WINDOWS_ICON_RES");\n    if let Ok(res) = std::env::var("EXACT_WINDOWS_ICON_RES") {\n        if !res.is_empty() {\n            println!("cargo:rustc-link-arg-bins={res}");\n        }\n    }\n}\n`,
    );

    const seen = new Set();
    let pkgsRs = '\n';
    let entriesRs = '';
    const exactPkgsDir = resolve(exactDir, 'packages');
    if (existsSync(exactPkgsDir)) {
      for (const name of readdirSync(exactPkgsDir).sort()) {
        const f = resolve(exactPkgsDir, name, 'windows', 'exact.json');
        if (!existsSync(f)) continue;
        const meta = JSON.parse(readFileSync(f, 'utf8'));
        if (!meta?.sources?.rust?.[0] || !meta?.class) continue;
        const root = realpathSync(resolve(exactPkgsDir, name, 'windows', meta.sources.rust[0]));
        const modName = 'exact_package_' + name.replace(/[^a-zA-Z0-9]/g, '_');
        pkgsRs += `#[path = ${JSON.stringify(root)}]\n#[allow(dead_code, missing_docs, unused_imports, clippy::all)]\nmod ${modName};\n`;
        entriesRs += `        exact_painted::package::Entry::of::<${modName}::${meta.class}>(${JSON.stringify(name)}),\n`;
        seen.add(name);
      }
    }
    for (const pkg of customPkgs) {
      if (seen.has(pkg.extension)) continue;
      const modName = 'custom_package_' + pkg.extension.replace(/[^a-zA-Z0-9]/g, '_');
      pkgsRs += `#[path = ${JSON.stringify(pkg.root)}]\n#[allow(dead_code, missing_docs, unused_imports, clippy::all)]\nmod ${modName};\n`;
      entriesRs += `        exact_painted::package::Entry::of::<${modName}::${pkg.className}>(${JSON.stringify(pkg.extension)}),\n`;
      seen.add(pkg.extension);
    }
    pkgsRs += `fn exact_packages() -> Vec<exact_painted::package::Entry> {\n    vec![\n${entriesRs}    ]\n}\n`;
    writeFileSync(resolve(sbDir, 'src/main.rs'), SUPERBASE_MAIN_HEAD + pkgsRs + SUPERBASE_MAIN_TAIL);

    const pin = Bun.TOML.parse(await Bun.file(resolve(exactDir, 'rust-toolchain.toml')).text()).toolchain.channel;
    const targetDir = env.CARGO_TARGET_DIR || resolve(sbDir, 'target');
    const buildEnv = {
      ...env,
      CARGO_TARGET_DIR: targetDir,
      HERMES_LEAN_SYS_OFFLINE: '1',
      ...(iconRes ? { EXACT_WINDOWS_ICON_RES: iconRes } : {}),
    };
    console.error(`Building custom Windows repack base ${tag} (${customPkgs.map((p) => p.extension).join(', ')})...`);
    const built = spawnSync(
      'cargo',
      [`+${pin}`, 'build', '--release', '--manifest-path', resolve(sbDir, 'Cargo.toml'), '--target', TARGET],
      { cwd: sbDir, env: buildEnv, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
    );
    if (built.status !== 0) {
      throw new Error(`cargo build for custom Windows repack base failed (exit ${built.status})`);
    }

    const builtExe = resolve(targetDir, TARGET, 'release', 'CustomBase-windows.exe');
    if (!existsSync(builtExe)) throw new Error(`Missing built custom base executable at ${builtExe}`);
    const bytes = readFileSync(builtExe);
    if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
      throw new Error('Custom Windows base missing MZ header');
    }
    const peOff = bytes.readUInt32LE(0x3c);
    if (bytes.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') {
      throw new Error('Custom Windows base missing PE header');
    }
    if (typeof peImports === 'function' && peImports(bytes) === null) {
      throw new Error('Custom Windows base failed PE import verification');
    }

    const zstOut = resolve(work, tag);
    const comp = spawnSync('zstd', ['-T0', '-3', '-f', builtExe, '-o', zstOut], { env, encoding: 'utf8' });
    if (comp.status !== 0 || !existsSync(zstOut)) {
      throw new Error(`zstd compression failed: ${comp.stderr}`);
    }

    ensureCacheRelease(releaseTag, env);
    const up = spawnSync(
      'gh',
      ['release', 'upload', releaseTag, zstOut, '-R', env.GITHUB_REPOSITORY, '--clobber'],
      { env, encoding: 'utf8' },
    );
    if (up.status !== 0) {
      throw new Error(`gh release upload failed: ${up.stderr}`);
    }
    pruneOldCustomBases(releaseTag, tag, env);
    console.error(`Uploaded custom Windows repack base ${tag} to ${releaseTag}`);
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
