import { readRequestText, reply } from "../../../disposabl-kit/server/requests";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";

const decimal = /^[1-9][0-9]{0,15}$/;
export const macosAppdrop = httpAction(async (ctx, request) => {
  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9._-]{1,16000})$/)?.[1];
  if (!token) return reply({ message: "Deployment authentication is required." }, 401);
  const text = await readRequestText(request);
  if (text === null || text.length > 10000) return reply({ message: "Invalid request." }, 400);
  let input: Record<string, unknown> | null = null;
  try { input = JSON.parse(text) as Record<string, unknown> | null; } catch { /* invalid JSON */ }
  if (!input || !["policy", "candidate", "prepare", "finish"].includes(String(input.operation))) return reply({ message: "Invalid request." }, 400);
  const { operation, deploymentRunId, buildNumber, bundleId, url, manageKey } = input;
  if (operation !== "policy" && (typeof deploymentRunId !== "string" || !decimal.test(deploymentRunId) ||
      typeof buildNumber !== "string" || !decimal.test(buildNumber) || !Number.isSafeInteger(Number(buildNumber)) ||
      typeof bundleId !== "string" || !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundleId) ||
      (url !== undefined && (typeof url !== "string" || !/^https:\/\/(?:www\.)?appdrop\.app\/d\/[a-zA-Z0-9]+\/?$/.test(url))) ||
      (manageKey !== undefined && (typeof manageKey !== "string" || !/^[!-~]{1,8192}$/.test(manageKey))) ||
      ((operation === "prepare" || operation === "candidate") && (url !== undefined || manageKey !== undefined)) || (operation === "finish" && !url))) {
    return reply({ message: "Invalid request." }, 400);
  }
  const result = await ctx.runAction(internal.deployments.macosAppdrop.authorize, {
    token, operation: operation as "policy" | "candidate" | "prepare" | "finish",
    ...(operation === "policy" ? {} : { deploymentRunId: deploymentRunId as string, buildNumber: buildNumber as string,
      bundleId: bundleId as string, url: url as string | undefined, manageKey: manageKey as string | undefined }),
  });
  return new Response(result.body, { status: result.status, headers: {
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
  } });
});
