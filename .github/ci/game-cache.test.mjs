import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ciDir = resolve(fileURLToPath(new URL('.', import.meta.url)));
const repoRoot = resolve(ciDir, '../..');
const gameCacheSh = join(ciDir, 'game-cache.sh');

test('game-cache.sh is-game detects game manifests accurately', t => {
  const dir = mkdtempSync(join(tmpdir(), 'game-cache-is-game-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const gameManifest = join(dir, 'game.json');
  const nullGameManifest = join(dir, 'null.json');
  const appManifest = join(dir, 'app.json');
  writeFileSync(gameManifest, JSON.stringify({ name: 'Game', game: { audio: true } }));
  writeFileSync(nullGameManifest, JSON.stringify({ name: 'App', game: null }));
  writeFileSync(appManifest, JSON.stringify({ name: 'App' }));

  assert.equal(spawnSync('bash', [gameCacheSh, 'is-game', gameManifest]).status, 0);
  assert.notEqual(spawnSync('bash', [gameCacheSh, 'is-game', nullGameManifest]).status, 0);
  assert.notEqual(spawnSync('bash', [gameCacheSh, 'is-game', appManifest]).status, 0);
  assert.notEqual(spawnSync('bash', [gameCacheSh, 'is-game', join(dir, 'missing.json')]).status, 0);
});

test('game-cache.sh restore extracts matching R2 game cache and skips mismatched refs cleanly', async t => {
  if (spawnSync('zstd', ['--version']).status !== 0) {
    t.skip('zstd not installed on test host');
    return;
  }

  const work = mkdtempSync(join(tmpdir(), 'game-cache-restore-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  // Build a realistic game-web.tar.zst fixture
  const srcHome = join(work, 'src-home');
  mkdirSync(join(srcHome, '.cargo/bin'), { recursive: true });
  mkdirSync(join(srcHome, '.cache/exact-native/cargo/wasm32-unknown-unknown/web'), { recursive: true });
  writeFileSync(join(srcHome, '.cargo/bin/wasm-bindgen'), '#!/bin/sh\necho wasm-bindgen 0.2.130\n', { mode: 0o755 });
  writeFileSync(join(srcHome, '.cache/exact-native/cargo/wasm32-unknown-unknown/web/libexact_game.rlib'), 'rlib-bytes');

  const archivePath = join(work, 'game-web.tar.zst');
  execFileSync('bash', ['-euo', 'pipefail', '-c', 'tar -C "$1" -cf - .cargo .cache | zstd -q -o "$2"', '_', srcHome, archivePath]);
  const archiveBytes = readFileSync(archivePath);
  const exactRef = 'a'.repeat(40);
  const prefix = `versions/game-web/20261203000000-${exactRef.slice(0, 10)}`;

  const server = createServer((req, res) => {
    if (req.url === '/v2/current/game-web.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ slot: 'game-web', version: 'test', ref: exactRef, prefix }));
      return;
    }
    if (req.url === `/v2/${prefix}/game-web.tar.zst`) {
      res.writeHead(200, { 'Content-Type': 'application/zstd' });
      res.end(archiveBytes);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/v2`;

  // 1. Matching EXACT_REF restores archive and writes GITHUB_ENV + GITHUB_PATH
  const destHome = join(work, 'dest-home');
  const ghEnv = join(work, 'gh.env');
  const ghPath = join(work, 'gh.path');
  writeFileSync(ghEnv, '');
  writeFileSync(ghPath, '');
  const ok = await execFileAsync('bash', [gameCacheSh, 'restore', 'web'], {
    env: {
      ...process.env,
      EXACT_R2_BASE_URL: baseUrl,
      EXACT_REF: exactRef,
      GAME_CACHE_DEST_HOME: destHome,
      CARGO_TARGET_DIR: join(destHome, '.cache/exact-native/cargo'),
      GITHUB_ENV: ghEnv,
      GITHUB_PATH: ghPath,
    },
    encoding: 'utf8',
  });
  assert.match(ok.stdout, /Restored R2 game-web game cache/);
  assert.equal(readFileSync(join(destHome, '.cache/exact-native/cargo/wasm32-unknown-unknown/web/libexact_game.rlib'), 'utf8'), 'rlib-bytes');
  assert.equal(existsSync(join(destHome, '.cargo/bin/wasm-bindgen')), true);
  const envOut = readFileSync(ghEnv, 'utf8');
  assert.match(envOut, /CARGO_TARGET_DIR=/);
  assert.match(envOut, /CARGO_BUILD_BUILD_DIR=/);
  assert.match(envOut, /EXACT_GAME_CACHE_READY=1/);
  assert.match(readFileSync(ghPath, 'utf8'), /\.cargo\/bin/);

  // 2. Mismatched EXACT_REF skips gracefully without extracting
  const mismatchHome = join(work, 'mismatch-home');
  const mismatchEnv = join(work, 'mismatch.env');
  writeFileSync(mismatchEnv, '');
  const skipped = await execFileAsync('bash', [gameCacheSh, 'restore', 'web'], {
    env: {
      ...process.env,
      EXACT_R2_BASE_URL: baseUrl,
      EXACT_REF: 'b'.repeat(40),
      GAME_CACHE_DEST_HOME: mismatchHome,
      GITHUB_ENV: mismatchEnv,
    },
    encoding: 'utf8',
  });
  assert.match(skipped.stdout, /does not match EXACT_REF/);
  assert.equal(existsSync(join(mismatchHome, '.cargo/bin/wasm-bindgen')), false);
  assert.equal(readFileSync(mismatchEnv, 'utf8'), '');

  // 3. Missing slot (404) falls back cleanly with exit 0
  const missing = await execFileAsync('bash', [gameCacheSh, 'restore', 'android'], {
    env: {
      ...process.env,
      EXACT_R2_BASE_URL: baseUrl,
      EXACT_REF: exactRef,
      GAME_CACHE_DEST_HOME: join(work, 'missing-home'),
    },
    encoding: 'utf8',
  });
  assert.match(missing.stdout, /No R2 game-android game cache published yet/);
});

test('r2-prune.sh registers all game cache slots so retention never purges them', () => {
  const pruneSrc = readFileSync(join(ciDir, 'r2-prune.sh'), 'utf8');
  const expectedSlots = [
    'game-web',
    'game-android',
    'game-ios',
    'game-macos',
    'game-linux',
    'game-windows',
    'macos-game-cache-ios',
    'macos-game-cache-macos',
  ];
  for (const slot of expectedSlots) {
    assert.ok(pruneSrc.includes(slot), `r2-prune.sh missing KNOWN_SLOTS entry for ${slot}`);
  }
});

test('Boat workspace bootstrap always pulls game-web cache and sets CARGO_BUILD_BUILD_DIR', () => {
  const workspacePath = join(repoRoot, 'packages/backend/convex/agent/actions/workspace.ts');
  if (existsSync(workspacePath)) {
    const workspaceSrc = readFileSync(workspacePath, 'utf8');
    assert.match(workspaceSrc, /current\/game-web\.json/);
    assert.match(workspaceSrc, /game-web\.tar\.zst/);
    assert.match(workspaceSrc, /CARGO_BUILD_BUILD_DIR=/);
  }

  const boatSh = readFileSync(join(ciDir, 'boat.sh'), 'utf8');
  assert.match(boatSh, /CARGO_BUILD_BUILD_DIR=/);
  assert.match(boatSh, /game-cache\.sh" restore web/);
  assert.match(boatSh, /for game_plat in web android ios macos;/);
  assert.match(boatSh, /game-cache\.sh" warm "\$game_plat"/);
  assert.match(boatSh, /machine_type=\$\{BOAT_MACHINE_TYPE:-large\}/);
  assert.match(boatSh, /boat new --from "\$name" --type "\$machine_type"/);
  assert.match(boatSh, /BOAT_FRESH:-0/);
});

test('all modified CI shell scripts pass bash -n syntax validation', () => {
  for (const script of [
    'game-cache.sh',
    'r2-publish.sh',
    'r2-prune.sh',
    'r2-kit.sh',
    'macos-release-cache.sh',
    'deploy-all.sh',
    'deploy-fallback.sh',
    'web.sh',
    'native.sh',
    'boat.sh',
    'boat-devices.sh',
  ]) {
    const res = spawnSync('bash', ['-n', join(ciDir, script)], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${script} failed bash -n: ${res.stderr}`);
  }
});
