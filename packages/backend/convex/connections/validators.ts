import { v, type Infer } from "convex/values";

export const provider = v.union(v.literal("github"), v.literal("convex"));
export type Provider = Infer<typeof provider>;
export const connectionLinkLifetime = 10 * 60_000;
export const user = { userId: v.id("users") };
export const connectLink = v.object({ url: v.string() });
export const githubAccount = v.object({ owner: v.string(), installationId: v.string() });
export const convexAccount = v.object({ teamId: v.number(), accessToken: v.string(), deployReady: v.optional(v.literal(true)) });
export const githubStatus = v.object({ connected: v.boolean(), owner: v.optional(v.string()) });
export const convexStatus = v.object({ connected: v.boolean(), teamId: v.optional(v.number()) });
export const appleAccount = v.object({
  issuerId: v.string(),
  encrypted: v.string(),
  macos: v.optional(v.object({ encrypted: v.string(), expiresAt: v.number() })),
  macosRequest: v.optional(v.object({ csr: v.string(), encrypted: v.string() })),
});
export const appleFlow = v.object({
  stateHash: v.string(), expiresAt: v.number(), consumed: v.optional(v.literal(true)), macos: v.optional(v.literal(true)),
});
export const appleStatus = v.object({ connected: v.boolean(), macosExpiresAt: v.optional(v.number()) });
export const connectionsStatus = v.object({ github: githubStatus, convex: convexStatus, apple: appleStatus });
export const flow = v.object({
  stateHash: v.string(),
  expiresAt: v.number(),
  verifier: v.optional(v.string()),
  githubAccounts: v.optional(v.array(githubAccount)),
  convexTeamId: v.optional(v.number()),
});
export const flowArgs = { provider, stateHash: v.string() };
export const callbackArgs = { provider, state: v.string(), code: v.string() };
export const githubSelectionArgs = { state: v.string(), installationId: v.string() };
export const callbackResult = v.union(
  v.object({ status: v.literal("connected") }),
  v.object({ status: v.literal("choose"), accounts: v.array(githubAccount) }),
  v.object({ status: v.literal("install"), installUrl: v.string(), continueUrl: v.string() }),
);
