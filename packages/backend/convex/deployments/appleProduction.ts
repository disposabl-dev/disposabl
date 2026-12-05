"use node";

import { createRemoteJWKSet, jwtVerify } from "jose";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { githubAppToken, installationToken } from "../apps/actions/github";
import { request } from "../apps/actions/provider";
import { readApple, readMacos } from "../connections/apple/actions";
import { appleApi, prepareAppleStoreApp } from "../connections/apple/appleApi";
import { githubOidcIssuer, githubOidcJwks } from "./validation";

export const appleProductionAudience = "https://www.disposabl.dev/github/apple-production";
const worker = "disposabl-dev/create-disposabl-app/.github/workflows/production-apple.yml@refs/heads/main";
const macosWorker = "disposabl-dev/create-disposabl-app/.github/workflows/production-macos.yml@refs/heads/main";
const keys = createRemoteJWKSet(new URL(githubOidcJwks));
const result = v.object({ status: v.number(), body: v.string() });
const reply = (body: object, status = 200) => ({ status, body: JSON.stringify(body) });

type GitHubRun = {
  id: number; head_sha: string; head_branch: string; event: string; name: string; path: string;
  conclusion: string; head_repository: { id: number }; run_number: number; run_attempt: number;
};
type GitHubArtifact = { id: number; name: string; expired: boolean; digest: string; workflow_run: { id: number; head_sha: string } };
type GitHubAsset = { id: number; name: string; state: string; digest: string; browser_download_url: string };
type GitHubTag = { object: { type: string; sha: string } };

export const authorize = internalAction({
  args: {
    token: v.string(), platform: v.optional(v.union(v.literal("ios"), v.literal("macos"))), operation: v.union(v.literal("prepare"), v.literal("upload")), deploymentRunId: v.string(), releaseAssetId: v.string(),
    assetDigest: v.string(), bundleId: v.string(), version: v.string(), buildNumber: v.string(),
  },
  returns: result,
  handler: async (ctx, { token, platform = "ios", operation, deploymentRunId, releaseAssetId, assetDigest, bundleId, version, buildNumber }): Promise<{
    status: number; body: string;
  }> => {
    const claims = await jwtVerify(token, keys, {
      issuer: githubOidcIssuer, audience: appleProductionAudience, algorithms: ["RS256"], requiredClaims: ["exp", "nbf"],
    }).then(({ payload }) => payload, () => null);
    const repo = claims?.repository;
    const repoId = Number(claims?.repository_id);
    if (!claims || typeof repo !== "string" || !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repo) ||
        !Number.isSafeInteger(repoId) || repoId < 1 || claims.ref !== "refs/heads/main" ||
        !["workflow_run", "workflow_dispatch"].includes(String(claims.event_name)) ||
        claims.workflow_ref !== `${repo}/.github/workflows/production.yml@refs/heads/main` ||
        claims.job_workflow_ref !== (platform === "macos" ? macosWorker : worker)) return reply({ message: "Untrusted Apple production workflow." }, 401);

    const target = await ctx.runQuery(internal.deployments.internal.appleTarget, {
      repositoryId: repoId, buildNumber: Number(buildNumber), platform,
    });
    if (!target || `${target.githubOwner}/${target.githubRepoName}`.toLowerCase() !== repo.toLowerCase()) {
      return reply({ status: "unlinked" });
    }
    const macos = target.apple.macos;
    if (platform === "macos" && !macos) return reply({ status: "unlinked" });
    if (platform === "macos" && macos && macos.expiresAt <= Date.now()) {
      return reply({ message: "Replace the expired Developer ID certificate in your Apple connection." }, 409);
    }
    const prod = target[platform];
    const tag = `exact-ios-v${version}-b${buildNumber}`;
    const expected = `https://github.com/${repo}/releases/download/${tag}/app.ipa`;
    const currentBuild = prod?.status === "done" && prod.mode === "build" && prod.run?.id === Number(deploymentRunId) &&
      prod.buildNumber === Number(buildNumber);
    // A later deploy can report "building" before the previous native artifact is delivered.
    // The retained artifact URL and number identify the last completed binary.
    const retainedBuild = prod?.buildNumber === Number(buildNumber) && (platform === "macos" || prod?.artifactUrl === expected);
    const reserved = platform === "ios" ? target.reserved : null;
    const commit = currentBuild ? prod.commitSha :
      reserved?.version === version && reserved.assetDigest === assetDigest ? reserved.commitSha : undefined;
    if ((!commit && !retainedBuild) || prod?.packageId !== bundleId) {
      return reply({ message: "The binary does not match this app’s latest native deployment." }, 409);
    }

    try {
      const appToken = githubAppToken(env.DISPOSABL_GITHUB_APP_ID, env.DISPOSABL_GITHUB_APP_PRIVATE_KEY);
      const credential = await installationToken(appToken, Number(target.installationId), {
        repository_ids: [repoId], permissions: { actions: "read", contents: "read" },
      });
      if (platform === "macos" && macos) {
        const [run, artifact] = await Promise.all([
          request<GitHubRun>("GitHub", credential.token, `/repos/${repo}/actions/runs/${deploymentRunId}`),
          request<GitHubArtifact>("GitHub", credential.token, `/repos/${repo}/actions/artifacts/${releaseAssetId}`),
        ]);
        const offset = repo === "disposabl-dev/disposabl" ? 200 : 0;
        if (run.id !== Number(deploymentRunId) || run.path !== ".github/workflows/deploy.yml" ||
            run.head_repository.id !== repoId || (commit && run.head_sha !== commit) || run.head_branch !== "main" ||
            run.event !== "push" || run.conclusion !== "success" || run.name !== "Deploy app" ||
            run.run_number + offset !== Number(buildNumber) ||
            artifact.id !== Number(releaseAssetId) || artifact.digest !== assetDigest || artifact.expired ||
            artifact.name !== `exact-macos-candidate-${run.id}-${run.run_attempt}` ||
            artifact.workflow_run.id !== run.id || artifact.workflow_run.head_sha !== commit) {
          return reply({ message: "The Mac archive does not match the verified main deployment." }, 409);
        }
        const { issuerId, keyId, privateKey } = readApple(target.apple.issuerId, target.apple.encrypted, target.userId);
        return reply({ status: "ready", bundleId, issuerId, keyId, privateKey,
          ...readMacos(issuerId, macos.encrypted, target.userId) });
      }
      const [run, asset, tagRef] = await Promise.all([
        request<GitHubRun>("GitHub", credential.token, `/repos/${repo}/actions/runs/${deploymentRunId}`),
        request<GitHubAsset>("GitHub", credential.token, `/repos/${repo}/releases/assets/${releaseAssetId}`),
        request<GitHubTag>("GitHub", credential.token, `/repos/${repo}/git/ref/tags/${tag}`),
      ]);
      if (run.id !== Number(deploymentRunId) || run.path !== ".github/workflows/deploy.yml" ||
          run.head_repository.id !== repoId || (commit && run.head_sha !== commit) || run.head_branch !== "main" ||
          run.event !== "push" || run.conclusion !== "success" || run.name !== "Deploy app" ||
          tagRef.object.type !== "commit" || tagRef.object.sha !== run.head_sha ||
          asset.id !== Number(releaseAssetId) || asset.digest !== assetDigest || asset.name !== "app.ipa" ||
          asset.state !== "uploaded" || asset.browser_download_url !== expected || prod.artifactUrl !== expected) {
        return reply({ message: "The release artifact does not match the verified main deployment." }, 409);
      }

      const reservation = await ctx.runMutation(internal.deployments.internal.reserveAppleUpload, {
        appId: target.appId, buildNumber: Number(buildNumber), version, commitSha: run.head_sha, assetDigest,
        expectedConnection: target.apple.encrypted, start: operation === "upload",
      });
      if (reservation === "conflict") return reply({ message: "This upload no longer matches the connected app or release." }, 409);
      if (operation === "upload") return reply({ status: "reserved" });

      const { issuerId, encrypted } = target.apple;
      const { certificateId, ...secrets } = readApple(issuerId, encrypted, target.userId);
      const distribution = await prepareAppleStoreApp(appleApi(secrets), bundleId, certificateId);
      if (!distribution.profile || !distribution.internalGroupId) throw new Error("Apple distribution profile is incomplete.");
      return reply({ status: "ready", bundleId, ...secrets, ...distribution, retry: reservation === "retry" });
    } catch {
      return reply({ message: platform === "macos"
        ? "Mac signing could not be prepared. Check the Apple connection and Developer ID certificate."
        : "Apple signing could not be prepared. Check the Apple key, app record, bundle ID, and internal TestFlight group." }, 502);
    }
  },
});
