import { AwsClient } from "aws4fetch";
import { workerFiles } from "./runReadyWorker";

export const runReadyReleaseTargetMs = 66_000;
const sha256 = /^[0-9a-f]{64}$/;
const versionPrefix = /^[0-9a-z][0-9a-z-]{0,79}$/;

type Release = {
  version: string;
  imageSha256: string;
  manifestSha256: string;
  runs: Array<{
    sandboxId: string;
    cpuModel: string;
    androidTapMs: number;
    iosTapMs: number;
    freshWorker: true;
    snapshotsDisabled: true;
    appSourceVcpus: 4;
    transport: "private-r2";
  }>;
};

type Storage = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

function decode<T>(setting: string): T {
  try {
    return JSON.parse(setting) as T;
  } catch {
    throw new Error("Invalid Boat device image configuration.");
  }
}

export function parseRunReadyRelease(setting: string) {
  const candidate = decode<Release>(setting);
  if (!candidate || typeof candidate.version !== "string" || !versionPrefix.test(candidate.version) ||
      typeof candidate.imageSha256 !== "string" || !sha256.test(candidate.imageSha256) ||
      typeof candidate.manifestSha256 !== "string" || !sha256.test(candidate.manifestSha256) || !Array.isArray(candidate.runs) ||
      candidate.runs.length < 3 || candidate.runs.length > 20) {
    throw new Error("The Boat device image lacks a qualified release receipt.");
  }
  const sandboxes = new Set<string>();
  const cpuModels = new Set<string>();
  for (const run of candidate.runs) {
    if (!run || typeof run.sandboxId !== "string" || !/^bx_[a-z0-9]+$/.test(run.sandboxId) || sandboxes.has(run.sandboxId) ||
        typeof run.cpuModel !== "string" || !run.cpuModel.trim() ||
        run.freshWorker !== true || run.snapshotsDisabled !== true ||
        run.transport !== "private-r2" || run.appSourceVcpus !== 4 ||
        ![run.androidTapMs, run.iosTapMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= runReadyReleaseTargetMs)) {
      throw new Error("The Boat device image failed fresh-worker app qualification.");
    }
    sandboxes.add(run.sandboxId);
    cpuModels.add(run.cpuModel.trim());
  }
  if (cpuModels.size < 2) throw new Error("Qualify the Boat image on at least two CPU models.");
  return candidate;
}

export const workerStatusCommand = "/bin/bash /var/tmp/disposabl-run-ready-setup/worker.sh status";
export const workerLifecycleCommand = "/bin/bash /var/tmp/disposabl-run-ready-setup/worker.sh alive";

function validateUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(url.hostname) ||
      url.port || url.username || url.password || url.hash || /['"\\\r\n]/.test(value)) {
    throw new Error("Use the private R2 S3 endpoint for a device image.");
  }
  return value;
}

export function runReadySetup(imageUrl: string, manifestUrl: string, manifestSha256: string): string {
  if (!sha256.test(manifestSha256)) throw new Error("Invalid Boat device range manifest checksum.");
  const files = {
    ...workerFiles,
    "image.url": validateUrl(imageUrl),
    "manifest.url": validateUrl(manifestUrl),
  };
  const script = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "umask 077",
    'install -d -m 700 /var/tmp/disposabl-run-ready-setup',
    "cd /var/tmp/disposabl-run-ready-setup",
    "exec 8>setup.lock",
    "flock -n 8 || exit 0",
    'if test -s /var/tmp/disposabl-run-ready/ready; then exec /bin/bash worker.sh status; fi',
    'test ! -s /var/tmp/disposabl-run-ready/failed',
    ...Object.entries(files).map(([file, content], index) => [
      `cat > '${file}' <<'DISPOSABL_RUN_READY_${index}'`,
      content.replace(/\n$/, ""),
      `DISPOSABL_RUN_READY_${index}`,
    ].join("\n")),
    `exec timeout 160 /bin/bash worker.sh '${manifestSha256}'`,
  ].join("\n") + "\n";
  if (new TextEncoder().encode(script).length > 65_536) throw new Error("Boat device setup exceeds 64 KiB.");
  return script;
}

export function parseRunReadyStorage(setting: string) {
  const config = decode<Storage>(setting);
  if (!config || typeof config.accountId !== "string" || !/^[a-f0-9]{32}$/.test(config.accountId) ||
      typeof config.bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket) ||
      typeof config.accessKeyId !== "string" || !config.accessKeyId.trim() ||
      typeof config.secretAccessKey !== "string" || !config.secretAccessKey.trim()) {
    throw new Error("Private R2 read access is not configured for Boat devices.");
  }
  return config;
}

export async function signedRunReadySetup(setting: string, candidate: Release, issuedAt = Date.now()) {
  const config = parseRunReadyStorage(setting);
  const datetime = new Date(issuedAt).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const client = new AwsClient({
    service: "s3",
    region: "auto",
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  const base = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/devices/${candidate.version}/${candidate.imageSha256}`;
  const sign = (suffix: string) => client.sign(`${base}/${suffix}?X-Amz-Expires=240`, {
    method: "GET",
    aws: { signQuery: true, datetime },
  });
  const [image, manifest] = await Promise.all([sign("devices.sqsh"), sign("ranges.json")]);
  return runReadySetup(image.url, manifest.url, candidate.manifestSha256);
}
