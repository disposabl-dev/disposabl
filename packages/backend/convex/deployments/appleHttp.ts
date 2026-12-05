import { readRequestText, reply } from "../../../disposabl-kit/server/requests";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";

const decimal = /^[1-9][0-9]{0,15}$/;

export const appleProduction = httpAction(async (ctx, request) => {
  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9._-]{1,16000})$/)?.[1];
  if (!token) return reply({ message: "Deployment authentication is required." }, 401);
  const text = await readRequestText(request);
  if (text === null || text.length > 1500) return reply({ message: "Invalid Apple release candidate." }, 400);
  let input: Record<string, unknown> | null = null;
  try { input = JSON.parse(text) as Record<string, unknown> | null; } catch { /* invalid input */ }
  if (!input) return reply({ message: "Invalid Apple release candidate." }, 400);
  const { platform = "ios", operation = "prepare", deploymentRunId, releaseAssetId, assetDigest, bundleId, version, buildNumber } = input;
  if ((platform !== "ios" && platform !== "macos") || (platform === "macos" && operation !== "prepare") ||
      (operation !== "prepare" && operation !== "upload") || typeof deploymentRunId !== "string" || !decimal.test(deploymentRunId) ||
      typeof releaseAssetId !== "string" || !decimal.test(releaseAssetId) ||
      typeof buildNumber !== "string" || !decimal.test(buildNumber) ||
      typeof assetDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(assetDigest) ||
      typeof bundleId !== "string" || !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundleId) ||
      typeof version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) {
    return reply({ message: "Invalid Apple release candidate." }, 400);
  }

  const result = await ctx.runAction(internal.deployments.appleProduction.authorize, {
    token, platform, operation, deploymentRunId, releaseAssetId, assetDigest, bundleId, version, buildNumber,
  });
  return new Response(result.body, {
    status: result.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
});
