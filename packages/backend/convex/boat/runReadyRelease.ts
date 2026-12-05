import { AwsClient } from "aws4fetch";
import { workerFiles } from "./runReadyWorker";

export const runReadyReleaseTargetMs = 66_000;
const maxQualifiedStartupMs = 480_000;
const sha256 = /^[0-9a-f]{64}$/;
const versionPrefix = /^[0-9a-z][0-9a-z-]{0,79}$/;

export type SealedImage = {
  key: string;
  bytes: number;
  plainBytes: number;
  indexOffset: number;
  indexLength: number;
  indexSha256: string;
};

type Release = {
  version: string;
  imageSha256: string;
  manifestSha256: string;
  sealedImage?: SealedImage;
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

type Decryption = {
  decryptionCertificate?: string;
  decryptionIdentity?: string;
};

type Storage = Decryption & {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

type ExistingGrant = Decryption & { imageUrl: string };

function decode<T>(setting: string): T {
  try {
    return JSON.parse(setting) as T;
  } catch {
    throw new Error("Invalid Boat device image configuration.");
  }
}

export function parseRunReadyRelease(setting: string, targetMs = runReadyReleaseTargetMs) {
  if (!Number.isSafeInteger(targetMs) || targetMs < 1 || targetMs > maxQualifiedStartupMs) {
    throw new Error("Invalid Boat device startup limit.");
  }
  const candidate = decode<Release>(setting);
  if (!candidate || typeof candidate.version !== "string" || !versionPrefix.test(candidate.version) ||
      typeof candidate.imageSha256 !== "string" || !sha256.test(candidate.imageSha256) ||
      typeof candidate.manifestSha256 !== "string" || !sha256.test(candidate.manifestSha256) || !Array.isArray(candidate.runs) ||
      candidate.runs.length < 3 || candidate.runs.length > 20) {
    throw new Error("The Boat device image lacks a qualified release receipt.");
  }
  if (candidate.sealedImage !== undefined && (!validSealedImage(candidate.sealedImage) ||
      candidate.sealedImage.indexSha256 !== candidate.manifestSha256)) {
    throw new Error("The Boat device image has an invalid encrypted range index.");
  }
  const sandboxes = new Set<string>();
  const cpuModels = new Set<string>();
  for (const run of candidate.runs) {
    if (!run || typeof run.sandboxId !== "string" || !/^bx_[a-z0-9]+$/.test(run.sandboxId) || sandboxes.has(run.sandboxId) ||
        typeof run.cpuModel !== "string" || !run.cpuModel.trim() ||
        run.freshWorker !== true || run.snapshotsDisabled !== true ||
        run.transport !== "private-r2" || run.appSourceVcpus !== 4 ||
        ![run.androidTapMs, run.iosTapMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= targetMs)) {
      throw new Error("The Boat device image failed fresh-worker app qualification.");
    }
    sandboxes.add(run.sandboxId);
    if (run.cpuModel.trim() !== "unrecorded") cpuModels.add(run.cpuModel.trim());
  }
  if (cpuModels.size < 2) throw new Error("Qualify the Boat image on at least two CPU models.");
  return candidate;
}

function validSealedImage(index: SealedImage) {
  return index && typeof index.key === "string" &&
    /^v2\/ci\/device-pilot\/[0-9a-f]{24}-pair\.bin$/.test(index.key) &&
    [index.bytes, index.plainBytes, index.indexOffset, index.indexLength].every(Number.isSafeInteger) &&
    index.plainBytes > 0 && index.plainBytes <= 24 * 1024 ** 3 &&
    index.indexOffset >= index.plainBytes &&
    index.indexLength > 0 && index.indexLength <= 256 * 1024 &&
    index.bytes === index.indexOffset + index.indexLength &&
    typeof index.indexSha256 === "string" && sha256.test(index.indexSha256);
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

function setupFiles(files: Record<string, string>, layout: string): string {
  const payload = { ...workerFiles, ...files };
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
    ...Object.entries(payload).map(([file, content], index) => [
      `cat > '${file}' <<'DISPOSABL_RUN_READY_${index}'`,
      content.replace(/\n$/, ""),
      `DISPOSABL_RUN_READY_${index}`,
    ].join("\n")),
    `exec timeout ${layout === "sealed-v1" ? 480 : 160} /bin/bash worker.sh '${layout}'`,
  ].join("\n") + "\n";
  if (new TextEncoder().encode(script).length > 65_536) throw new Error("Boat device setup exceeds 64 KiB.");
  return script;
}

export function runReadySetup(imageUrl: string, manifestUrl: string, manifestSha256: string): string {
  if (!sha256.test(manifestSha256)) throw new Error("Invalid Boat device range manifest checksum.");
  return setupFiles({
    "image.url": validateUrl(imageUrl),
    "manifest.url": validateUrl(manifestUrl),
  }, manifestSha256);
}

function sealedSetup(imageUrl: string, index: SealedImage, config: Decryption) {
  if (!validSealedImage(index) ||
      !config.decryptionCertificate || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(config.decryptionCertificate) ||
      !config.decryptionIdentity || !/^-----BEGIN (?:RSA )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END (?:RSA )?PRIVATE KEY-----\s*$/.test(config.decryptionIdentity)) {
    throw new Error("Encrypted Boat devices require valid image metadata and a decryption identity.");
  }
  const { bytes, plainBytes, indexOffset, indexLength, indexSha256 } = index;
  return setupFiles({
    "image.url": validateUrl(imageUrl),
    "metadata.json": JSON.stringify({ bytes, plainBytes, indexOffset, indexLength, indexSha256 }),
    "image.crt": config.decryptionCertificate,
    "image.key": config.decryptionIdentity,
  }, "sealed-v1");
}

export function parseRunReadyStorage(setting: string): Storage | ExistingGrant {
  const config = decode<Storage | ExistingGrant>(setting);
  if (config && typeof config === "object" && "imageUrl" in config) {
    if (typeof config.imageUrl !== "string") throw new Error("Invalid existing R2 read grant.");
    validateUrl(config.imageUrl);
    return config;
  }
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
  if ("imageUrl" in config) {
    const index = candidate.sealedImage;
    const url = new URL(config.imageUrl);
    if (!index || !validSealedImage(index) || !url.pathname.endsWith("/" + index.key) ||
        !url.searchParams.has("X-Amz-Signature") || !url.searchParams.has("X-Amz-Credential")) {
      throw new Error("The existing R2 read grant does not match the sealed device image.");
    }
    const date = url.searchParams.get("X-Amz-Date") ?? "";
    const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date);
    const lifetime = Number(url.searchParams.get("X-Amz-Expires"));
    const signedAt = parts
      ? Date.parse(`${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}:${parts[5]}:${parts[6]}Z`) : NaN;
    if (!Number.isFinite(signedAt) || !Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 86_400 ||
        signedAt + lifetime * 1000 - issuedAt < 480_000) {
      throw new Error("The existing R2 read grant must cover the device boot window.");
    }
    return sealedSetup(config.imageUrl, index, config);
  }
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
  if (candidate.sealedImage) {
    if (!validSealedImage(candidate.sealedImage)) throw new Error("Invalid encrypted device image metadata.");
    const source = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${candidate.sealedImage.key}`;
    const image = await client.sign(`${source}?X-Amz-Expires=480`, { method: "GET", aws: { signQuery: true, datetime } });
    return sealedSetup(image.url, candidate.sealedImage, config);
  }
  const [image, manifest] = await Promise.all([sign("devices.sqsh"), sign("ranges.json")]);
  return runReadySetup(image.url, manifest.url, candidate.manifestSha256);
}
