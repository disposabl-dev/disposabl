import { $ } from "bun";
import { join } from "node:path";

// static-hosting replaces the entire manifest. Stage existing storage references
// alongside the signed files, then switch all paths in a single mutation.
async function run(name: string, args = {}) {
  const output = await $`bunx convex run --component otaHosting lib:${name} ${JSON.stringify(args)}`.text();
  return JSON.parse(output.trim() || "null"); // Convex prints nothing for null.
}

const { siteUrl } = await run("getUrls");
if (siteUrl.replace(/\/$/, "") !== process.env.CONVEX_SITE_URL?.replace(/\/$/, "") + "/ota") {
  throw new Error("The OTA host does not match the production site.");
}

const dist = process.argv[2];
const files = [...new Bun.Glob("**/*").scanSync({ cwd: dist, dot: true })];
const fileSet = new Set(files);
const project = await Bun.file(new URL("../../../disposabl.json", import.meta.url)).json();
const key = await crypto.subtle.importKey(
  "raw", Buffer.from(process.env.ONE_UPDATES_PUBLIC_KEY!, "base64"), "Ed25519", false, ["verify"],
);
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("base64url");
const replace = new Set<string>();
for (const file of files) {
  const match = file.match(/^(ios|android)\/([^/]+)\/manifest\.json$/);
  if (!match) continue;
  const scope = `${match[1]}/${match[2]}`;
  const bytes = await Bun.file(join(dist, file)).bytes();
  const signature = await Bun.file(join(dist, scope, "assets", hash(bytes) + ".sig")).bytes();
  const manifest = JSON.parse(Buffer.from(bytes).toString());
  const verified = await crypto.subtle.verify("Ed25519", key, signature, bytes);
  if (!verified || manifest.runtimeVersion !== match[2] || manifest.format !== `one-${match[1]}-source-v1`) {
    throw new Error(`Invalid OTA release for ${scope}`);
  }
  const appId = match[1] === "android" ? manifest.applicationId : manifest.bundleIdentifier;
  const expectedAppId = match[1] === "android" ? (project.androidId ?? project.id) : project.id;
  if (!appId || appId !== expectedAppId) throw new Error(`Wrong OTA app for ${scope}`);
  if (process.env.GITHUB_SHA && manifest.metadata?.gitCommit !== process.env.GITHUB_SHA) {
    throw new Error(`Wrong OTA commit for ${scope}`);
  }
  for (const asset of [manifest.launchAsset, ...(manifest.assets ?? [])]) {
    const path = `${scope}/${asset.url}`;
    if (!fileSet.has(path) || hash(await Bun.file(join(dist, path)).bytes()) !== asset.hash) {
      throw new Error(`Missing or corrupt OTA asset: ${path}`);
    }
  }
  replace.add(scope);
}
if (!replace.size || !fileSet.has("index.html")) throw new Error("Incomplete OTA release");
for (const scope of project.updates?.retire ?? []) {
  if (!/^(ios|android)\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(scope) || replace.has(scope)) {
    throw new Error(`Invalid or active OTA retirement: ${scope}`);
  }
  replace.add(scope);
}

type Asset = { path: string; contentType: string; storageId: string; deploymentId: string };
const deploymentId = crypto.randomUUID();
// listAssets defaults to 100. Ask for one beyond static-hosting's hard limit.
const live: Asset[] = await run("listAssets", { limit: 1801 });
if (!Array.isArray(live) || live.length > 1800) throw new Error("Invalid OTA inventory");
const prefixes = [...replace].map((scope) => `/${scope}/`);
const assets: Asset[] = [];
for (const { path, contentType, storageId } of live) {
  if (path === "/index.html" || prefixes.some((prefix) => path.startsWith(prefix))) continue;
  if (!storageId) throw new Error(`Cannot retain OTA file ${path}`);
  assets.push({ path, contentType, storageId, deploymentId });
}
if (assets.length + files.length > 1800) {
  throw new Error("OTA exceeds 1800 files. Retire unused runtimes in disposabl.json.");
}

const UPLOAD_CONCURRENCY = 16;
for (let i = 0; i < files.length; i += 100) {
  const batch = files.slice(i, i + 100);
  const urls = await run("generateUploadUrls", { count: batch.length });
  const uploaded: Asset[] = new Array(batch.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(UPLOAD_CONCURRENCY, batch.length) }, async () => {
      while (cursor < batch.length) {
        const index = cursor++;
        const path = batch[index]!;
        const body = Bun.file(join(dist, path));
        const contentType = path.includes("/assets/") ? "application/octet-stream" : body.type;
        const response = await fetch(urls[index], {
          method: "POST",
          headers: { "Content-Type": contentType, "Content-Length": String(body.size) },
          body: body.stream(),
        });
        if (!response.ok) throw new Error(`Upload failed for ${path}: ${response.status}`);
        const { storageId } = (await response.json()) as { storageId: string };
        uploaded[index] = { path: "/" + path, storageId, contentType, deploymentId };
      }
    }),
  );
  assets.push(...uploaded);
}

// stageAssets also checks every retained storage ID before the switch.
for (let i = 0; i < assets.length; i += 100) {
  await run("stageAssets", { assets: assets.slice(i, i + 100) });
}
if ((await run("getCurrentDeployment"))?.currentDeploymentId !== live[0]?.deploymentId) {
  throw new Error("The OTA deployment changed while staging. Retry this release.");
}
await run("publishDeployment", {
  currentDeploymentId: deploymentId, expectedAssetCount: assets.length, spaFallback: false,
});
console.log(`Published ${files.length} files and retained ${assets.length - files.length} at ${siteUrl}`);

try {
  while ((await run("cleanupPendingStorage")).needsAnotherPass) {}
  await run("cleanupAbandonedStaging");
  await run("cleanupUnreferencedStorage", { order: "desc" });
} catch (error) {
  console.warn("Updates are live. Storage cleanup will resume on the next release.", error);
}
