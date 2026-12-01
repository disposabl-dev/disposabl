// Writes Exact's production .build.json receipt after a fast R2 repack so
// `updates.mjs seed <platform>` can seed sequence 0 onto the OTA update stream.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export async function writeRepackBuildReceipt({ app, platform, target, bakedDir, artifactPath, env = process.env }) {
  const EXACT = env.EXACT;
  if (!EXACT) throw new Error('EXACT is required to write repack build receipt');

  const [{ bakeOutput, nativeManifestMetadata }, { appleAssetCatalogInventory, launchImageInventory, nativeResourceInventory }, { swiftPackageInventories }, { appleImplementations }] = await Promise.all([
    import(`${EXACT}/scripts/app.mjs`),
    import(`${EXACT}/host/apple/assets.mjs`),
    import(`${EXACT}/scripts/package-libraries.mjs`),
    import(`${EXACT}/js/bake/src/typescript.mjs`),
  ]);

  const compatBytes = readFileSync(resolve(bakedDir, 'compat.json'));
  const planBytes = readFileSync(resolve(bakedDir, 'app.plan'));
  const graphBytes = readFileSync(resolve(bakedDir, 'artifacts.json'));
  const compat = JSON.parse(compatBytes.toString('utf8'));
  const graph = JSON.parse(graphBytes.toString('utf8'));
  const trust = env.EXACT_UPDATE_TRUST ?? 'development';
  const apple = platform === 'ios' || platform === 'macos';

  const appleAssetCatalogs = apple
    ? appleAssetCatalogInventory({ dir: app.dir, platform, appleIcons: graph.appleIcons ?? [], manifest: { host: app.manifest.host, alternate_icons: app.manifest.alternate_icons } }, platform)
    : [];
  const launchImage = platform === 'ios' ? launchImageInventory(app) : null;
  const nativeResources = apple ? nativeResourceInventory(app, null, platform) : [];

  const inventories = [];
  if (apple) {
    const impls = appleImplementations(app.dir, platform, graph.extensions ?? {}, graph.contractSources ?? []);
    for (const row of swiftPackageInventories(app, impls, platform)) {
      inventories.push({ root: 'app', path: relative(app.dir, row.path) || '.', kind: row.kind, identity: row.identity });
    }
  }

  const files = [];
  const absent = [];
  const recordFile = (relPath) => {
    const abs = resolve(app.dir, relPath);
    if (existsSync(abs)) files.push({ root: 'app', path: relPath, sha256: sha256(readFileSync(abs)) });
    else absent.push({ root: 'app', path: relPath });
  };

  recordFile('.exact/backend-origin');
  for (const entry of appleAssetCatalogs) recordFile(entry.path);
  const picture = platform === 'android' ? app.manifest.host?.android?.launchImage : launchImage;
  for (const src of [picture?.src, picture?.color_scheme_dark?.src]) if (src) recordFile(src);
  for (const file of app.manifest?.env?.length ? ['.env.local', '.env'] : []) recordFile(file);
  for (const dir of apple ? ['modules/apple', `${platform}/modules`, 'data/Cargo.toml'] : [`modules/${platform}`, 'data/Cargo.toml']) {
    if (!existsSync(resolve(app.dir, dir))) absent.push({ root: 'app', path: dir });
  }

  const metadata = {
    ...(appleAssetCatalogs.length ? { appleAssetCatalogs } : {}),
    ...(launchImage ? { launchImage } : {}),
    ...(nativeResources.length ? { nativeResources } : {}),
    ...nativeManifestMetadata(app.manifest, platform, target, env, trust !== 'production'),
    delivery: compat.delivery,
    store: compat.inputs.store,
    keys: compat.inputs.keys,
  };

  const sourceInputs = { version: 1, metadata, files, directories: [], absent, links: [], inventories };
  const receipt = {
    version: 1,
    trust,
    compat,
    graph,
    binary: {
      sha256: sha256(readFileSync(artifactPath)),
      sourceInputs,
    },
  };

  const outDir = bakeOutput(app, env);
  mkdirSync(outDir, { recursive: true });
  const stem = `${platform}-${target}`;
  writeFileSync(resolve(outDir, `${stem}.json`), compatBytes);
  writeFileSync(resolve(outDir, `${stem}.plan`), planBytes);
  writeFileSync(resolve(outDir, `${stem}.artifacts.json`), graphBytes);
  writeFileSync(resolve(outDir, `${stem}.build.json`), JSON.stringify(receipt) + '\n');
}
