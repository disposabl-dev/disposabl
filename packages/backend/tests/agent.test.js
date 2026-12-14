import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { dirname, join } from "node:path";
import { defineTestApp } from "convex-test";
import * as agent from "../convex/agent/internal";
import schema from "../convex/schema";

// The component's test helper uses Vite's import.meta.glob. Load the same modules with Bun.
const directory = dirname(Bun.resolveSync("@convex-dev/agent/convex.config.js", import.meta.dir));
const modules = Object.fromEntries(
  [...new Bun.Glob("**/*.js").scanSync(directory)].map((file) => [file, () => import(join(directory, file))]),
);
const { default: agentSchema } = await modules["schema.js"]();
const { internal, createTest } = defineTestApp({ schema }).defineModules({ "agent/internal": agent });
const { sendMessage, stopMessage, getMessages } = internal.agent.internal;
const paginationOpts = { cursor: null, numItems: 2 };
const streamArgs = { kind: "list" };

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

async function setup() {
  const t = createTest({ transactionLimits: true });
  const component = t.registerComponent("agent", agentSchema, modules);
  const userId = await t.run(({ db }) => db.insert("users", {}));
  async function processReplies() {
    jest.advanceTimersByTime(0);
    await t.finishInProgressScheduledFunctions();
  }
  return { t, userId, component, processReplies };
}

test("the first send starts a thread and scheduled replies complete in place across pages", async () => {
  const { t, userId, processReplies } = await setup();
  expect(await t.query(getMessages, { userId, paginationOpts, streamArgs })).toEqual({
    page: [],
    isDone: true,
    continueCursor: "",
    streams: { kind: "list", messages: [] },
  });
  expect(await t.mutation(stopMessage, { userId })).toBe(false);

  const first = await t.mutation(sendMessage, { userId, message: "First" });
  const thread = { userId, threadId: first.threadId };
  const second = await t.mutation(sendMessage, { ...thread, message: "Second" });
  expect(second.threadId).toBe(first.threadId);
  await processReplies();

  const latest = await t.query(getMessages, { ...thread, paginationOpts, streamArgs });
  expect(latest.isDone).toBe(false);
  expect(latest.streams.messages).toEqual([]);
  expect(latest.page).toMatchObject([
    { id: second.userMessageId, role: "user", text: "Second" },
    { id: second.assistantMessageId, role: "assistant", status: "success", text: "Done" },
  ]);
  const older = await t.query(getMessages, {
    ...thread,
    paginationOpts: { ...paginationOpts, cursor: latest.continueCursor },
  });
  expect(older.page).toMatchObject([
    { id: first.userMessageId, text: "First" },
    { id: first.assistantMessageId, status: "success", text: "Done" },
  ]);
  expect(await t.mutation(stopMessage, thread)).toBe(false);
});

test("stopping before the first delta only cancels the latest pending reply", async () => {
  const { t, userId, processReplies } = await setup();
  const first = await t.mutation(sendMessage, { userId, message: "First" });
  const thread = { userId, threadId: first.threadId };
  const second = await t.mutation(sendMessage, { ...thread, message: "Second" });
  expect(await t.mutation(stopMessage, thread)).toBe(true);
  await processReplies();

  const { page, streams } = await t.query(getMessages, {
    ...thread,
    paginationOpts: { cursor: null, numItems: 4 },
    streamArgs,
  });
  expect(page[1]).toMatchObject({ id: first.assistantMessageId, status: "success", text: "Done" });
  expect(page[3]).toMatchObject({ id: second.assistantMessageId, status: "failed", text: "" });
  expect(streams.messages).toEqual([]);
});

test("stream cursors return deltas and a stopped reply keeps its partial text", async () => {
  const { t, userId, component, processReplies } = await setup();
  const { threadId, assistantMessageId } = await t.mutation(sendMessage, { userId, message: "Hello" });
  const thread = { userId, threadId };
  const list = () => t.query(getMessages, { ...thread, paginationOpts, streamArgs });
  const pending = await list();
  expect(pending.page[1]).toMatchObject({ id: assistantMessageId, status: "pending" });
  const [{ streamId }] = pending.streams.messages;
  const delta = {
    streamId,
    start: 0,
    end: 2,
    parts: [
      { type: "text-start", id: "a" },
      { type: "text-delta", id: "a", delta: "Partial" },
    ],
  };
  await t.mutation(component.streams.addDelta, delta);
  const sync = (cursor) =>
    t.query(getMessages, {
      ...thread,
      paginationOpts: { cursor: null, numItems: 0 },
      streamArgs: { kind: "deltas", cursors: [{ streamId, cursor }] },
    });
  expect((await sync(0)).streams.deltas).toEqual([delta]);
  expect((await sync(2)).streams.deltas).toEqual([]);

  expect(await t.mutation(stopMessage, thread)).toBe(true);
  await processReplies();
  const stopped = await list();
  expect(stopped.streams.messages).toEqual([]);
  expect(stopped.page[1]).toMatchObject({ id: assistantMessageId, status: "failed", text: "Partial" });
  expect(await t.mutation(stopMessage, thread)).toBe(false);
});

test("other users cannot read, extend or stop a thread", async () => {
  const { t, userId } = await setup();
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Private" });
  const other = { threadId, userId: await t.run(({ db }) => db.insert("users", {})) };
  await expect(t.query(getMessages, { ...other, paginationOpts, streamArgs })).rejects.toThrow(
    "Thread not found",
  );
  await expect(t.mutation(sendMessage, { ...other, message: "Hi" })).rejects.toThrow("Thread not found");
  await expect(t.mutation(stopMessage, other)).rejects.toThrow("Thread not found");
});
