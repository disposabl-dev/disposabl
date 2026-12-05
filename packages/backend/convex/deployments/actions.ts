"use node";

import { v, type Infer } from "convex/values";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { githubAppToken, installationToken } from "../apps/actions/github";
import { request } from "../apps/actions/provider";
import { audience, deploymentIdentity, githubOidcIssuer, githubOidcJwks, recordedDeployment, report as reportArgs, serviceRepositoryId } from "./validation";

const keys = createRemoteJWKSet(new URL(githubOidcJwks));
const result = v.union(recordedDeployment, v.object({ status: v.literal("unauthorized") }));

export const report = internalAction({
  args: { token: v.string(), report: reportArgs },
  returns: result,
  handler: async (ctx, { token, report }): Promise<Infer<typeof result>> => {
    const identity = await jwtVerify(token, keys, { issuer: githubOidcIssuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "nbf"] })
      .then(({ payload }) => deploymentIdentity(payload, true), () => null);
    if (!identity) return { status: "unauthorized" } as const;
    if (identity.pullRequest && identity.repositoryId === serviceRepositoryId) {
      const target = await ctx.runQuery(internal.deployments.internal.relayTarget, { repositoryId: identity.repositoryId });
      if (!target) return { status: "unauthorized" } as const;
      const app = githubAppToken(env.DISPOSABL_GITHUB_APP_ID, env.DISPOSABL_GITHUB_APP_PRIVATE_KEY);
      const { token: credential } = await installationToken(app, Number(target.installationId), {
        repositories: [target.githubRepoName], permissions: { pull_requests: "read" },
      });
      const pull = await request<{ head: { repo: { id: number } | null; ref: string } }>("GitHub", credential,
        `/repos/${target.githubOwner}/${target.githubRepoName}/pulls/${identity.pullRequest}`);
      if (pull.head.repo?.id !== identity.repositoryId ||
          (identity.headBranch && pull.head.ref !== identity.headBranch)) return { status: "unauthorized" } as const;
    }
    return ctx.runMutation(internal.deployments.internal.record, { ...identity, ...report });
  },
});
