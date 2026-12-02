// Run from apps/apps on the same runner that will build and seed the native package.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from 'node:crypto';
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reportPublish } from './report-publish.mjs';

const keyId = 'ci';
const channelPattern = /^base-(android|ios|macos|linux)-([1-9][0-9]{0,8})$/;
const exactDefaultCheckInterval = 15 * 60;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const offlineEntry = `import type { Sources } from './app.contract.d.ts';

export const grants = '';
const sources = {} satisfies Sources;

export function answer(source: keyof typeof sources): never {
  throw new Error(\`No app.ts implementation for data source \${source}\`);
}
`;

// Exact's generated native hosts bake a TypeScript module even for a contract with no data sources.
export function ensureAppEntry(dir, manifest) {
  if (manifest.rust?.data !== undefined || manifest.rust?.module?.package || manifest.game ||
    !existsSync(resolve(dir, 'app.contract'))) return false;
  const file = resolve(dir, 'app.ts');
  try {
    writeFileSync(file, offlineEntry, { flag: 'wx' });
    console.log('Generated an offline app.ts for native packaging. Contracts with data sources need an authored app.ts.');
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    // A second planning pass and seeding see the copy from the first pass.
    return lstatSync(file).isFile() && readFileSync(file, 'utf8') === offlineEntry;
  }
}

// Push carries static assets forward. Keep those files (including app icons),
// build hooks, dependencies and native sources in the native signing scope.
const docs = path => /^(?:AGENTS|CLAUDE|README)\.md$/i.test(path);
const content = path => /^(?:[^/]+\.(?:ts|contract)|strings\/[^/]+\.json)$/.test(path);

export function appInputs(env, exactRef, { dir = process.cwd(), generatedEntry = false, platform } = {}) {
  const rows = execFileSync('git', ['ls-tree', '-rz', 'HEAD', '--', '.'], { cwd: dir, env, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  const path = row => row.slice(row.indexOf('\t') + 1);
  const sources = rows.filter(row => !docs(path(row)));
  // A refreshed SDK does not justify replacing the installed APK or Windows zip if the app itself is unchanged.
  const fingerprintInputs = (platform === 'android' || platform === 'windows') ? [sources] : [exactRef, sources];
  if (generatedEntry && !sources.some(row => path(row) === 'app.ts')) {
    fingerprintInputs.push(['app.ts', sha256(offlineEntry)]);
  }
  return {
    native: sources.filter(row => !content(path(row))),
    fingerprint: sha256(JSON.stringify(fingerprintInputs)),
  };
}

export function signerScope(env, platform, nativeInputs) {
  return [env.GITHUB_REPOSITORY, platform, env.CONVEX_ORIGIN, env.CONVEX_SITE_ORIGIN, nativeInputs];
}

export function isGameManifest(manifest) {
  return manifest?.game !== undefined && manifest?.game !== null;
}

export function normalizeGameStore(manifest) {
  const store = manifest?.deploy?.store;
  if (!store || typeof store !== 'object') return false;
  let changed = false;
  for (const [platform, level] of Object.entries(store)) {
    if (level !== '0') {
      store[platform] = '0';
      changed = true;
    }
  }
  return changed;
}

export function releaseDelivery(deploy, platform, publicKey) {
  return {
    activate: 'immediate',
    ...deploy,
    store: { ...deploy?.store, [platform]: 'A' },
    signing: { key: keyId, keys: { [keyId]: publicKey } },
  };
}

export function updateSigner(seed, scope, canonicalBytes) {
  const secret = Buffer.from(seed ?? '', 'base64');
  if (secret.length !== 32 || secret.toString('base64') !== seed) {
    secret.fill(0);
    throw Error('Set EXACT_UPDATE_SEED to a base64-encoded 32-byte key');
  }
  const bytes = Buffer.from(hkdfSync('sha256', secret, JSON.stringify(scope), 'exact-ci-updates-v1', 32));
  secret.fill(0);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes]);
  const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  bytes.fill(0);
  der.fill(0);
  return {
    keyId,
    publicKey: createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
    signBytes: message => sign(null, message, privateKey),
    sign: head => ({ keyId, ed25519: sign(null, canonicalBytes(head), privateKey).toString('base64') }),
  };
}

export function latestChannel(names, platform) {
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' ||
    (name !== 'blobs' && !channelPattern.test(name)))) {
    throw Error('Unexpected listing in the dedicated CI update origin');
  }
  return Math.max(0, ...names.map(name => channelPattern.exec(name)).filter(match => match?.[1] === platform).map(match => Number(match[2])));
}

// A changed stream needs the host baker even on a runner without a shared cache.
export function preparePublisher(env) {
  const toolchain = readFileSync(resolve(env.EXACT, 'rust-toolchain.toml'), 'utf8');
  const pin = /^channel\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"/m.exec(toolchain)?.[1];
  if (!pin) throw Error('Missing pinned Rust toolchain');
  try {
    execFileSync('rustc', [`+${pin}`, '--version'], { env, stdio: 'ignore' });
    execFileSync('cargo', [`+${pin}`, '--version'], { env, stdio: 'ignore' });
  } catch {
    try { execFileSync('rustup', ['toolchain', 'uninstall', pin], { env, stdio: 'ignore' }); } catch {}
    execFileSync('rustup', ['toolchain', 'install', pin, '--profile', 'minimal', '--component', 'rustc', '--component', 'cargo'], { env, stdio: 'inherit' });
  }
  const host = /^host: (\S+)$/m.exec(execFileSync('rustc', [`+${pin}`, '-vV'], { env, encoding: 'utf8' }))?.[1];
  if (!host) throw Error('Cannot determine Rust host target');
  execFileSync('cargo', [`+${pin}`, 'run', '--locked', '--manifest-path',
    resolve(env.EXACT, 'vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml'), '--', '--target', host],
  { env, cwd: env.EXACT, stdio: 'inherit' });
}

export function cachedPublisherTools(env) {
  const root = resolve(env.HOME, '.cache/exact/ota-tools', env.EXACT_REF);
  const tools = { graph: resolve(root, 'exact-bake'), typescript: resolve(root, 'exact-js-bake') };
  try {
    for (const file of Object.values(tools)) accessSync(file, constants.X_OK);
    return tools;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function deliver({ origin, sdk, app, platform, channel, signer, env, fingerprint, seed, beforePublish }) {
  const builds = seed ? sdk.readBuilds(app, env).filter(build =>
    build.trust === 'production' && build.compat.inputs.platform === platform &&
    build.compat.inputs.keys?.[keyId] === signer.publicKey && build.compat.inputs.store?.L === 'A') : [];
  if (seed && builds.length !== 1) throw Error('Expected exactly one matching production build receipt');

  let found;
  try {
    found = await sdk.streams(origin, app, channel, { platforms: [platform], builds });
  } catch (error) {
    if (!String(error.message).includes('the head is missing with authenticated release history')) throw error;
    if (!seed) return 'retry';
    found = await sdk.streams(origin, app, channel, { deploying: true, platforms: [platform], builds });
  }
  if (found.length !== 1 || found[0].platform !== platform ||
      found[0].cohort.compat.inputs.keys?.[keyId] !== signer.publicKey ||
      found[0].cohort.compat.inputs.store?.L !== 'A' ||
      (seed && (found[0].head || found[0].stream.compatibilityId !== builds[0].compat.id)) ||
      (!seed && !found[0].head)) {
    throw Error('Expected one authenticated CI stream or the exact new production receipt');
  }

  if (!found[0].cohort.binaryInputs) throw Error('Update stream lacks signed native input evidence');
  if (!seed) {
    // A shared workflow default can change even when the app's source fingerprint is identical.
    const { bytes } = await sdk.readBinaryInputFile(origin, found[0].cohort);
    const { metadata } = JSON.parse(bytes);
    const deploy = app.manifest.deploy;
    if (metadata.delivery?.activate !== deploy.activate ||
      (metadata.delivery?.checkInterval ?? exactDefaultCheckInterval) !== (deploy.check?.interval ?? exactDefaultCheckInterval)) {
      console.log(platform, 'update requires a new binary for the configured activation and check interval');
      return 'native';
    }
    if (found[0].head.release?.endsWith(`-src-${fingerprint}`)) {
      console.log(platform, 'already serves this source and update policy');
      return 'current';
    }
  }

  if (!seed && env.EXACT_OTA_TOOLS_READY !== '1') return 'tools';

  // Materialize the same generated native workspace used by the build before
  // comparing inputs. Pass a plain view to avoid invoking unrelated getters.
  const candidateApp = Object.create(app, {
    dir: { value: app.dir, enumerable: true },
    workspace: { value: app.workspace, enumerable: true },
  });
  mkdirSync(app.target, { recursive: true });
  const tools = sdk.cachedPublisherTools(env);
  if (!tools) await sdk.preparePublisher(env);
  const [candidate] = await sdk.streamCandidates(candidateApp, origin, found, env, { tools });
  if (candidate.note) throw Error(candidate.note);
  if (candidate.reason && !candidate.needsBinary) throw Error(candidate.reason);
  let incompatible = candidate.needsBinary;
  if (!candidate.reason) {
    const checked = sdk.classifyArtifacts(candidate.build, candidate.row.receipt, { id: keyId, public: signer.publicKey });
    if (!checked.bundle && (!checked.missing.length || checked.missing.some(reason => !checked.needsBinary?.includes(reason)))) {
      throw Error(checked.missing.join('; ') || 'Candidate lacks an admissible bundle');
    }
    // When planning zero-Rust OTAs (EXACT_REPACK_NO_RUST=1) without an authored app Cargo.lock,
    // `app-shells` cannot run offline Cargo lock settlement against the empty ~/.cargo/registry.
    // Every input that determines the generated lockfile (exact/Cargo.lock, shells/Cargo.toml,
    // shells/*/Cargo.toml, and the git native signer scope) is still verified verbatim.
    const pendingInputs = (env.EXACT_REPACK_NO_RUST === '1' && !existsSync(resolve(app.dir, 'Cargo.lock')))
      ? candidate.build.pendingInputs.filter(p => p !== 'app/.exact/shells/Cargo.lock')
      : candidate.build.pendingInputs;
    incompatible = !checked.bundle || pendingInputs.length > 0;
  }
  if (incompatible) {
    const remaining = (env.EXACT_REPACK_NO_RUST === '1' && !existsSync(resolve(app.dir, 'Cargo.lock')))
      ? (candidate.build?.pendingInputs ?? []).filter(p => p !== 'app/.exact/shells/Cargo.lock')
      : (candidate.build?.pendingInputs ?? []);
    const reason = candidate.reason ?? (remaining.join(', ') || 'incompatible update bundle');
    if (seed) throw Error('New production binary rejected its seed bundle: ' + reason);
    console.log(platform, 'update requires native inputs:', reason);
    return 'native';
  }
  await beforePublish?.();
  const result = await sdk.publishStream({
    origin, ...candidate, app, signer,
    release: `${sdk.defaultRelease(env.GITHUB_SHA)}-src-${fingerprint}`,
    snapshot: { id: env.GITHUB_SHA, commit: env.GITHUB_SHA, dirty: false },
    opts: {}, log: console.log,
  });
  if (!['current', 'published'].includes(result.action)) throw Error('Unexpected publisher result');
  console.log(platform, result.action, 'sequence', result.seq);
  return result.action;
}

async function main() {
  const [phase, platform, ...extra] = process.argv.slice(2);
  const isConfigure = phase === 'configure' && extra.length === 1;
  if ((!['plan', 'seed'].includes(phase) || extra.length) && !isConfigure) {
    throw Error('Expected plan|seed <platform> or configure <platform> <channel>');
  }
  if (!['android', 'ios', 'macos', 'linux'].includes(platform)) {
    throw Error('Expected platform android|ios|macos|linux');
  }
  const seed = process.env.EXACT_UPDATE_SEED;
  const publishKey = process.env.DISPOSABL_PUBLISH_KEY;
  delete process.env.DISPOSABL_PUBLISH_KEY;
  delete process.env.EXACT_UPDATE_SEED;
  const env = process.env;
  const { EXACT, EXACT_REF, CONVEX_ORIGIN, CONVEX_SITE_ORIGIN, GITHUB_REPOSITORY, GITHUB_SHA } = env;
  if (!EXACT || !/^[a-f0-9]{40}$/.test(EXACT_REF) || !/^[a-f0-9]{40}$/.test(GITHUB_SHA) ||
      !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY) || !/^wss:\/\/[a-z0-9.-]+$/.test(CONVEX_ORIGIN) ||
      !/^https:\/\/[a-z0-9.-]+$/.test(CONVEX_SITE_ORIGIN)) throw Error('Missing pinned SDK, commit, repository or Convex origins');
  if (execFileSync('git', ['rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim() !== GITHUB_SHA) {
    throw Error('Update source does not match GITHUB_SHA');
  }
  if (phase === 'plan' && platform === 'macos' && env.EXACT_OTA_TOOLS_READY === '1' && env.EXACT_APPLE_COMPAT_READY !== '1') {
    // Compare the same host sources the Linux macOS packager recorded in the binary receipt.
    const compatibility = fileURLToPath(new URL('./apple-linux-compat.py', import.meta.url));
    execFileSync('python3', [compatibility, EXACT, platform], { env, stdio: 'inherit' });
  }
  const manifest = JSON.parse(readFileSync('app.json', 'utf8'));
  if (!/^\d+(?:\.\d+){1,2}$/.test(manifest.version)) throw Error('Set a numeric version in app.json');
  if (isGameManifest(manifest)) {
    if (phase === 'seed') {
      console.log(platform, 'game takes no over-the-air updates; skipping seed');
      return;
    }
    if (normalizeGameStore(manifest)) {
      writeFileSync('app.json', JSON.stringify(manifest, null, 2) + '\n');
    }
    if (env.GITHUB_ENV) {
      appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_GAME_APP=1\n`);
    }
    if (env.GITHUB_OUTPUT) {
      appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
    }
    console.log(platform, 'game builds as a native binary (OTA unsupported)');
    return;
  }
  const inputs = appInputs(env, EXACT_REF, { generatedEntry: ensureAppEntry(process.cwd(), manifest), platform });
  const [appApi, publisher, { openOrigin, appdropOrigin }, { canonicalBytes }] = await Promise.all(
    ['app', 'publisher', 'origin', 'deploy-signing'].map(name => import(resolve(EXACT, 'scripts', name + '.mjs'))));
  const signer = updateSigner(seed, signerScope(env, platform, inputs.native), canonicalBytes);
  manifest.deploy = releaseDelivery(manifest.deploy, platform, signer.publicKey);
  const origin = openOrigin(appdropOrigin(manifest)).useSigner(signer);
  const configure = channel => {
    manifest.deploy.channel = channel;
    manifest.deploy.channels = { [channel]: 'appdrop' };
    return JSON.stringify(manifest, null, 2) + '\n';
  };

  const candidateEnv = { ...env, EXACT_UPDATE_TRUST: 'production', EXACT_VERSION: manifest.version };
  const run = (channel, beforePublish) => {
    // Apple native receipts include this generated Swift file even on a clean SDK checkout.
    const appleBatch = resolve(EXACT, 'kernel/build/apple-batch.mjs');
    if (phase === 'plan' && ['ios', 'macos'].includes(platform) && env.EXACT_OTA_TOOLS_READY === '1' && env.EXACT_APPLE_COMPAT_READY !== '1' && existsSync(appleBatch)) {
      execFileSync(process.execPath, ['--no-env-file', appleBatch], { env: candidateEnv, stdio: 'inherit' });
    }
    execFileSync(process.execPath, ['--no-env-file', 'scripts/locales.mjs'], { env: candidateEnv, stdio: 'inherit' });
    const app = appApi.resolveApp(process.cwd());
    return deliver({ origin, sdk: { ...appApi, ...publisher, preparePublisher, cachedPublisherTools }, app, platform, channel, signer,
      env: candidateEnv, fingerprint: inputs.fingerprint, seed: phase === 'seed', beforePublish });
  };

  if (phase === 'configure') {
    const channel = extra[0];
    if (channelPattern.exec(channel ?? '')?.[1] !== platform) {
      throw Error(`Invalid CI update channel for ${platform}: ${channel}`);
    }
    writeFileSync('app.json', configure(channel));
    if (env.GITHUB_ENV) {
      appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_CHANNEL=${channel}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_UPDATE_GENESIS=1\n`);
    }
    console.log(platform, 'configured native base', channel);
    return;
  }

  if (phase === 'seed') {
    const channel = env.EXACT_UPDATE_CHANNEL;
    if (channelPattern.exec(channel ?? '')?.[1] !== platform || readFileSync('app.json', 'utf8') !== configure(channel)) {
      throw Error('Seed requires the native build’s configured manifest and channel');
    }
    await run(channel);
    return;
  }

  const latest = latestChannel(await origin.list('.exact'), platform);
  let retry = false;
  if (latest) {
    const channel = `base-${platform}-${latest}`;
    writeFileSync('app.json', configure(channel));
    const outcome = await run(channel, async () => {
      appendFileSync(env.GITHUB_OUTPUT, 'mode=update\n');
      await reportPublish(platform, { status: 'updating', mode: 'update', key: publishKey }).catch(error => {
        console.warn('::warning::' + error.message);
      });
    });
    if (outcome === 'tools') {
      appendFileSync(env.GITHUB_OUTPUT, 'tools=true\nnative=false\n');
      return;
    }
    retry = outcome === 'retry';
    if (outcome !== 'native' && !retry) {
      appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=false\n');
      return;
    }
  }

  const channel = `base-${platform}-${retry ? latest : latest + 1}`;
  if (!channelPattern.test(channel)) throw Error('CI update channel number exhausted');
  writeFileSync('app.json', configure(channel));
  appendFileSync(env.GITHUB_ENV, `EXACT_UPDATE_CHANNEL=${channel}\nEXACT_UPDATE_TRUST=production\nEXACT_VERSION=${manifest.version}\nEXACT_UPDATE_GENESIS=1\n`);
  appendFileSync(env.GITHUB_OUTPUT, 'tools=false\nnative=true\nmode=build\n');
  console.log(platform, 'requires a native base', channel);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
