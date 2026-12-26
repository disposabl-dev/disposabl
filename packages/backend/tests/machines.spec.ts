import {
  advanceTime,
  listHistoryOf,
  listWorkerJobs,
  register as registerStateMachines,
} from "@convex-dev/state-machines/test";
import { DESKTOP_REQUEST_LIFETIME_MS } from "@disposabl/kit/server/auth/desktop";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { V2_CONNECTION_FLOW_TTL_MS } from "../convex/v2/connections/machine";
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

  test("v2ConnectionFlow: start -> supersede -> claim -> complete -> expire timer", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));

    const flow1 = await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "github",
      stateHash: "hash-1",
    });
    const flow2 = await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "github",
      stateHash: "hash-2",
    });

    const row1 = await t.run((ctx) => ctx.db.get("v2ConnectionFlows", flow1));
    expect(row1?.state).toEqual({ kind: "superseded" });

    await expect(
      t.mutation(internal.v2.connections.internal.claimFlow, { provider: "github", stateHash: "hash-1" }),
    ).rejects.toThrow(/expired/i);

    const claimed = await t.mutation(internal.v2.connections.internal.claimFlow, {
      provider: "github",
      stateHash: "hash-2",
    });
    expect(claimed).toEqual({ flowId: flow2, userId });

    await expect(
      t.mutation(internal.v2.connections.internal.claimFlow, { provider: "github", stateHash: "hash-2" }),
    ).rejects.toThrow(/expired/i);

    await t.mutation(internal.v2.connections.internal.saveFlow, {
      flowId: flow2,
      connection: {
        github: {
          owner: "acme",
          installationId: "999",
          member: { id: 42, login: "alice" },
        },
      },
    });

    const completedRow = await t.run((ctx) => ctx.db.get("v2ConnectionFlows", flow2));
    expect(completedRow?.state.kind).toBe("completed");
    const savedConn = await t.run((ctx) =>
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(savedConn?.github?.owner).toBe("acme");

    const history = await listHistoryOf(t, stateMachines, "v2ConnectionFlow", flow2);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->pending:START",
      "pending->claimed:CLAIM",
      "claimed->completed:COMPLETE",
    ]);

    const flow3 = await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "convex",
      stateHash: "hash-3",
    });
    await advanceTime(t, V2_CONNECTION_FLOW_TTL_MS + 1_000);
    const expiredRow = await t.run((ctx) => ctx.db.get("v2ConnectionFlows", flow3));
    expect(expiredRow?.state).toEqual({ kind: "expired" });
    expect(await listWorkerJobs(t)).toEqual([]);
  });

  test("internal-only viewer exposes the 7 root state machines", async () => {
    const { t } = setupTest();
    expect("viewer" in api).toBe(false);
    const overview = await t.query(internal.viewer.getOverview, {});
    expect(overview?.machines.map((m) => m.name).sort()).toEqual([
      "desktopRequest",
      "v2App",
      "v2AppPublish",
      "v2ConnectionFlow",
      "v2Deployment",
      "v2Domain",
      "v2Preview",
    ]);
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
