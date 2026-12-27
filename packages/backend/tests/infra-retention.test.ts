import { register as registerAgent } from "@convex-dev/agent/test";
import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import { registerEmail, registerResendStub } from "@convex-dev/auth/components/email/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { register as registerWorkflow } from "@convex-dev/workflow/test";
import workpoolTest from "@convex-dev/workpool/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { actionGeneric, defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { cubicleBoxName, cubicleTemplateBoxName } from "../convex/agent/cubicleClient";
import { ensureBoat, resolveBoatCreateSnapshot } from "../convex/agent/sandboxCore";
import {
  deploymentSlugFromCloudUrl,
  getActiveSnapshot,
  isProductionConvexDeployment,
  PROD_CONVEX_DEPLOYMENT,
  resolveSandboxSnapshot,
  SANDBOX_SNAPSHOT,
  sandboxRefFor,
  shouldAutoRefreshTemplates,
} from "../convex/agent/sandboxProvider";
import agentSchema from "../convex/components/agent/schema";
import { GITHUB_ACTIONS_ISSUER } from "../convex/constants";
import { MAX_RETAINED_NATIVE_BUILDS } from "../convex/deployments/retention";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const agentModules = import.meta.glob("../convex/components/agent/**/*.{ts,js}");

function setupTest() {
  const t = convexTest(schema, modules);
  const deletedBatches: Array<{ userId: string; fileIds: string[] }> = [];
  let nextUploadSeq = 108;
  registerCore(t);
  registerEmail(t);
  registerResendStub(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerUsername(t);
  registerMcp(t);
  rateLimiterTest.register(t);
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      generateUploadUrl: mutationGeneric({
        args: {
          userId: v.string(),
          contentType: v.optional(v.string()),
          disposition: v.optional(v.string()),
        },
        handler: async (_ctx, { contentType }) => {
          const fileId = `file_ios_${nextUploadSeq++}`;
          return {
            method: "PUT" as const,
            fileId,
            contentType: contentType ?? "application/octet-stream",
            url: `https://s3.us-west-004.backblazeb2.com/disposabl-builds/${fileId}`,
          };
        },
      }),
      getFileUrl: queryGeneric({
        args: { fileId: v.string(), userId: v.string() },
        handler: async (_ctx, { fileId, userId }) => `https://signed.example/${userId}/${fileId}`,
      }),
      deleteFiles: mutationGeneric({
        args: { fileIds: v.array(v.string()), userId: v.string() },
        handler: async (_ctx, { fileIds, userId }) => {
          deletedBatches.push({ userId, fileIds });
          return fileIds.length;
        },
      }),
      deleteUserFiles: mutationGeneric({
        args: { userId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  t.registerComponent("agent", agentSchema, agentModules);
  registerAgent(t, "agent/agent");
  registerWorkflow(t, "agent/workflow");
  registerStateMachines(t, "agent/stateMachines");
  return { t, deletedBatches };
}

function seedReadyApp(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  slug: string,
  repoId: number,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: slug,
      platforms: ["web", "ios", "android", "macos"],
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", repoName: slug, repositoryId: repoId, installationId: "101" },
        convex: {
          teamId: 42,
          projectId: repoId + 100,
          deploymentName: `prod-${slug}`,
          siteUrl: `https://prod-${slug}.convex.site`,
        },
        readyAt: Date.now(),
      },
    }),
  );
}

describe("B2 native build artifact retention", () => {
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONVEX_CLOUD_URL",
    "DISPOSABL_SANDBOX_SNAPSHOT",
    "BOAT_API_KEY",
    "CUBICLE_API_KEY",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = "https://example.convex.site";
    process.env.CONVEX_CLOUD_URL = "https://happy-otter-42.convex.cloud";
    delete process.env.DISPOSABL_SANDBOX_SNAPSHOT;
    process.env.BOAT_API_KEY = "";
    process.env.CUBICLE_API_KEY = "";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("retains latest 5 downloadable native builds per target, prunes older artifacts automatically on JOB_SUCCEEDED, and invalidates resolveDownloadOwner", async () => {
    vi.useFakeTimers();
    const { t, deletedBatches } = setupTest();
    const ownerId = await t.run((ctx) =>
      ctx.db.insert("users", { provider: "google", verifiedEmail: "owner@example.com" }),
    );
    const appId = await seedReadyApp(t, ownerId, "orbit", 9001);

    // Seed 7 existing successful downloadable iOS native builds (runId 101..107),
    // plus non-target rows that must remain completely untouched.
    const iosIds: Record<number, Id<"deployments">> = {};
    let previewId!: Id<"previews">;
    const previewIosIds: Record<number, Id<"deployments">> = {};
    let urlOnlyIosId!: Id<"deployments">;
    let androidId!: Id<"deployments">;
    let webId!: Id<"deployments">;
    let otaId!: Id<"deployments">;
    let buildingId!: Id<"deployments">;
    let erroredId!: Id<"deployments">;

    await t.run(async (ctx) => {
      for (let runId = 101; runId <= 107; runId++) {
        iosIds[runId] = await ctx.db.insert("deployments", {
          appId,
          platform: "ios",
          commitSha: `sha-${runId}`,
          type: "native",
          state: {
            kind: "success",
            runId,
            updatedAt: runId * 1000,
            artifacts: [{ fileId: `file_ios_${runId}`, name: `Orbit-${runId}.ipa` }],
          },
        });
      }

      // A URL-only iOS success build (no B2 artifacts) must NOT consume one of the 5 retained B2 slots.
      urlOnlyIosId = await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "sha-url-only",
        type: "native",
        state: {
          kind: "success",
          runId: 109,
          updatedAt: 109_000,
          url: "https://testflight.apple.com/join/abc",
        },
      });

      androidId = await ctx.db.insert("deployments", {
        appId,
        platform: "android",
        commitSha: "sha-and-1",
        type: "native",
        state: {
          kind: "success",
          runId: 50,
          updatedAt: 50_000,
          artifacts: [{ fileId: "file_android_50", name: "Orbit.apk" }],
        },
      });

      webId = await ctx.db.insert("deployments", {
        appId,
        platform: "web",
        commitSha: "sha-web-1",
        type: "native",
        state: {
          kind: "success",
          runId: 51,
          updatedAt: 51_000,
          url: "https://prod-orbit.convex.site",
          artifacts: [{ fileId: "file_web_51", name: "bundle.zip" }],
        },
      });

      otaId = await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "sha-ota-1",
        type: "ota",
        state: {
          kind: "success",
          runId: 52,
          updatedAt: 52_000,
          artifacts: [{ fileId: "file_ota_52", name: "ota.zip" }],
        },
      });

      buildingId = await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "sha-building-1",
        type: "native",
        state: {
          kind: "building",
          runId: 53,
          updatedAt: 53_000,
          staleAt: Date.now() + 2 * 60 * 60_000,
          artifacts: [{ fileId: "file_building_53", name: "InFlight.ipa" }],
        },
      });

      erroredId = await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "sha-err-1",
        type: "native",
        state: {
          kind: "error",
          runId: 54,
          updatedAt: 54_000,
          errorMessage: "xcodebuild failed",
        },
      });

      // Separate preview bucket with 6 iOS builds (tested via pruneAll below).
      previewId = await ctx.db.insert("previews", {
        appId,
        slug: "feat-prev",
        branch: "feat/prev",
        hostname: "feat-prev--orbit.disposabl.xyz",
        state: {
          kind: "archived",
          siteUrl: "https://prev-orbit.convex.site",
          archivedAt: Date.now(),
        },
      });
      for (let runId = 201; runId <= 206; runId++) {
        previewIosIds[runId] = await ctx.db.insert("deployments", {
          appId,
          previewId,
          platform: "ios",
          commitSha: `prev-sha-${runId}`,
          type: "native",
          state: {
            kind: "success",
            runId,
            updatedAt: runId * 1000,
            artifacts: [{ fileId: `file_prev_ios_${runId}`, name: `Prev-${runId}.ipa` }],
          },
        });
      }
    });

    // Complete an 8th production iOS native build through the real production entrypoints:
    // reportJob(building) -> generateUploadUrls (GitHub OIDC) -> reportJob(success) -> scheduleArtifactRetention.
    await t.mutation(internal.deployments.internal.reportJob, {
      event: {
        repositoryId: 9001,
        installationId: "101",
        commitSha: "sha-108",
        runId: 108,
        createdAt: 108_000,
        updatedAt: 108_000,
        platforms: ["ios"],
        type: "native",
        status: "building",
      },
    });

    await t
      .withIdentity({
        issuer: GITHUB_ACTIONS_ISSUER,
        subject: "repo:acme/orbit:ref:refs/heads/main",
        event_name: "push",
        ref: "refs/heads/main",
        repository: "acme/orbit",
        repository_id: "9001",
        run_id: "108",
        workflow_ref: "acme/orbit/.github/workflows/pipeline.yml@refs/heads/main",
        sha: "sha-108",
      })
      .mutation(api.deployments.index.generateUploadUrls, { platform: "ios" });

    await t.mutation(internal.deployments.internal.reportJob, {
      event: {
        repositoryId: 9001,
        installationId: "101",
        commitSha: "sha-108",
        runId: 108,
        createdAt: 108_000,
        updatedAt: 108_500,
        platforms: ["ios"],
        type: "native",
        status: "success",
      },
    });

    // Drain zero-delay scheduled jobs (pruneForTarget -> deleteFiles) without advancing 2 hours to building TIMEOUT.
    const flushImmediateScheduled = async () => {
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(10);
        await t.finishInProgressScheduledFunctions();
      }
    };

    await flushImmediateScheduled();

    const newestRow = await t.run((ctx) =>
      ctx.db
        .query("deployments")
        .withIndex("by_commit", (q) =>
          q
            .eq("appId", appId)
            .eq("previewId", undefined)
            .eq("commitSha", "sha-108")
            .eq("platform", "ios")
            .eq("type", "native"),
        )
        .unique(),
    );
    expect(newestRow).not.toBeNull();
    iosIds[108] = newestRow!._id;

    expect(MAX_RETAINED_NATIVE_BUILDS).toBe(5);

    // Newest 5 downloadable iOS builds (104..108) retained; oldest 3 (101..103) pruned.
    for (const runId of [104, 105, 106, 107, 108]) {
      const row = await t.run((ctx) => ctx.db.get("deployments", iosIds[runId]));
      expect(row?.state.kind).toBe("success");
      if (row?.state.kind === "success") {
        expect(row.state.artifacts?.map((a) => a.fileId)).toEqual([`file_ios_${runId}`]);
      }
      expect(
        await t.query(internal.deployments.internal.resolveDownloadOwner, {
          fileId: `file_ios_${runId}`,
          appId,
          userId: ownerId,
        }),
      ).toEqual({ kind: "ok", ownerId });
    }

    for (const runId of [101, 102, 103]) {
      const row = await t.run((ctx) => ctx.db.get("deployments", iosIds[runId]));
      expect(row?.state.kind).toBe("success");
      if (row?.state.kind === "success") {
        expect(row.state.artifacts).toBeUndefined();
      }
      expect(
        await t.query(internal.deployments.internal.resolveDownloadOwner, {
          fileId: `file_ios_${runId}`,
          appId,
          userId: ownerId,
        }),
      ).toBeNull();
    }

    const deletedProdFiles = deletedBatches.flatMap((b) => b.fileIds).sort();
    expect(deletedProdFiles).toEqual(["file_ios_101", "file_ios_102", "file_ios_103"]);
    expect(deletedBatches.every((b) => b.userId === ownerId)).toBe(true);

    // Non-target rows and preview bucket are completely untouched by production iOS retention.
    const [urlOnly, android, web, ota, building, errored] = await t.run((ctx) =>
      Promise.all([
        ctx.db.get("deployments", urlOnlyIosId),
        ctx.db.get("deployments", androidId),
        ctx.db.get("deployments", webId),
        ctx.db.get("deployments", otaId),
        ctx.db.get("deployments", buildingId),
        ctx.db.get("deployments", erroredId),
      ]),
    );
    expect(urlOnly?.state.kind === "success" && urlOnly.state.url).toBe(
      "https://testflight.apple.com/join/abc",
    );
    expect(android?.state.kind === "success" && android.state.artifacts?.[0]?.fileId).toBe(
      "file_android_50",
    );
    expect(web?.state.kind === "success" && web.state.artifacts?.[0]?.fileId).toBe("file_web_51");
    expect(ota?.state.kind === "success" && ota.state.artifacts?.[0]?.fileId).toBe("file_ota_52");
    expect(building?.state.kind === "building" && building.state.artifacts?.[0]?.fileId).toBe(
      "file_building_53",
    );
    expect(errored?.state.kind).toBe("error");

    // Re-running pruneForTarget is idempotent and schedules no additional deletes.
    deletedBatches.length = 0;
    const secondRun = await t.mutation(internal.deployments.retention.pruneForTarget, {
      appId,
      platform: "ios",
    });
    expect(secondRun).toEqual({ kept: 5, pruned: 0, more: false });
    await flushImmediateScheduled();
    expect(deletedBatches).toEqual([]);

    // Daily pruneAll backfills the preview bucket too (pruning oldest preview build 201 while keeping 202..206).
    const sweepRes = await t.mutation(internal.deployments.retention.pruneAll, {});
    expect(sweepRes.scannedApps).toBe(1);
    await flushImmediateScheduled();

    expect(deletedBatches.flatMap((b) => b.fileIds)).toEqual(["file_prev_ios_201"]);
    const prunedPreviewRow = await t.run((ctx) => ctx.db.get("deployments", previewIosIds[201]));
    expect(prunedPreviewRow?.state.kind).toBe("success");
    if (prunedPreviewRow?.state.kind === "success") {
      expect(prunedPreviewRow.state.artifacts).toBeUndefined();
    }
    const keptPreviewRow = await t.run((ctx) => ctx.db.get("deployments", previewIosIds[202]));
    expect(
      keptPreviewRow?.state.kind === "success" && keptPreviewRow.state.artifacts?.[0]?.fileId,
    ).toBe("file_prev_ios_202");
    expect(
      await t.query(internal.deployments.internal.resolveDownloadOwner, {
        fileId: "file_prev_ios_201",
        appId,
        userId: ownerId,
      }),
    ).toBeNull();
  });
});

describe("sandbox template isolation across deployments", () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONVEX_CLOUD_URL",
    "DISPOSABL_SANDBOX_SNAPSHOT",
    "BOAT_API_KEY",
    "CUBICLE_API_KEY",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = "https://example.convex.site";
    delete process.env.DISPOSABL_SANDBOX_SNAPSHOT;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("resolves canonical snapshot on production and isolated snapshot + Cubicle box name on PR previews", () => {
    const prodUrl = `https://${PROD_CONVEX_DEPLOYMENT}.convex.cloud`;
    const previewUrl = "https://happy-otter-42.convex.cloud";

    expect(deploymentSlugFromCloudUrl(prodUrl)).toBe(PROD_CONVEX_DEPLOYMENT);
    expect(deploymentSlugFromCloudUrl(previewUrl)).toBe("happy-otter-42");
    expect(deploymentSlugFromCloudUrl("https://happy-otter-42.eu-west-1.convex.cloud/")).toBe(
      "happy-otter-42",
    );
    expect(deploymentSlugFromCloudUrl("http://127.0.0.1:3210")).toBeNull();
    expect(deploymentSlugFromCloudUrl(undefined)).toBeNull();

    expect(isProductionConvexDeployment(prodUrl)).toBe(true);
    expect(isProductionConvexDeployment(previewUrl)).toBe(false);
    expect(isProductionConvexDeployment("https://test.convex.cloud")).toBe(false);
    expect(isProductionConvexDeployment(undefined)).toBe(false);

    // Production keeps canonical snapshot and allows scheduled refreshes.
    expect(resolveSandboxSnapshot(prodUrl)).toBe(SANDBOX_SNAPSHOT);
    expect(cubicleTemplateBoxName(resolveSandboxSnapshot(prodUrl))).toBe(
      "disposabl-template-disposabl-environment",
    );
    expect(shouldAutoRefreshTemplates(prodUrl)).toBe(true);

    // PR preview resolves an isolated snapshot name and distinct Cubicle box name, and skips cron refresh.
    const previewSnapshot = resolveSandboxSnapshot(previewUrl);
    expect(previewSnapshot).toBe("disposabl-env-happy-otter-42");
    const previewBoxName = cubicleTemplateBoxName(previewSnapshot);
    expect(previewBoxName).toBe("disposabl-template-disposabl-env-happy-otter-42");
    expect(previewBoxName).not.toBe("disposabl-template-disposabl-environment");
    expect(previewBoxName.length).toBeLessThanOrEqual(63);
    expect(shouldAutoRefreshTemplates(previewUrl)).toBe(false);

    // Very long deployment slug still respects Cubicle's 63-char box name limit.
    const longSnapshot = resolveSandboxSnapshot(
      "https://extraordinarily-loquacious-chinchilla-1234567890.convex.cloud",
    );
    const longBoxName = cubicleTemplateBoxName(longSnapshot);
    expect(longBoxName.length).toBeLessThanOrEqual(63);
    expect(longBoxName).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);

    // Explicit non-prod override enables refresh on preview; pointing override at prod snapshot still fails closed.
    expect(resolveSandboxSnapshot(previewUrl, "Staging_Box_1")).toBe("staging-box-1");
    expect(shouldAutoRefreshTemplates(previewUrl, "Staging_Box_1")).toBe(true);
    expect(shouldAutoRefreshTemplates(previewUrl, SANDBOX_SNAPSHOT)).toBe(false);

    // Empty / non-cloud URLs fail closed for cron refresh.
    expect(shouldAutoRefreshTemplates(undefined)).toBe(false);
    expect(shouldAutoRefreshTemplates("")).toBe(false);
    expect(shouldAutoRefreshTemplates("https://test.convex.cloud")).toBe(false);
  });

  test("refreshBoatTemplate and refreshCubicleTemplate skip immediately on PR preview deployments without outbound calls", async () => {
    const { t } = setupTest();
    process.env.CONVEX_CLOUD_URL = "https://happy-otter-42.convex.cloud";
    process.env.BOAT_API_KEY = "boat_live_dummy_key";
    process.env.CUBICLE_API_KEY = "cubicle_live_dummy_key";

    expect(getActiveSnapshot()).toBe("disposabl-env-happy-otter-42");
    expect(sandboxRefFor("user_123")).toEqual({
      ownerId: "user_123",
      key: "user_123:disposabl-env-happy-otter-42",
    });

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    expect(await t.action(internal.agent.sandbox.refreshBoatTemplate, {})).toEqual({
      provider: "boat",
      skipped: true,
      reason: "non_production_deployment",
    });
    expect(await t.action(internal.agent.sandbox.refreshCubicleTemplate, {})).toEqual({
      provider: "cubicle",
      skipped: true,
      reason: "non_production_deployment",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("resolveBoatCreateSnapshot falls back to read-only SANDBOX_SNAPSHOT on fresh previews and uses isolated snapshot when ready", async () => {
    const dummyCtx = {} as never;
    const boatErr = (status: number, code: string) =>
      new ConvexError({ boat: true, status, code, message: code });

    // Production returns SANDBOX_SNAPSHOT directly without querying getSnapshot.
    const prodSpy = vi.fn();
    expect(
      await resolveBoatCreateSnapshot(dummyCtx, {
        activeSnapshot: SANDBOX_SNAPSHOT,
        getSnapshot: prodSpy,
      }),
    ).toBe(SANDBOX_SNAPSHOT);
    expect(prodSpy).not.toHaveBeenCalled();

    // Fresh PR preview whose isolated snapshot does not exist (404 not_found or snapshot_not_found) falls back cleanly.
    for (const code of ["not_found", "snapshot_not_found"]) {
      const checked: string[] = [];
      expect(
        await resolveBoatCreateSnapshot(dummyCtx, {
          activeSnapshot: "disposabl-env-happy-otter-42",
          getSnapshot: async (name) => {
            checked.push(name);
            throw boatErr(404, code);
          },
        }),
      ).toBe(SANDBOX_SNAPSHOT);
      expect(checked).toEqual(["disposabl-env-happy-otter-42"]);
    }

    // Isolated snapshot still saving or failed falls back to immutable SANDBOX_SNAPSHOT.
    expect(
      await resolveBoatCreateSnapshot(dummyCtx, {
        activeSnapshot: "disposabl-env-happy-otter-42",
        getSnapshot: async () => ({ status: "saving" }),
      }),
    ).toBe(SANDBOX_SNAPSHOT);

    // Isolated snapshot that is ready is used directly.
    expect(
      await resolveBoatCreateSnapshot(dummyCtx, {
        activeSnapshot: "disposabl-env-happy-otter-42",
        getSnapshot: async () => ({ status: "ready" }),
      }),
    ).toBe("disposabl-env-happy-otter-42");

    // Transient server errors (500) are propagated rather than silently swallowed.
    await expect(
      resolveBoatCreateSnapshot(dummyCtx, {
        activeSnapshot: "disposabl-env-happy-otter-42",
        getSnapshot: async () => {
          throw boatErr(500, "internal_error");
        },
      }),
    ).rejects.toThrow();
  });

  test("ensureBoat boots fresh PR preview from read-only SANDBOX_SNAPSHOT fallback, clears creating record on race, and prefers isolated snapshot when ready", async () => {
    process.env.CONVEX_CLOUD_URL = "https://happy-otter-42.convex.cloud";
    const boatErr = (status: number, code: string) =>
      new ConvexError({ boat: true, status, code, message: code });

    const runEnsureBoat = async (mode: "missing" | "ready" | "race_deleted_before_create") => {
      const events: string[] = [];
      const ref = sandboxRefFor("user_preview_1");
      expect(ref.key).toBe("user_preview_1:disposabl-env-happy-otter-42");

      const fakeCtx = {
        runQuery: async () => null,
        runAction: async (fnRef: unknown, args: Record<string, unknown>) => {
          const name = String(
            (fnRef as { [key: symbol]: unknown })?.[Symbol.for("functionName")] ?? "",
          );
          if (name.includes("getSnapshot") || "name" in args) {
            events.push(`getSnapshot:${String(args.name)}`);
            if (mode === "missing") throw boatErr(404, "not_found");
            return { name: args.name, status: "ready" };
          }
          if ("options" in args) {
            const from = String((args.options as { from?: string }).from ?? "");
            events.push(`create:${from}`);
            if (mode === "race_deleted_before_create" && from !== SANDBOX_SNAPSHOT) {
              throw boatErr(404, "snapshot_not_found");
            }
            return { sandboxId: "sb_123", state: "ready" };
          }
          if (!("command" in args) && "ownerId" in args && "key" in args) {
            events.push(`destroy:${String(args.key)}`);
            return null;
          }
          return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
        },
      } as never;

      const res = await ensureBoat(
        fakeCtx,
        ref,
        async () => false,
        async () => {},
      );
      expect(res.ready).toBe(true);
      return events;
    };

    expect(await runEnsureBoat("missing")).toEqual([
      "getSnapshot:disposabl-env-happy-otter-42",
      `create:${SANDBOX_SNAPSHOT}`,
    ]);
    expect(await runEnsureBoat("ready")).toEqual([
      "getSnapshot:disposabl-env-happy-otter-42",
      "create:disposabl-env-happy-otter-42",
    ]);
    // On create-time 404 race, boat.destroy clears the unlinked creating record before retrying fallback create.
    expect(await runEnsureBoat("race_deleted_before_create")).toEqual([
      "getSnapshot:disposabl-env-happy-otter-42",
      "create:disposabl-env-happy-otter-42",
      "destroy:user_preview_1:disposabl-env-happy-otter-42",
      `create:${SANDBOX_SNAPSHOT}`,
    ]);
  });

  test("purgeUserSandboxes cleans up all deployment-local Boat rows (including legacy keys) while isolating Cubicle legacy purges to production", async () => {
    const setupPurgeTest = (listedBoatKeys: string[]) => {
      const { t } = setupTest();
      const destroyedBoatKeys: string[] = [];
      t.registerComponent("boat", defineSchema({}), {
        "./_generated/api.js": async () => ({}),
        "./sandboxes.ts": async () => ({
          list: queryGeneric({
            args: {
              ownerId: v.string(),
              labels: v.optional(v.record(v.string(), v.string())),
              limit: v.optional(v.number()),
            },
            handler: async (_ctx, { ownerId }) =>
              listedBoatKeys.map((key) => ({ ownerId, key, state: "archived", updatedAt: 1000 })),
          }),
        }),
        "./lifecycle.ts": async () => ({
          destroy: actionGeneric({
            args: { ownerId: v.string(), key: v.string() },
            handler: async (_ctx, { key }) => {
              destroyedBoatKeys.push(key);
              return null;
            },
          }),
        }),
      });
      return { t, destroyedBoatKeys };
    };

    // 1. PR preview deployment: purges ALL deployment-local Boat sandboxes (active + legacy + prior custom override),
    //    but NEVER touches legacy `disposabl-environment` Cubicle boxes in the shared org namespace.
    process.env.CONVEX_CLOUD_URL = "https://happy-otter-42.convex.cloud";
    process.env.BOAT_API_KEY = "boat_key";
    process.env.CUBICLE_API_KEY = "cubicle_key";
    delete process.env.DISPOSABL_SANDBOX_SNAPSHOT;

    const previewSetup = setupPurgeTest(["user_prev:old-custom-snap"]);
    const previewUserId = await previewSetup.t.run((ctx) => ctx.db.insert("users", {}));
    const previewCubicleLookups: string[] = [];
    const previewCubicleDeletes: string[] = [];
    const prodLegacyBox = cubicleBoxName(previewUserId, `${previewUserId}:${SANDBOX_SNAPSHOT}`);
    const prodLegacyV2Box = cubicleBoxName(
      previewUserId,
      `v2:${previewUserId}:${SANDBOX_SNAPSHOT}`,
    );
    const previewActiveBox = cubicleBoxName(
      previewUserId,
      `${previewUserId}:disposabl-env-happy-otter-42`,
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const boxMatch = /\/v1\/boxes\/([^/?]+)/.exec(url);
      const boxRef = boxMatch ? decodeURIComponent(boxMatch[1]) : "";
      if (method === "GET") {
        previewCubicleLookups.push(boxRef);
        if (boxRef === previewActiveBox) {
          return Response.json({
            id: "box_preview_active",
            name: previewActiveBox,
            state: "paused",
            labels: { owner: previewUserId },
          });
        }
        return Response.json(
          { error: { code: "not_found", message: "Not found" } },
          { status: 404 },
        );
      }
      if (method === "DELETE") {
        previewCubicleDeletes.push(boxRef);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    await previewSetup.t.action(internal.agent.sandbox.purgeUserSandboxes, {
      userId: previewUserId,
    });

    expect(previewSetup.destroyedBoatKeys.sort()).toEqual(
      [
        `${previewUserId}:disposabl-env-happy-otter-42`,
        `v2:${previewUserId}:disposabl-env-happy-otter-42`,
        `${previewUserId}:${SANDBOX_SNAPSHOT}`,
        `v2:${previewUserId}:${SANDBOX_SNAPSHOT}`,
        "user_prev:old-custom-snap",
      ].sort(),
    );
    expect(previewCubicleDeletes).toEqual(["box_preview_active"]);
    expect(previewCubicleLookups).not.toContain(prodLegacyBox);
    expect(previewCubicleLookups).not.toContain(prodLegacyV2Box);

    // 2. Production deployment (even with DISPOSABL_SANDBOX_SNAPSHOT override): purges BOTH active AND legacy Cubicle boxes.
    process.env.CONVEX_CLOUD_URL = `https://${PROD_CONVEX_DEPLOYMENT}.convex.cloud`;
    process.env.DISPOSABL_SANDBOX_SNAPSHOT = "prod-v2";

    const prodSetup = setupPurgeTest([]);
    const prodUserId = await prodSetup.t.run((ctx) => ctx.db.insert("users", {}));
    const prodCubicleLookups: string[] = [];
    const prodCubicleDeletes: string[] = [];
    const prodActiveBox = cubicleBoxName(prodUserId, `${prodUserId}:prod-v2`);
    const prodOldBox = cubicleBoxName(prodUserId, `${prodUserId}:${SANDBOX_SNAPSHOT}`);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const boxMatch = /\/v1\/boxes\/([^/?]+)/.exec(url);
      const boxRef = boxMatch ? decodeURIComponent(boxMatch[1]) : "";
      if (method === "GET") {
        prodCubicleLookups.push(boxRef);
        if (boxRef === prodActiveBox || boxRef === prodOldBox) {
          return Response.json({
            id: `id_${boxRef}`,
            name: boxRef,
            state: "paused",
            labels: { owner: prodUserId },
          });
        }
        return Response.json(
          { error: { code: "not_found", message: "Not found" } },
          { status: 404 },
        );
      }
      if (method === "DELETE") {
        prodCubicleDeletes.push(boxRef);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    await prodSetup.t.action(internal.agent.sandbox.purgeUserSandboxes, { userId: prodUserId });

    expect(prodCubicleLookups).toContain(prodActiveBox);
    expect(prodCubicleLookups).toContain(prodOldBox);
    expect(prodCubicleDeletes.sort()).toEqual([`id_${prodActiveBox}`, `id_${prodOldBox}`].sort());
  });
});
