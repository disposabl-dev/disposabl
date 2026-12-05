"use node";

import { createRemoteJWKSet, jwtVerify } from "jose";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { ensureProductionDeployment, getProject } from "../apps/actions/convex";
import { githubAppToken, installationToken } from "../apps/actions/github";
import { request } from "../apps/actions/provider";
import { decryptConvexToken } from "../connections/actions/crypto";
import { deploymentIdentity, githubOidcIssuer, githubOidcJwks } from "./validation";

const keys = createRemoteJWKSet(new URL(githubOidcJwks));
const audience = "https://www.disposabl.dev/github/macos-appdrop";
const worker = "disposabl-dev/create-disposabl-app/.github/workflows/publish-macos.yml@refs/heads/main";
const result = v.object({ status: v.number(), body: v.string() });
const reply = (body: object, status = 200) => ({ status, body: JSON.stringify(body) });
const validUrl = (url: unknown): url is string => typeof url === "string" && /^https:\/\/(?:www\.)?appdrop\.app\/d\/[a-zA-Z0-9]+\/?$/.test(url);
type GitHubRun = { id: number; head_sha: string; head_branch: string; event: string; name: string; path: string; conclusion: string; head_repository: { id: number }; run_number: number };

export const authorize = internalAction({
  args: { token: v.string(), operation: v.union(v.literal("policy"), v.literal("prepare"), v.literal("finish")),
    deploymentRunId: v.optional(v.string()), buildNumber: v.optional(v.string()), bundleId: v.optional(v.string()),
    url: v.optional(v.string()), manageKey: v.optional(v.string()) },
  returns: result,
  handler: async (ctx, args): Promise<{ status: number; body: string }> => {
    const claims = await jwtVerify(args.token, keys, { issuer: githubOidcIssuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "nbf"] })
      .then(({ payload }) => payload, () => null);
    const repo = claims?.repository;
    const repoId = Number(claims?.repository_id);
    const policy = args.operation === "policy";
    const identity = policy && claims ? deploymentIdentity(claims) : null;
    if (!claims || typeof repo !== "string" || !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repo) ||
        !Number.isSafeInteger(repoId) || repoId < 1 || claims.ref !== "refs/heads/main" ||
        (policy ? !identity || !!identity.pullRequest :
          !["workflow_run", "workflow_dispatch"].includes(String(claims.event_name)) ||
          claims.workflow_ref !== `${repo}/.github/workflows/production.yml@refs/heads/main` || claims.job_workflow_ref !== worker)) {
      return reply({ message: "Untrusted workflow." }, 401);
    }
    const target = await ctx.runQuery(internal.deployments.internal.appleTarget, {
      repositoryId: repoId, buildNumber: Number(args.buildNumber ?? 0), platform: "macos",
    });
    if (!target || `${target.githubOwner}/${target.githubRepoName}`.toLowerCase() !== repo.toLowerCase()) {
      return policy ? reply({ enabled: false }) : reply({ message: "Repository is not linked." }, 404);
    }
    if (policy) return reply({ enabled: !!target.apple.macos });
    const relay = await ctx.runQuery(internal.deployments.internal.relayTarget, { repositoryId: repoId });
    const prod = target.macos;
    if (!target.apple.macos || !relay || relay.githubOwner.toLowerCase() !== target.githubOwner.toLowerCase() ||
        relay.githubRepoName.toLowerCase() !== target.githubRepoName.toLowerCase() || !args.deploymentRunId ||
        !args.buildNumber || !args.bundleId || prod?.buildNumber !== Number(args.buildNumber) || prod.packageId !== args.bundleId) {
      return reply({ message: "The binary does not match the latest Mac deployment." }, 409);
    }
    try {
      const appToken = githubAppToken(env.DISPOSABL_GITHUB_APP_ID, env.DISPOSABL_GITHUB_APP_PRIVATE_KEY);
      const credential = await installationToken(appToken, Number(target.installationId), { repository_ids: [repoId], permissions: { actions: "read" } });
      const run = await request<GitHubRun>("GitHub", credential.token, `/repos/${repo}/actions/runs/${args.deploymentRunId}`);
      const offset = repo.toLowerCase() === "disposabl-dev/disposabl" ? 200 : 0;
      if (run.id !== Number(args.deploymentRunId) || run.path !== ".github/workflows/deploy.yml" || run.head_repository.id !== repoId ||
          run.head_branch !== "main" || run.event !== "push" || run.conclusion !== "success" || run.name !== "Deploy app" ||
          run.run_number + offset !== Number(args.buildNumber) || (prod.run?.id === run.id && prod.commitSha !== run.head_sha)) {
        return reply({ message: "The deployment run does not match the Mac build." }, 409);
      }
      const oauth = decryptConvexToken(relay.accessToken, relay.userId, relay.teamId);
      const project = await getProject(oauth, relay.projectId, relay.teamId);
      const deployment = await ensureProductionDeployment(oauth, project.id);
      const { environmentVariables } = await request<{ environmentVariables: Record<string, string> }>({ deployment }, oauth, "/list_environment_variables");
      let existing: { url?: unknown; manageKey?: unknown } | null = null;
      if (environmentVariables.APPDROP_MACOS) {
        try { existing = JSON.parse(environmentVariables.APPDROP_MACOS) as { url?: unknown; manageKey?: unknown }; } catch { return reply({ message: "Invalid existing AppDrop configuration." }, 409); }
        if (!existing || !validUrl(existing.url) || typeof existing.manageKey !== "string" || !/^[!-~]{1,8192}$/.test(existing.manageKey))
          return reply({ message: "Invalid existing AppDrop configuration." }, 409);
      }
      if (args.operation === "prepare") return reply(existing ? { url: existing.url, manageKey: existing.manageKey } : { url: null });
      if (!args.url || (existing && existing.url !== args.url) || (!existing && !args.manageKey))
        return reply({ message: "AppDrop link changed. Restart the release." }, 409);
      const fresh = await ctx.runQuery(internal.deployments.internal.appleTarget, { repositoryId: repoId, buildNumber: Number(args.buildNumber), platform: "macos" });
      if (fresh?.appId !== target.appId || fresh.macos?.buildNumber !== Number(args.buildNumber) || fresh.macos.packageId !== args.bundleId)
        return reply({ message: "A newer Mac build is available." }, 409);
      const installer = { url: args.url, buildNumber: Number(args.buildNumber), packageId: args.bundleId };
      const changes = [{ name: "EXACT_INSTALL_MACOS", value: JSON.stringify(installer) }];
      if (!existing) changes.push({ name: "APPDROP_MACOS", value: JSON.stringify({ url: args.url, manageKey: args.manageKey }) });
      await request({ deployment }, oauth, "/update_environment_variables", { changes });
      const recorded = await ctx.runMutation(internal.deployments.macosAppdropStore.finish, { appId: target.appId, buildNumber: Number(args.buildNumber), bundleId: args.bundleId, url: args.url });
      if (!recorded) return reply({ message: "A newer Mac build is available." }, 409);
      return reply({ url: args.url });
    } catch {
      return reply({ message: "Could not prepare the Mac AppDrop release. Check the connected providers." }, 502);
    }
  },
});
