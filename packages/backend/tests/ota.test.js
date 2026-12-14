import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineTestApp } from "convex-test";

// The package's test entry uses Vite's import.meta.glob. Load the same component
// directly in Bun so staging, publication, cleanup and HTTP serving all run for real.
const component = new URL(
  "./dist/component/",
  import.meta.resolve("@convex-dev/static-hosting/package.json"),
);
const { default: schema } = await import(new URL("schema.js", component));
const lib = await import(new URL("lib.js", component));
const http = await import(new URL("http.js", component));
const { api, internal, createTest } = defineTestApp({ schema }).defineModules({ lib, http });
const starter = process.env.DISPOSABL_TEST_STARTER;
const project = starter && (await Bun.file(join(starter, "disposabl.json")).json());
const publisher = starter
  ? join(starter, "packages/disposabl-kit/scripts/publish-ota.ts")
  : new URL("../../disposabl-kit/scripts/publish-ota.ts", import.meta.url);
const appId = project?.id ?? "dev.disposabl.ota";
const site = "https://qa.invalid";
const hash = (data) => createHash("sha256").update(data).digest("base64url");

async function withHosting(check) {
  const t = createTest({ transactionLimits: true });
  const temp = await mkdtemp(join(tmpdir(), "disposabl-ota-"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const calls = [];
  const uploads = new Set();
  const unavailable = new Set();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (uploads.delete(request.url)) {
        const body = await request.blob();
        const storageId = await t.run((ctx) => ctx.storage.store(body));
        return Response.json({ storageId });
      }
      const args = await request.json();
      if (
        args.length !== 6 ||
        args.slice(0, 4).join(" ") !== "convex run --component otaHosting" ||
        !args[4].startsWith("lib:")
      ) {
        return new Response("Unexpected CLI command", { status: 400 });
      }
      const name = args[4].replace(/^lib:/, "");
      const input = JSON.parse(args[5]);
      calls.push(name);
      if (unavailable.has(name)) return new Response(`${name} unavailable`, { status: 503 });
      if (name === "getUrls") return Response.json({ siteUrl: site + "/ota/" });
      const fn = (lib[name].isPublic ? api : internal).lib[name];
      const result = lib[name].isQuery ? await t.query(fn, input) : await t.mutation(fn, input);
      if (name === "generateUploadUrls") {
        // convex-test issues non-routable upload URLs. Redeem each exactly once on loopback.
        const urls = result.map((url) => server.url.href + new URL(url).search);
        for (const url of urls) uploads.add(url);
        return Response.json(urls);
      }
      return result === null ? new Response(null) : Response.json(result);
    },
  });
  try {
    // Isolate the manifest and PATH from the checkout, developer credentials and real bunx.
    const scripts = join(temp, "packages/disposabl-kit/scripts");
    const entry = join(scripts, "publish-ota.ts");
    await mkdir(scripts, { recursive: true });
    await copyFile(publisher, entry);
    await writeFile(join(temp, "disposabl.json"), JSON.stringify({ id: appId }));
    await writeFile(join(temp, "bunx"), '#!/bin/sh\nexec "$BUN_BIN" "$CLI" "$@"\n', { mode: 0o700 });

    const rawKey = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");

    async function publish(commit, { runtime = "2.0", platform = "android", manifest = {}, corrupt } = {}) {
      const dist = await mkdtemp(join(temp, "dist-"));
      const dir = join(dist, platform, runtime);
      await mkdir(join(dir, "assets"), { recursive: true });
      await writeFile(join(dist, "index.html"), "<!doctype html><title>Updates</title>");
      const bundle = Buffer.from(`console.log("${commit}")`);
      const url = "assets/" + hash(bundle) + ".js";
      // One 3.5.0 whole-app manifest and detached signature.
      const bytes = Buffer.from(
        JSON.stringify({
          id: crypto.randomUUID(),
          createdAt: new Date().toISOString(),
          runtimeVersion: runtime,
          ...(platform === "android" ? { applicationId: appId } : { bundleIdentifier: appId }),
          format: `one-${platform}-source-v1`,
          launchAsset: { path: "app.js", hash: hash(bundle), url },
          assets: [],
          metadata: { gitCommit: commit },
          ...manifest,
        }),
      );
      const signature = sign(null, bytes, privateKey);
      if (corrupt === "signature") signature[0] ^= 1;
      if (corrupt === "bundle") bundle[0] ^= 1;
      await writeFile(join(dir, "manifest.json"), bytes);
      await writeFile(join(dir, "assets", hash(bytes) + ".sig"), signature);
      await writeFile(join(dir, url), bundle);
      await upload(dist, commit);
      return { bytes, url, bundle };
    }

    async function upload(dist, commit) {
      const child = Bun.spawn([process.execPath, "--no-env-file", entry, dist], {
        cwd: temp,
        env: {
          PATH: temp,
          HOME: temp,
          BUN_BIN: process.execPath,
          CLI: join(import.meta.dir, "ota/bunx.js"),
          OTA_TEST_SERVER: server.url.href,
          CONVEX_SITE_URL: site,
          ONE_UPDATES_PUBLIC_KEY: rawKey,
          GITHUB_SHA: commit,
        },
        stdout: "ignore",
        stderr: "pipe",
      });
      const error = await new Response(child.stderr).text();
      if (await child.exited) throw new Error(error);
    }
    await check({ t, publish, publicKey, calls, unavailable, upload, privateKey, rawKey, temp });
  } finally {
    server.stop(true);
    await rm(temp, { recursive: true, force: true });
  }
}

test("signed Android OTA replaces the current runtime and preserves older binaries and iOS", async () => {
  await withHosting(async ({ t, publish, publicKey }) => {
    const first = "a".repeat(40);
    const next = "b".repeat(40);
    const old = await publish(first, { runtime: "1.0" });
    const ios = await publish(first, { platform: "ios" });
    const initial = await publish(first);
    const updated = await publish(next);
    const base = "/android/2.0/";
    const fetchBytes = async (path) => Buffer.from(await (await t.fetch(path)).arrayBuffer());
    const manifest = await fetchBytes(base + "manifest.json");
    expect(manifest).toEqual(updated.bytes);
    const signature = await fetchBytes(base + "assets/" + hash(manifest) + ".sig");
    expect(verify(null, manifest, publicKey, signature)).toBe(true);
    const { launchAsset, metadata } = JSON.parse(manifest);
    expect(metadata.gitCommit).toBe(next);
    expect(hash(await fetchBytes(base + launchAsset.url))).toBe(launchAsset.hash);
    expect((await t.fetch(base + initial.url)).status).toBe(404);
    expect(await fetchBytes("/android/1.0/" + old.url)).toEqual(old.bundle);
    expect(await fetchBytes("/ios/2.0/manifest.json")).toEqual(ios.bytes);
  });
}, 15000);

test("an interrupted OTA publish leaves the previous Android release available until retry", async () => {
  await withHosting(async ({ t, publish, unavailable }) => {
    const first = await publish("a".repeat(40));
    const commit = "b".repeat(40);
    const path = "/android/2.0/manifest.json";
    unavailable.add("publishDeployment");
    await expect(publish(commit)).rejects.toThrow("publishDeployment unavailable");
    expect(Buffer.from(await (await t.fetch(path)).arrayBuffer())).toEqual(first.bytes);
    unavailable.clear();
    await publish(commit);
    expect((await (await t.fetch(path)).json()).metadata.gitCommit).toBe(commit);
  });
}, 15000);

test("OTA rejects bad signatures, corrupt assets and incompatible signed manifests before uploading", async () => {
  await withHosting(async ({ publish, calls }) => {
    const commit = "c".repeat(40);
    await expect(publish(commit, { corrupt: "signature" })).rejects.toThrow("Invalid OTA release");
    await expect(publish(commit, { corrupt: "bundle" })).rejects.toThrow("Missing or corrupt OTA asset");
    await expect(publish(commit, { manifest: { runtimeVersion: "1.0" } })).rejects.toThrow(
      "Invalid OTA release",
    );
    await expect(publish(commit, { manifest: { applicationId: "dev.other" } })).rejects.toThrow(
      "Wrong OTA app",
    );
    await expect(publish(commit, { manifest: { metadata: { gitCommit: "d".repeat(40) } } })).rejects.toThrow(
      "Wrong OTA commit",
    );
    expect(calls).not.toContain("generateUploadUrls");
    expect(calls).not.toContain("publishDeployment");
  });
});

if (starter) {
  test("the packed starter signs and serves the merged Android commit", async () => {
    await withHosting(async ({ t, upload, privateKey, publicKey, rawKey, temp }) => {
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: starter, encoding: "utf8" }).trim();
      const pipeline = Bun.YAML.parse(await Bun.file(join(starter, ".github/workflows/pipeline.yml")).text());
      const signStep = pipeline.jobs.ota.steps.find((s) => s.name === "Sign mobile updates");
      const runtime = project.updates.runtimeVersion;
      execFileSync("/bin/bash", ["-eo", "pipefail", "-c", signStep.run], {
        cwd: join(starter, signStep["working-directory"]),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          RUNNER_TEMP: temp,
          GITHUB_SHA: commit,
          PLATFORMS: "android",
          RUNTIME: runtime,
          VITE_CONVEX_URL: "https://offline-qa-123.convex.cloud",
          CONVEX_SITE_URL: site,
          ONE_UPDATES_PUBLIC_KEY: rawKey,
          OTA_SIGNING_KEY_PEM: privateKey.export({ type: "pkcs8", format: "pem" }),
        },
      });
      await upload(join(temp, "ota"), commit);
      const read = async (path) => {
        const response = await t.fetch(`/android/${runtime}/${path}`);
        expect(response.status).toBe(200);
        return Buffer.from(await response.arrayBuffer());
      };
      const bytes = await read("manifest.json");
      expect(verify(null, bytes, publicKey, await read("assets/" + hash(bytes) + ".sig"))).toBe(true);
      const manifest = JSON.parse(bytes);
      expect(manifest.applicationId).toBe(project.id);
      expect(manifest.runtimeVersion).toBe(runtime);
      expect(manifest.metadata.gitCommit).toBe(commit);
      for (const asset of [manifest.launchAsset, ...manifest.assets]) {
        expect(hash(await read(asset.url))).toBe(asset.hash);
      }
    });
  }, 60000);
}
