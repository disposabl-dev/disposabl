import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { v } from "convex/values";
import { defineSchema, queryGeneric } from "convex/server";
import { api as client, internal } from "../convex/_generated/api";
import { internalAction } from "../convex/_generated/server";
import schema from "../convex/schema";

// Exercise the real queue, workflow and message components without invoking a model or VM.
async function fixture() {
  const calls: string[] = [];
  const respond = internalAction({
    args: { userId: v.id("users"), agentId: v.string(), promptMessageId: v.string(), order: v.number() },
    returns: v.null(),
    handler: async (ctx, { agentId, order, promptMessageId }) => {
      if (await ctx.runQuery(internal.agents.internal.running, { agentId, order })) calls.push(promptMessageId);
      return null;
    },
  });
  const t = convexTest(schema, {
    "./_generated/api.ts": () => import("../convex/_generated/api"),
    "./agents/internal.ts": async () => ({ ...await import("../convex/agents/internal"), respond }),
    "./apps/index.ts": () => import("../convex/apps/index"),
    "./threads/index.ts": () => import("../convex/threads/index"),
    "./workflows.ts": () => import("../convex/workflows"),
  });
  // The components' test helpers use Vite's import.meta.glob. Bun provides the same files via Glob.
  for (const [path, name] of [
    ["agent", "agent"], ["workflow/workpool/batchWorker", "batch-worker"],
    ["workflow/workpool", "workpool"], ["workflow", "workflow"],
  ]) {
    const dir = import.meta.dir + "/../../../node_modules/@convex-dev/" + name + "/src/component";
    const modules = Array.from(new Bun.Glob("**/*.ts").scanSync({ cwd: dir }), file =>
      ["./" + file, () => import(dir + "/" + file)]);
    t.registerComponent(path, (await import(dir + "/schema.ts")).default, Object.fromEntries(modules));
  }
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const api = internal.agents.internal;
  const first = await t.mutation(api.send, { userId, prompt: "First" });
  const target = { userId, agentId: first.agentId };
  const second = await t.mutation(api.send, { ...target, prompt: "Second" });
  const stop = (order: number) => t.mutation(api.stop, { ...target, order });
  const history = async () => (await t.query(api.messages, {
    ...target, streamArgs: undefined, paginationOpts: { numItems: 10, cursor: null },
  })).page;
  async function finished() {
    for (let i = 0; i < 150; i++) {
      if (!await t.run(({ db }) => db.query("agentRuns").first())) return calls;
      await Bun.sleep(20);
    }
    throw Error("Run did not release its claim");
  }
  return { t, userId, first, second, stop, finished, history };
}

test("stopping a queued message prevents a second model run", async () => {
  const { first, second, stop, finished, history } = await fixture();
  expect(await stop(second.order)).toBe(true);
  expect(await stop(second.order)).toBe(false);
  expect(await finished()).toEqual([first.messageId]);
  expect((await history()).find(message => message.order === second.order)?.status).toBe("failed");
});

test("stopping before streaming leaves the next message runnable", async () => {
  const { first, second, stop, finished } = await fixture();
  expect(await stop(first.order)).toBe(true);
  expect(await finished()).toEqual([second.messageId]);
});

async function signedInFixture() {
  const { t, userId, first, finished } = await fixture();
  // Test identities use the user id as a session id.
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.ts": () => import("../convex/_generated/api"),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: (_, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  const owner = t.withIdentity({ subject: userId });
  const other = t.withIdentity({ subject: await t.run(({ db }) => db.insert("users", {})) });
  return { t, userId, first, owner, other, finished };
}

test("only owners can record a store stage for an enabled target", async () => {
  const { t, owner, other, userId, finished } = await signedInFixture();
  const appId = await t.run(({ db }) => db.insert("apps", {
    userId, name: "Calendar", slug: "calendar", platforms: ["ios", "android"],
  }));
  const api = client["apps/index"].setManualStoreStatus;
  const read = () => t.run(async ({ db }) => (await db.get("apps", appId))?.manualStoreStatus);
  await expect(other.mutation(api, { appId, store: "ios", stage: "live" })).rejects.toThrow("Store unavailable");
  await owner.mutation(api, { appId, store: "ios", stage: "review" });
  await owner.mutation(api, { appId, store: "android", stage: "testing" });
  expect(await read()).toEqual({ ios: "review", android: "testing" });
  await owner.mutation(api, { appId, store: "ios", stage: null });
  expect(await read()).toEqual({ android: "testing" });
  await t.run(({ db }) => db.patch("apps", appId, { platforms: ["web"] }));
  await expect(owner.mutation(api, { appId, store: "ios", stage: "live" })).rejects.toThrow("Store unavailable");
  await finished();
});

test("an app has one chat, separate from direct messages and other apps", async () => {
  const { t, userId, first, owner, other, finished } = await signedInFixture();
  const api = client["threads/index"];
  const create = (slug: string) => t.run(({ db }) => db.insert("apps", { userId, name: slug, slug }));
  const appId = await create("calendar");
  const secondApp = await create("notes");
  expect(await owner.query(api.appThread, { appId })).toBeNull();
  await expect(other.mutation(api.sendMessage, { appId, prompt: "hi" })).rejects.toThrow("App unavailable");
  await expect(owner.mutation(api.sendMessage, { appId, threadId: first.agentId, prompt: "hi" }))
    .rejects.toThrow("Wrong app chat");
  const [a, b] = await Promise.all(["Hello", "Next"].map(prompt =>
    owner.mutation(api.sendMessage, { appId, prompt })));
  expect(a.threadId).toEqual(b.threadId);
  expect(await owner.query(api.appThread, { appId })).toBe(a.threadId);
  expect(await owner.query(api.threadApp, { threadId: a.threadId })).toBe(appId);
  await expect(other.query(api.appThread, { appId })).rejects.toThrow("App unavailable");
  await expect(owner.mutation(api.sendMessage, { threadId: a.threadId, prompt: "hi" }))
    .rejects.toThrow("Open this chat from its app");
  await expect(owner.mutation(api.sendMessage, { appId: secondApp, threadId: a.threadId, prompt: "hi" }))
    .rejects.toThrow("Wrong app chat");
  const otherApp = await owner.mutation(api.sendMessage, { appId: secondApp, prompt: "Write" });
  expect(otherApp.threadId).not.toBe(a.threadId);
  const direct = await owner.mutation(api.sendMessage, { prompt: "Help me decide" });
  expect(await owner.query(api.threadApp, { threadId: direct.threadId })).toBeNull();
  const ids: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result = await owner.query(api.listThreads, { paginationOpts: { numItems: 1, cursor } });
    ids.push(...result.page.map(row => row._id));
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  expect(ids.sort()).toEqual([first.agentId, direct.threadId].sort());
  await finished();
});
