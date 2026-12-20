import {
  advanceTime,
  listHistoryOf,
  listWorkerJobs,
  register as registerStateMachines,
  runAsInternal,
} from "@convex-dev/state-machines/test";
import { DESKTOP_REQUEST_LIFETIME_MS } from "@disposabl/kit/server/auth/desktop";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { CONNECTION_FLOW_TTL_MS } from "../convex/connections/machine";
import { GITHUB_ACTIONS_ISSUER } from "../convex/constants";
import { DEPLOYMENT_STALE_TIMEOUT_MS } from "../convex/deployments/machine";
import { agentThread, machines } from "../convex/machines";
import publishingSchema from "../convex/components/publishing/schema";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const publishingModules = import.meta.glob("../convex/components/publishing/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockFilesModules = {
  "./_generated/api.js": async () => ({}),
  "./lib.ts": async () => ({
    generateUploadUrl: mutationGeneric({
      args: { userId: v.string(), disposition: v.string(), contentType: v.string() },
      handler: async (_ctx, { disposition, contentType }) => ({
        method: "PUT",
        fileId: "file_native_1",
        contentType,
        disposition,
        url: "https://s3.us-west-004.backblazeb2.com/disposabl-builds/file_native_1?sig=test",
      }),
    }),
    deleteFiles: mutationGeneric({
      args: { userId: v.string(), fileIds: v.array(v.string()) },
      handler: async (_ctx, { fileIds }) => fileIds.length,
    }),
  }),
};

function setupTest() {
  const t = convexTest(schema, modules);
  const stateMachines = registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("files", defineSchema({}), mockFilesModules);
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return { t, stateMachines };
}

function fakeBytes(length: number, fill = 7) {
  const bytes = new Uint8Array(length);
  bytes.fill(fill);
  return bytes.buffer;
}

describe("disposabl native state machines end-to-end", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("connectionFlow: start -> supersede -> claim -> complete -> expire timer", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));

    const flow1 = await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "github",
      stateHash: "hash-1",
    });
    const flow2 = await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "github",
      stateHash: "hash-2",
    });

    const row1 = await t.run((ctx) => ctx.db.get("connectionFlows", flow1));
    expect(row1?.state).toEqual({ kind: "superseded" });

    await expect(
      t.mutation(internal.connections.flows.claim, { provider: "github", stateHash: "hash-1" }),
    ).rejects.toThrow(/expired/i);

    const claimed = await t.mutation(internal.connections.flows.claim, {
      provider: "github",
      stateHash: "hash-2",
    });
    expect(claimed).toEqual({ flowId: flow2, userId });

    await expect(
      t.mutation(internal.connections.flows.claim, { provider: "github", stateHash: "hash-2" }),
    ).rejects.toThrow(/expired/i);

    await t.mutation(internal.connections.flows.save, {
      flowId: flow2,
      connection: {
        github: {
          owner: "acme",
          installationId: "999",
          member: { id: 42, login: "alice" },
        },
      },
    });

    const completedRow = await t.run((ctx) => ctx.db.get("connectionFlows", flow2));
    expect(completedRow?.state.kind).toBe("completed");
    const savedConn = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(savedConn?.github?.owner).toBe("acme");

    const history = await listHistoryOf(t, stateMachines, "connectionFlow", flow2);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->pending:START",
      "pending->claimed:CLAIM",
      "claimed->completed:COMPLETE",
    ]);

    const flow3 = await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "convex",
      stateHash: "hash-3",
    });
    await advanceTime(t, CONNECTION_FLOW_TTL_MS + 1_000);
    const expiredRow = await t.run((ctx) => ctx.db.get("connectionFlows", flow3));
    expect(expiredRow?.state).toEqual({ kind: "expired" });
    expect(await listWorkerJobs(t)).toEqual([]);
  });

  test("deployments + linked previews: webhooks, commit sync, artifacts, OTA fallback, restart deadline, timeout recovery & purge", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Demo App",
        slug: "demo-app",
        platforms: ["web", "ios", "android"],
        githubOwner: "acme",
        githubInstallationId: "123",
        githubRepoName: "demo-app",
        githubRepositoryId: 777,
        convexProjectId: 888,
      }),
    );

    const t0 = Date.now();
    // 1. Preview commit 1 starts -> creates preview (pending) + web deployment (pending)
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-1",
        runCreatedAt: t0,
        runId: 10,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0,
        finished: false,
      },
    });

    const previewList1 = await authed.query(api.previews.index.list, { appId });
    expect(previewList1).toHaveLength(1);
    expect(previewList1[0]!.preview.status).toBe("pending");
    expect((await t.run((ctx) => ctx.db.get("apps", appId)))?.activePreviewCount).toBe(1);
    expect(previewList1[0]!.deployments[0]!.status).toBe("pending");
    const previewId = previewList1[0]!.preview._id;
    const webDep1Id = previewList1[0]!.deployments[0]!._id;

    // 2. Commit 1 succeeds -> linked preview moves pending -> published
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-1",
        runId: 10,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 1000,
        finished: false,
        job: { platforms: ["web"], createdAt: t0 + 500, type: "native", status: "building" },
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-1",
        runId: 10,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 2000,
        finished: false,
        job: {
          platforms: ["web"],
          createdAt: t0 + 500,
          type: "native",
          status: "success",
          url: "https://demo.convex.site",
        },
      },
    });
    expect((await authed.query(api.previews.index.list, { appId }))[0]!.preview.status).toBe("published");

    // 3. Stale out-of-order error webhook is safely rejected
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-1",
        runId: 10,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 1500,
        finished: false,
        job: {
          platforms: ["web"],
          createdAt: t0 + 500,
          type: "native",
          status: "error",
          errorMessage: "Stale failure",
        },
      },
    });
    expect((await t.run((ctx) => ctx.db.get("deployments", webDep1Id)))?.state.kind).toBe("success");

    // 4. New commit 2 pushed to same preview -> preview transitions published -> pending!
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-2",
        runCreatedAt: t0 + 3000,
        runId: 11,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 3000,
        finished: false,
      },
    });
    expect((await authed.query(api.previews.index.list, { appId }))[0]!.preview.status).toBe("pending");

    // Restarting pending commit-2 with run 12 refreshes its staleAt deadline
    vi.setSystemTime(t0 + 30 * 60_000);
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-2",
        runCreatedAt: t0 + 30 * 60_000,
        runId: 12,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 30 * 60_000,
        finished: false,
      },
    });
    const commit2Row = await t.run((ctx) =>
      ctx.db
        .query("deployments")
        .withIndex("by_commit", (q) =>
          q.eq("appId", appId).eq("previewId", previewId).eq("commitSha", "commit-2").eq("platform", "web").eq("type", "native"),
        )
        .unique(),
    );
    expect(commit2Row?.state.kind).toBe("pending");
    if (commit2Row?.state.kind === "pending") {
      expect(commit2Row.state.staleAt).toBe(t0 + 30 * 60_000 + DEPLOYMENT_STALE_TIMEOUT_MS);
    }

    // 5. Archive preview -> newer workflow run does NOT un-archive it (ignore link!)
    expect(await t.mutation(internal.previews.internal.archive, { previewId })).toBe(true);
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "commit-2",
        runId: 12,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 30 * 60_000 + 2000,
        finished: false,
        job: {
          platforms: ["web"],
          createdAt: t0 + 30 * 60_000 + 1000,
          type: "native",
          status: "success",
          url: "https://demo2.convex.site",
        },
      },
    });
    expect((await t.run((ctx) => ctx.db.get("previews", previewId)))?.state.kind).toBe("archived");
    expect((await t.run((ctx) => ctx.db.get("apps", appId)))?.activePreviewCount).toBe(0);

    // 6. Production run: native iOS upload + OTA in-flight preserves native download URL + timeout recovery
    const tProd = Date.now();
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-1",
        runCreatedAt: tProd,
        runId: 20,
        updatedAt: tProd,
        finished: false,
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-1",
        runId: 20,
        updatedAt: tProd + 1000,
        finished: false,
        job: { platforms: ["ios"], createdAt: tProd + 500, type: "native", status: "building" },
      },
    });

    const oidc = t.withIdentity({
      issuer: GITHUB_ACTIONS_ISSUER,
      event_name: "push",
      ref: "refs/heads/main",
      repository: "acme/demo-app",
      repository_id: "777",
      run_id: "20",
      workflow_ref: "acme/demo-app/.github/workflows/pipeline.yml@refs/heads/main",
      sha: "main-1",
    } as any);
    const uploads = await oidc.mutation(api.deployments.index.generateUploadUrls, { platform: "ios" });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.extension).toBe("ipa");

    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-1",
        runId: 20,
        updatedAt: tProd + 2000,
        finished: false,
        job: { platforms: ["ios"], createdAt: tProd + 500, type: "native", status: "success" },
      },
    });
    const cachedApp = await t.run((ctx) => ctx.db.get("apps", appId));
    expect(cachedApp?.latestDeployments?.find((d) => d.platform === "ios")?.status).toBe("success");
    const appSummaries = await authed.query(api.apps.index.list, {});
    expect(appSummaries).toHaveLength(1);
    expect(appSummaries[0]!.activePreviewCount).toBe(0);
    expect(appSummaries[0]!.deployments.find((d) => d.platform === "ios")?.status).toBe("success");

    // Next commit runs OTA for iOS while native iOS is skipped -> in-flight OTA still exposes native IPA URL!
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-2",
        runCreatedAt: tProd + 5000,
        runId: 21,
        updatedAt: tProd + 5000,
        finished: false,
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-2",
        runId: 21,
        updatedAt: tProd + 5500,
        finished: false,
        job: { platforms: ["ios"], createdAt: tProd + 5200, type: "native", status: "skipped" },
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-2",
        runId: 21,
        updatedAt: tProd + 5600,
        finished: false,
        job: { platforms: ["ios"], createdAt: tProd + 5300, type: "ota", status: "building" },
      },
    });

    const appMidOta = await authed.query(api.apps.index.get, { appId });
    const iosMidOta = appMidOta?.deployments.find((d) => d.platform === "ios");
    expect(iosMidOta?.type).toBe("ota");
    expect(iosMidOta?.status).toBe("building");
    expect(iosMidOta?.url).toContain("/download?file=file_native_1");

    // 7. Pending Android times out after 2 hours, then recovers cleanly when late GitHub success arrives!
    await advanceTime(t, DEPLOYMENT_STALE_TIMEOUT_MS + 10_000);
    const androidTimedOut = (await authed.query(api.apps.index.get, { appId }))?.deployments.find(
      (d) => d.platform === "android",
    );
    expect(androidTimedOut?.status).toBe("failed");
    expect(await listWorkerJobs(t)).toEqual([]);

    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main-2",
        runId: 21,
        updatedAt: Date.now(),
        finished: false,
        job: { platforms: ["android"], createdAt: tProd + 5200, type: "native", status: "success" },
      },
    });
    const androidRecovered = (await authed.query(api.apps.index.get, { appId }))?.deployments.find(
      (d) => d.platform === "android",
    );
    expect(androidRecovered?.status).toBe("success");

    // 8. History & purge
    const previewHistory = await listHistoryOf(t, stateMachines, "preview", previewId);
    expect(previewHistory.filter((h) => h.from !== h.to).map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->pending:CREATE",
      "pending->published:WEB_PUBLISHED",
      "published->pending:SYNC_PENDING",
      "pending->archived:ARCHIVE",
    ]);

    const purged = await t.mutation(internal.apps.internal.purgeRecords, { userId, appId });
    expect(purged.done).toBe(true);
    expect(purged.deletedDeployments).toBeGreaterThanOrEqual(8);
    expect(purged.deletedPreviews).toBe(1);
    expect(purged.deletedFiles).toBe(1);
  });

  test("agentThread: idle -> running -> stopping -> handoff steered -> complete + internal-only viewer", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const threadRowId = await t.run((ctx) =>
      runAsInternal(machines, ctx, async (inner) => {
        const created = await agentThread.create(
          inner,
          {
            userId,
            threadId: "thread-1",
            lastInputTokens: 0,
            lastCachedInputTokens: 0,
            lastOutputTokens: 0,
            lastCostUsd: 0,
            totalInputTokens: 0,
            totalCachedInputTokens: 0,
            totalOutputTokens: 0,
            totalCostUsd: 0,
          },
          { type: "CREATE" },
        );
        await agentThread.send(inner, created.id, {
          type: "START_TURN",
          workflowId: "wf-1",
          activeOrder: 1,
        });
        return created.id;
      }),
    );

    expect(await authed.query(api.agent.index.getStatus, {})).toEqual({
      threadId: "thread-1",
      isActive: true,
      activeOrder: 1,
    });

    await t.mutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: 3 });
    expect((await authed.query(api.agent.index.getStatus, {})).activeOrder).toBe(3);

    // Backwards order is rejected
    await t.mutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: 2 });
    expect((await authed.query(api.agent.index.getStatus, {})).activeOrder).toBe(3);

    // Stop -> message sent while stopping -> HANDOFF_STEERED transitions stopping -> running (not dropped!)
    await t.run((ctx) =>
      runAsInternal(machines, ctx, async (inner) => {
        await agentThread.send(inner, threadRowId, { type: "REQUEST_STOP", stoppedThroughOrder: 3 });
        const wrongWf = await agentThread.trySend(inner, threadRowId, { type: "COMPLETE_TURN", workflowId: "wf-old" });
        expect(wrongWf.status).toBe("rejected");
        await agentThread.send(inner, threadRowId, {
          type: "HANDOFF_STEERED",
          workflowId: "wf-1",
          nextWorkflowId: "wf-2",
          activeOrder: 4,
        });
        await agentThread.send(inner, threadRowId, { type: "COMPLETE_TURN", workflowId: "wf-2" });
      }),
    );

    expect(await authed.query(api.agent.index.getStatus, {})).toEqual({
      threadId: "thread-1",
      isActive: false,
      activeOrder: null,
    });

    const history = await listHistoryOf(t, stateMachines, "agentThread", threadRowId);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->idle:CREATE",
      "idle->running:START_TURN",
      "running->running:ADVANCE_ORDER",
      "running->stopping:REQUEST_STOP",
      "stopping->running:HANDOFF_STEERED",
      "running->idle:COMPLETE_TURN",
    ]);

    // Viewer is strictly internal-only (never exposed on public `api`)
    expect("viewer" in api).toBe(false);
    const overview = await t.query(internal.viewer.getOverview, {});
    expect(overview?.machines.map((m) => m.name).sort()).toEqual([
      "agentThread",
      "appDomain",
      "connectionFlow",
      "deployment",
      "desktopRequest",
      "preview",
    ]);

    expect(await t.mutation(internal.agent.internal.resetThread, { userId })).toBe(true);
    expect(await t.run((ctx) => ctx.db.get("agentThreads", threadRowId))).toBeNull();
  });

  test("desktopRequest: start -> approve (normalized code) -> collect and expiry timer", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const started = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 6) });
    const sealed = fakeBytes(256, 8);
    const formattedCode = `${started.code.slice(0, 4).toLowerCase()}-${started.code.slice(4).toLowerCase()}`;
    expect(
      await authed.mutation(api.auth.approveDesktop, { id: started.id, code: formattedCode, sealed }),
    ).toBe("approved");
    expect(
      await t.mutation(api.auth.takeDesktop, { id: started.id, proof: started.proof, cancel: false }),
    ).toEqual({ sealed, userId });

    const expiring = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 7) });
    await advanceTime(t, DESKTOP_REQUEST_LIFETIME_MS + 1_000);
    const expiredRow = await t.run((ctx) => ctx.db.get("desktopRequests", expiring.id));
    expect(expiredRow?.state).toEqual({ kind: "expired" });
    expect(await listWorkerJobs(t)).toEqual([]);
  });
});
