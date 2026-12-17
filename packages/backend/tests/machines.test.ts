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
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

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

    // Start flow 1 then start flow 2 -> flow 1 is automatically superseded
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

    // Claiming superseded hash fails
    await expect(
      t.mutation(internal.connections.flows.claim, { provider: "github", stateHash: "hash-1" }),
    ).rejects.toThrow(/expired/i);

    // Claiming active flow moves pending -> claimed and strips stateHash
    const claimed = await t.mutation(internal.connections.flows.claim, {
      provider: "github",
      stateHash: "hash-2",
    });
    expect(claimed).toEqual({ flowId: flow2, userId });

    // Re-claiming same hash is impossible
    await expect(
      t.mutation(internal.connections.flows.claim, { provider: "github", stateHash: "hash-2" }),
    ).rejects.toThrow(/expired/i);

    // Completing flow saves the connection atomically and transitions claimed -> completed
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

    // Separate Convex flow expires automatically via Batch Worker timer after 10 minutes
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

  test("deployments + linked previews: webhooks, out-of-order guard, artifacts, archive ignore link, timeout & purge", async () => {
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
    // 1. Preview workflow_run starts -> creates preview (pending) + web deployment (pending)
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "abc123",
        runCreatedAt: t0,
        runId: 10,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0,
        finished: false,
      },
    });

    const previewList1 = await authed.query(api.previews.index.list, { appId });
    expect(previewList1).toHaveLength(1);
    expect(previewList1[0]!.preview.state.kind).toBe("pending");
    expect(previewList1[0]!.deployments[0]!.state.kind).toBe("pending");
    const previewId = previewList1[0]!.preview._id;
    const webDepId = previewList1[0]!.deployments[0]!._id;

    // 2. Job moves to building, then succeeds -> linked preview automatically transitions to published!
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "abc123",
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
        commitSha: "abc123",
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

    const previewList2 = await authed.query(api.previews.index.list, { appId });
    expect(previewList2[0]!.preview.state.kind).toBe("published");
    expect(previewList2[0]!.deployments[0]!.state.kind).toBe("success");

    // 3. Stale out-of-order error webhook is safely rejected by deployment guard
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "abc123",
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
    const afterStale = await t.run((ctx) => ctx.db.get("deployments", webDepId));
    expect(afterStale?.state.kind).toBe("success");

    // 4. Archive preview -> newer workflow run does NOT un-archive it (ignore link!)
    expect(await t.mutation(internal.previews.internal.archive, { previewId })).toBe(true);
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "abc123",
        runCreatedAt: t0 + 5000,
        runId: 11,
        preview: { branchId: "refs/pull/4/merge", previewSlug: "feat-4" },
        updatedAt: t0 + 5000,
        finished: false,
      },
    });
    const archivedPreview = await t.run((ctx) => ctx.db.get("previews", previewId));
    expect(archivedPreview?.state.kind).toBe("archived");

    // 5. Production run with native iOS build + GitHub OIDC artifact upload + stuck Android timeout
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main999",
        runCreatedAt: t0 + 10_000,
        runId: 20,
        updatedAt: t0 + 10_000,
        finished: false,
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main999",
        runId: 20,
        updatedAt: t0 + 11_000,
        finished: false,
        job: { platforms: ["ios"], createdAt: t0 + 10_500, type: "native", status: "building" },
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
      sha: "main999",
    } as any);
    const uploads = await oidc.mutation(api.deployments.index.generateUploadUrls, { platform: "ios" });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.extension).toBe("ipa");

    // Completing iOS build promotes artifact URL into success state
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 777,
        installationId: "123",
        commitSha: "main999",
        runId: 20,
        updatedAt: t0 + 12_000,
        finished: false,
        job: { platforms: ["ios"], createdAt: t0 + 10_500, type: "native", status: "success" },
      },
    });

    const appDetails = await authed.query(api.apps.index.get, { appId });
    const iosDep = appDetails?.deployments.find((d) => d.platform === "ios");
    expect(iosDep?.state.kind).toBe("success");
    if (iosDep?.state.kind === "success") {
      expect(iosDep.state.artifacts).toHaveLength(1);
      expect(iosDep.state.url).toContain("/download?file=file_native_1");
    }

    // 6. Pending Android, web & restarted preview deployments time out cleanly after 60 minutes via Batch Worker
    await advanceTime(t, DEPLOYMENT_STALE_TIMEOUT_MS + 15_000);
    const appAfterTimeout = await authed.query(api.apps.index.get, { appId });
    const androidDep = appAfterTimeout?.deployments.find((d) => d.platform === "android");
    expect(androidDep?.state.kind).toBe("failed");
    expect(await listWorkerJobs(t)).toEqual([]);

    // 7. History recorded for preview & deployment
    const previewHistory = await listHistoryOf(t, stateMachines, "preview", previewId);
    expect(previewHistory.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->pending:CREATE",
      "pending->published:WEB_PUBLISHED",
      "published->archived:ARCHIVE",
    ]);

    // 8. App purge deletes machine rows cleanly via machine.purge()
    const purged = await t.mutation(internal.apps.internal.purgeRecords, { userId, appId });
    expect(purged.done).toBe(true);
    expect(purged.deletedDeployments).toBeGreaterThanOrEqual(4);
    expect(purged.deletedPreviews).toBe(1);
    expect(purged.deletedFiles).toBe(1);
  });

  test("agentThread: idle -> running -> advanceOrder -> stopping -> idle + viewer overview", async () => {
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

    const statusRunning = await authed.query(api.agent.index.getStatus, {});
    expect(statusRunning).toEqual({ threadId: "thread-1", isActive: true, activeOrder: 1 });

    // Advance order via internal mutation
    await t.mutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: 3 });
    expect((await authed.query(api.agent.index.getStatus, {})).activeOrder).toBe(3);

    // Backwards order is ignored by guard
    await t.mutation(internal.agent.internal.advanceActiveOrder, { userId, activeOrder: 2 });
    expect((await authed.query(api.agent.index.getStatus, {})).activeOrder).toBe(3);

    // Request stop -> stopping, then workflow completes -> idle
    await t.run((ctx) =>
      runAsInternal(machines, ctx, async (inner) => {
        await agentThread.send(inner, threadRowId, { type: "REQUEST_STOP", stoppedThroughOrder: 3 });
        // Mismatched workflowId is rejected
        const wrongWf = await agentThread.trySend(inner, threadRowId, { type: "COMPLETE_TURN", workflowId: "wf-old" });
        expect(wrongWf.status).toBe("rejected");
        // Matching workflowId returns to idle
        await agentThread.send(inner, threadRowId, { type: "COMPLETE_TURN", workflowId: "wf-1" });
      }),
    );

    const statusIdle = await authed.query(api.agent.index.getStatus, {});
    expect(statusIdle).toEqual({ threadId: "thread-1", isActive: false, activeOrder: null });

    const history = await listHistoryOf(t, stateMachines, "agentThread", threadRowId);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->idle:CREATE",
      "idle->running:START_TURN",
      "running->running:ADVANCE_ORDER",
      "running->stopping:REQUEST_STOP",
      "stopping->idle:COMPLETE_TURN",
    ]);

    // Viewer lists all 5 native state machines
    const overview = await authed.query(api.viewer.getOverview, {});
    expect(overview?.machines.map((m) => m.name).sort()).toEqual([
      "agentThread",
      "connectionFlow",
      "deployment",
      "desktopRequest",
      "preview",
    ]);

    // Reset thread purges cleanly
    expect(await t.mutation(internal.agent.internal.resetThread, { userId })).toBe(true);
    expect(await t.run((ctx) => ctx.db.get("agentThreads", threadRowId))).toBeNull();
  });

  test("desktopRequest: start -> approve -> collect and expiry timer", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const started = await t.mutation(api.auth.startDesktop, { publicKey: fakeBytes(294, 6) });
    const sealed = fakeBytes(256, 8);
    expect(
      await authed.mutation(api.auth.approveDesktop, { id: started.id, code: started.code, sealed }),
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
