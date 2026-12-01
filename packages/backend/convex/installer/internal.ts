import { internalAction } from "@disposabl-kit/server";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { env } from "../_generated/server";

const DEFAULT_ANISETTE_V3_URL = "https://ani.iloader.app";

type SigningServiceResult = {
  metadataUrl: string;
  sandboxId: string;
};

type ResolvedArtifactResult = {
  url: string;
  buildNumber: number;
  packageId: string;
  appName: string;
};

export const prepareSigningService = internalAction({
  platforms: true,
  description: "Return the stateless Anisette v3 HTTPS endpoint used by Disposabl Desktop to sign iOS builds locally.",
  args: { userId: v.id("users") },
  returns: v.object({
    metadataUrl: v.string(),
    sandboxId: v.string(),
  }),
  handler: async (): Promise<SigningServiceResult> => {
    const raw = env.ANISETTE_V3_URL?.trim() || DEFAULT_ANISETTE_V3_URL;
    let metadataUrl: string;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:") {
        throw new Error("Anisette endpoint must use HTTPS");
      }
      metadataUrl = parsed.origin;
    } catch {
      throw new ConvexError("Signing metadata endpoint is misconfigured.");
    }
    return { metadataUrl, sandboxId: "" };
  },
});

type GitHubRelease = {
  tag_name?: string;
  assets?: Array<{ name?: string; browser_download_url?: string }>;
};

export const resolveArtifact = internalAction({
  platforms: true,
  description: "Resolve the direct APK or unsigned IPA download URL for an app owned by the signed-in user.",
  args: {
    userId: v.id("users"),
    appSlug: v.string(),
    platform: v.union(v.literal("android"), v.literal("ios")),
  },
  returns: v.object({
    url: v.string(),
    buildNumber: v.number(),
    packageId: v.string(),
    appName: v.string(),
  }),
  handler: async (ctx, { userId, appSlug, platform }): Promise<ResolvedArtifactResult> => {
    const app = await ctx.runQuery(internal.apps.internal.get, { userId, appSlug }) as {
      appName: string;
      githubOwner: string;
      githubRepoName: string;
      prod: Partial<Record<"android" | "ios", {
        artifactUrl?: string;
        buildNumber?: number;
        packageId?: string;
        run?: { number: number };
      }>> | null;
    } | null;
    if (!app) throw new ConvexError("App not found.");
    const entry = app.prod?.[platform];
    const storedBuild = entry?.buildNumber ?? entry?.run?.number ?? 0;
    const storedPkg = entry?.packageId ?? "";
    if (entry?.artifactUrl) {
      return {
        url: entry.artifactUrl,
        buildNumber: storedBuild,
        packageId: storedPkg,
        appName: app.appName,
      };
    }
    // Fallback for builds published before artifactUrl was persisted: inspect GitHub Releases.
    const assetName = platform === "android" ? "app.apk" : "app.ipa";
    const prefix = `exact-${platform}-v`;
    const response = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(app.githubOwner)}/${encodeURIComponent(app.githubRepoName)}/releases?per_page=15`,
      {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "disposabl-installer" },
        signal: AbortSignal.timeout(12_000),
      },
    ).catch(() => null);
    if (response?.ok) {
      const releases = (await response.json().catch(() => [])) as GitHubRelease[];
      for (const release of releases) {
        const tag = release.tag_name ?? "";
        if (!tag.startsWith(prefix)) continue;
        const asset = release.assets?.find(item => item.name === assetName && typeof item.browser_download_url === "string");
        if (asset?.browser_download_url) {
          const parsedBuild = Number(/-b([1-9][0-9]*)$/.exec(tag)?.[1] ?? storedBuild);
          return {
            url: asset.browser_download_url,
            buildNumber: Number.isSafeInteger(parsedBuild) && parsedBuild > 0 ? parsedBuild : storedBuild,
            packageId: storedPkg,
            appName: app.appName,
          };
        }
      }
    }
    return {
      url: "",
      buildNumber: storedBuild,
      packageId: storedPkg,
      appName: app.appName,
    };
  },
});
