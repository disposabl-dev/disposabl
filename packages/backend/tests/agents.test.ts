import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { v } from "convex/values";
import { internal } from "../convex/_generated/api";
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
  return { first, second, stop, finished, history };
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
