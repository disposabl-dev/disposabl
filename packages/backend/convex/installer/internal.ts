import { internalAction } from "@disposabl-kit/server";
import { ConvexError, v } from "convex/values";
import { siteOrigin } from "../../../disposabl-kit/server/authSettings";
import { internal } from "../_generated/api";
import { boat, readySandbox, sandboxRef, writeFile } from "../agent/actions/boat";

const ANISETTE_IMAGE =
  "ghcr.io/fdkevin0/anisette-server-rs@sha256:c07ac4dd2593133be8d5d86becc129ef1b5d617402fd4e710ea65b82c75aa6a7";
const CADDY_IMAGE =
  "caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0";
const METADATA_PORT = 6976;

const ENSURE_MACOS_METADATA_SCRIPT = [
  "set -euo pipefail",
  "mkdir -p /tmp/disposabl-installer-caddy",
  "cat > /tmp/disposabl-installer-caddy/Caddyfile.new <<'CADDY'",
  "{",
  "  admin off",
  "  auto_https off",
  "}",
  `http://:${METADATA_PORT} {`,
  "  @metadata path /v3/client_info /v3/get_headers /v3/provisioning_session",
  "  handle @metadata {",
  "    request_body {",
  "      max_size 32KB",
  "    }",
  "    reverse_proxy 127.0.0.1:6975 {",
  "      header_up -Authorization",
  "      header_up -Cookie",
  "      header_up -X-Forwarded-For",
  "    }",
  "  }",
  "  respond 404",
  "}",
  "CADDY",
  "chmod 755 /tmp/disposabl-installer-caddy",
  "chmod 644 /tmp/disposabl-installer-caddy/Caddyfile.new",
  "CADDY_CHANGED=0",
  "if ! cmp -s /tmp/disposabl-installer-caddy/Caddyfile /tmp/disposabl-installer-caddy/Caddyfile.new 2>/dev/null; then",
  "  mv /tmp/disposabl-installer-caddy/Caddyfile.new /tmp/disposabl-installer-caddy/Caddyfile",
  "  CADDY_CHANGED=1",
  "else",
  "  rm -f /tmp/disposabl-installer-caddy/Caddyfile.new",
  "fi",
  `if [ "$CADDY_CHANGED" = "0" ] && curl -fsS --max-time 3 http://127.0.0.1:${METADATA_PORT}/v3/client_info 2>/dev/null | grep -q '<macOS;'; then exit 0; fi`,
  "if ! docker inspect --format '{{.State.Running}}' disposabl-mac-anisette 2>/dev/null | grep -qx true; then",
  "  docker rm -f disposabl-mac-anisette >/dev/null 2>&1 || true",
  `  docker run -d --restart unless-stopped --name disposabl-mac-anisette --cap-drop ALL --security-opt no-new-privileges --memory 768m -p 127.0.0.1:6975:6969 ${ANISETTE_IMAGE} --backend macos >/dev/null`,
  "fi",
  "if [ \"$CADDY_CHANGED\" = \"1\" ] || ! docker inspect --format '{{.State.Running}}' disposabl-mac-pilot 2>/dev/null | grep -qx true; then",
  "  docker rm -f disposabl-mac-pilot >/dev/null 2>&1 || true",
  `  docker run -d --restart unless-stopped --name disposabl-mac-pilot --network host --cap-drop ALL --security-opt no-new-privileges -v /tmp/disposabl-installer-caddy/Caddyfile:/etc/caddy/Caddyfile:ro ${CADDY_IMAGE} >/dev/null`,
  "fi",
  "for _ in $(seq 1 30); do",
  `  if curl -fsS --max-time 3 http://127.0.0.1:${METADATA_PORT}/v3/client_info 2>/dev/null | grep -q '<macOS;'; then exit 0; fi`,
  "  sleep 1",
  "done",
  "echo 'macOS signing metadata service did not become ready' >&2",
  "exit 1",
].join("\n");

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
  description: "Ensure the signed-in user's Boat sandbox has the macOS signing metadata service running and return its HTTPS endpoint.",
  args: { userId: v.id("users") },
  returns: v.object({
    metadataUrl: v.string(),
    sandboxId: v.string(),
  }),
  handler: async (ctx, { userId }): Promise<SigningServiceResult> => {
    const ref = sandboxRef(userId);
    const sandboxId = await readySandbox(ctx, ref, siteOrigin());
    await writeFile(ctx, ref, "/tmp/disposabl-ensure-signing.sh", `${ENSURE_MACOS_METADATA_SCRIPT}\n`);
    const execResult = await boat.exec(ctx, {
      ...ref,
      command: "bash /tmp/disposabl-ensure-signing.sh",
      timeoutSeconds: 120,
    });
    if (execResult.exitCode !== 0 || execResult.timedOut) {
      const detail = `${execResult.stderr ?? ""}\n${execResult.stdout ?? ""}`.trim().slice(-600);
      console.error("prepareSigningService exec failed", {
        exitCode: execResult.exitCode,
        timedOut: execResult.timedOut,
        detail,
      });
      throw new ConvexError(
        `Signing service setup failed (exit ${execResult.exitCode}${execResult.timedOut ? ", timed out" : ""}): ${detail || "unknown error"}`,
      );
    }
    const exposed = await boat.host(ctx, { ...ref, port: METADATA_PORT, public: true });
    let metadataUrl: string;
    try {
      const parsed = new URL(exposed.url);
      if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".on.boat.dev")) {
        throw new Error("Unexpected signing endpoint");
      }
      metadataUrl = parsed.origin;
    } catch {
      throw new ConvexError("Signing service endpoint is unavailable.");
    }
    return { metadataUrl, sandboxId };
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
