import { ConvexError } from "convex/values";
import { env } from "../_generated/server";

export const SANDBOX_SNAPSHOT = "disposabl-environment";
export const PROD_CONVEX_DEPLOYMENT = "patient-giraffe-483";

const CONVEX_CLOUD_URL_RE = /^https:\/\/([a-z0-9-]+)(?:\.[a-z0-9-]+)?\.convex\.cloud\/?$/i;
// Leaves room for the 19-char `disposabl-template-` prefix within Cubicle's 63-char Box name limit.
const MAX_SNAPSHOT_NAME_LENGTH = 44;

export type SandboxProvider = "boat" | "cubicle";
export type SandboxRef = { ownerId: string; key: string };

export const READY_SANDBOX_STATES = new Set(["ready", "idle", "running"]);
export const PAUSED_SANDBOX_STATES = new Set(["archived", "paused"]);
export const BROKEN_SANDBOX_STATES = new Set(["error", "cancelled", "deleted", "failed"]);

function sanitizeSnapshotName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SNAPSHOT_NAME_LENGTH)
    .replace(/-+$/g, "");
}

export function deploymentSlugFromCloudUrl(cloudUrl?: string | null): string | null {
  const trimmed = cloudUrl?.trim();
  if (!trimmed) return null;
  const match = CONVEX_CLOUD_URL_RE.exec(trimmed);
  return match ? match[1].toLowerCase() : null;
}

export function isProductionConvexDeployment(cloudUrl?: string | null): boolean {
  return deploymentSlugFromCloudUrl(cloudUrl) === PROD_CONVEX_DEPLOYMENT;
}

export function resolveSandboxSnapshot(cloudUrl?: string | null, override?: string | null): string {
  const explicit = override ? sanitizeSnapshotName(override) : "";
  if (explicit) return explicit;
  const slug = deploymentSlugFromCloudUrl(cloudUrl);
  if (!slug || slug === PROD_CONVEX_DEPLOYMENT) return SANDBOX_SNAPSHOT;
  return sanitizeSnapshotName(`disposabl-env-${slug}`) || SANDBOX_SNAPSHOT;
}

export function shouldAutoRefreshTemplates(
  ...args: [cloudUrl?: string | null, override?: string | null]
): boolean {
  const cloudUrl = args.length === 0 ? env.CONVEX_CLOUD_URL : args[0];
  const override = args.length === 0 ? env.DISPOSABL_SANDBOX_SNAPSHOT : args[1];
  if (isProductionConvexDeployment(cloudUrl)) return true;
  const explicit = override ? sanitizeSnapshotName(override) : "";
  return Boolean(explicit && explicit !== SANDBOX_SNAPSHOT);
}

export function resolveSandboxProvider(raw?: string | null): SandboxProvider {
  const n = (raw ?? "").trim().toLowerCase();
  if (!n || n === "boat") return "boat";
  if (n === "cubicle") return "cubicle";
  throw new ConvexError(
    `Invalid DISPOSABL_SANDBOX_PROVIDER "${raw}". Expected "boat" or "cubicle".`,
  );
}

export const getSandboxProvider = (): SandboxProvider =>
  resolveSandboxProvider(env.DISPOSABL_SANDBOX_PROVIDER);
export const getActiveSnapshot = (): string =>
  resolveSandboxSnapshot(env.CONVEX_CLOUD_URL, env.DISPOSABL_SANDBOX_SNAPSHOT);
export const sandboxRefFor = (userId: string): SandboxRef => ({
  ownerId: userId,
  key: `${userId}:${getActiveSnapshot()}`,
});
export const formatProviderLabel = (provider: SandboxProvider) =>
  provider === "cubicle" ? "Cubicle" : "Boat";
