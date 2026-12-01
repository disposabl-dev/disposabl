import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export async function reportPublish(platform, { site, status = "done", mode, key = process.env.DISPOSABL_PUBLISH_KEY } = {}) {
  const { GITHUB_SHA: commitSha, RUNNER_TEMP } = process.env;
  const { appSlug, serviceOrigin } = await Bun.file(resolve(process.env.GITHUB_WORKSPACE ?? process.cwd(), "disposabl.json")).json();
  if (!key) {
    if (appSlug && serviceOrigin && process.env.GITHUB_REPOSITORY !== "disposabl-dev/disposabl") {
      throw new Error("This linked app is missing DISPOSABL_PUBLISH_KEY. Disposabl could not record the deployment.");
    }
    return;
  }
  const origin = new URL(serviceOrigin);
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("Expected an HTTPS Disposabl service origin.");

  let url, artifactUrl, buildNumber, packageId;
  if (status === "done") {
    const installer = Bun.file(`${RUNNER_TEMP}/installer-${platform}.json`);
    const meta = platform !== "web" && await installer.exists() ? await installer.json() : undefined;
    url = site || meta?.url;
    if (typeof meta?.artifactUrl === "string" && meta.artifactUrl) artifactUrl = meta.artifactUrl;
    if (Number.isSafeInteger(meta?.buildNumber) && meta.buildNumber > 0) buildNumber = meta.buildNumber;
    if (typeof meta?.packageId === "string" && meta.packageId) packageId = meta.packageId;
    if (platform === "web" && !url) throw new Error("The web deployment did not return its URL.");
  }
  const run = Object.fromEntries(Object.entries({ id: process.env.GITHUB_RUN_ID, number: process.env.EXACT_BUILD_NUMBER || process.env.GITHUB_RUN_NUMBER,
    attempt: process.env.GITHUB_RUN_ATTEMPT }).map(([name, value]) => [name, Number(value)]));
  const payload = { platform, commitSha, url, status, mode,
    ...(artifactUrl ? { artifactUrl } : {}),
    ...(buildNumber ? { buildNumber } : {}),
    ...(packageId ? { packageId } : {}),
    run: Object.values(run).every(value => Number.isSafeInteger(value) && value > 0) ? run : undefined };
  const endpoint = new URL("/api/apps/publish", origin);
  const send = body => fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);

  for (const delay of [1_000, 3_000, 0]) {
    let response = await send(payload);
    // Native jobs can finish while the first deployment of the new receiver is still running.
    if (status === "done" && response?.status === 400 && (await response.json().catch(() => null))?.error === "invalid_arguments") {
      response = await send({ platform, commitSha, url });
    }
    if (response?.ok) return;
    const code = response?.status;
    if (delay && (code === undefined || code === 408 || code === 429 || code >= 500)) {
      await Bun.sleep(delay);
      continue;
    }
    throw new Error(`Could not record the Disposabl release status (${code === undefined ? "service unreachable" : `HTTP ${code}`}).`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [platform, site, status, mode] = process.argv.slice(2);
  await reportPublish(platform, { site, status, mode: mode || undefined });
}
