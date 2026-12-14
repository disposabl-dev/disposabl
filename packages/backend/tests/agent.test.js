import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { dirname, join } from "node:path";
import { defineTestApp } from "convex-test";
import { actionGeneric, queryGeneric } from "convex/server";
import * as agent from "../convex/agent/internal";
import * as workflow from "../convex/agent/workflow";
import schema from "../convex/schema";
import * as files from "../../disposabl-kit/server/files/lib";
import fileSchema from "../../disposabl-kit/server/files/schema";

// These components' test helpers use Vite's import.meta.glob. Load the same modules with Bun.
async function component(name, parent = import.meta.dir) {
  const directory = dirname(Bun.resolveSync(`@convex-dev/${name}/convex.config.js`, parent));
  const modules = Object.fromEntries(
    [...new Bun.Glob("**/*.js").scanSync(directory)].map((file) => [
      file,
      () => import(join(directory, file)),
    ]),
  );
  const { default: schema } = await modules["schema.js"]();
  return { directory, register: (t, path = name) => t.registerComponent(path, schema, modules) };
}
const agents = await component("agent");
const workflows = await component("workflow");
const workpool = await component("workpool", workflows.directory);
const batch = await component("batch-worker", workpool.directory);
const { internal, createTest } = defineTestApp({ schema }).defineModules({
  "agent/internal": agent,
  "agent/workflow": workflow,
});
const { sendMessage, stopMessage, getMessages } = internal.agent.internal;
const paginationOpts = { cursor: null, numItems: 2 };
const streamArgs = { kind: "list" };
const model = "meta/muse-ember-1.1:free";
const originalFetch = globalThis.fetch;

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
});

function stream(delta, finish_reason = "stop") {
  const events = [
    { delta: { role: "assistant", ...delta }, finish_reason: null },
    { delta: {}, finish_reason },
  ];
  const chunks = events.map((choice) =>
    JSON.stringify({
      id: "test",
      model,
      object: "chat.completion.chunk",
      created: 1,
      choices: [{ index: 0, ...choice }],
    }),
  );
  return new Response([...chunks, "[DONE]"].map((chunk) => `data: ${chunk}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function clockCall() {
  return stream(
    {
      tool_calls: [
        { index: 0, id: "time", type: "function", function: { name: "currentTime", arguments: "{}" } },
      ],
    },
    "tool_calls",
  );
}

async function setup(reply = () => stream({ content: "Hello" })) {
  const t = createTest({ transactionLimits: true });
  agents.register(t);
  batch.register(t, "workflow/workpool/batchWorker");
  workpool.register(t, "workflow/workpool");
  const workflowApi = workflows.register(t);
  const fileOverrides = new Map();
  const uploads = t.registerComponent("files", fileSchema, {
    "_generated/server.js": () => ({}),
    "lib.ts": () => ({
      ...files,
      fileInfo: queryGeneric({
        handler: async (ctx, args) => {
          const info = await files.fileInfo._handler(ctx, args);
          return { ...info, ...fileOverrides.get(args.fileId) };
        },
      }),
    }),
    "test.ts": () => ({
      upload: actionGeneric({
        handler: (ctx, { type }) => ctx.storage.store(new Blob(["sample"], { type })),
      }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const requests = [];
  const downloads = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.includes("/api/storage/")) {
      downloads.push({ url: href, range: init?.headers?.Range });
      if (init?.headers?.Range === "bytes=0-0") {
        const size = Number(new URL(href).searchParams.get("size") ?? 6);
        return new Response("s", {
          status: 206,
          headers: { "Content-Range": `bytes 0-0/${size}` },
        });
      }
      return new Response("sample");
    }
    requests.push({ url: href, ...JSON.parse(init.body) });
    return reply(requests.length);
  };
  async function upload(contentType, override) {
    const file = await t.mutation(uploads.lib.generateUploadUrl, { userId, contentType });
    const storageId = await t.action(uploads.test.upload, { type: file.contentType });
    if (override) fileOverrides.set(file.fileId, override);
    return { fileId: file.fileId, storageId };
  }
  async function finish() {
    for (let i = 0; i < 80; i++) {
      jest.advanceTimersByTime(250);
      await t.finishInProgressScheduledFunctions();
      const { page } = await t.query(workflowApi.workflow.list, {
        order: "desc",
        paginationOpts: { cursor: null, numItems: 20 },
      });
      if (page.every((run) => run.runResult !== undefined)) return;
    }
    throw new Error("Workflow did not finish");
  }
  return { t, userId, workflowApi, requests, downloads, upload, finish };
}

test("a tool call and its streamed continuation run in separate durable steps", async () => {
  const { t, userId, requests, finish, workflowApi } = await setup((n) =>
    n === 1 ? clockCall() : stream({ content: "Time checked" }),
  );
  const { threadId } = await t.mutation(sendMessage, { userId, message: "What time is it?" });
  await finish();
  const { page: runs } = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    url: "https://ai-gateway.convex.test/v1/chat/completions",
    model,
    stream: true,
  });
  expect(requests[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "time" });
  const steps = await t.query(workflowApi.workflow.listSteps, {
    workflowId: runs[0].workflowId,
    order: "asc",
    paginationOpts,
  });
  expect(steps.page).toHaveLength(2);
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ status: "success", text: "Time checked" });
});

test("optional threads, pagination and stopping only the newest queued reply", async () => {
  const { t, userId, finish, requests } = await setup();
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
  expect(await t.mutation(stopMessage, thread)).toBe(true);
  await finish();
  expect(requests).toHaveLength(1);
  const latest = await t.query(getMessages, { ...thread, paginationOpts, streamArgs });
  expect(latest.isDone).toBe(false);
  expect(latest.streams.messages).toEqual([]);
  expect(latest.page).toMatchObject([
    { id: second.userMessageId, text: "Second" },
    { role: "assistant", status: "failed", text: "Stopped by user" },
  ]);
  const older = await t.query(getMessages, {
    ...thread,
    paginationOpts: { ...paginationOpts, cursor: latest.continueCursor },
  });
  expect(older.page).toMatchObject([
    { id: first.userMessageId, text: "First" },
    { role: "assistant", status: "success", text: "Hello" },
  ]);
  expect(await t.mutation(stopMessage, thread)).toBe(false);
});

test("uploads are validated before saving and resolved for the UI and model", async () => {
  const { t, userId, upload, finish, requests, workflowApi } = await setup();
  await expect(t.mutation(sendMessage, { userId, message: " ", attachments: [] })).rejects.toThrow(
    "Message cannot be empty",
  );
  const zip = await upload("application/zip");
  await expect(
    t.mutation(sendMessage, { userId, attachments: [{ ...zip, filename: "fake.png" }] }),
  ).rejects.toThrow("Unsupported attachment type: application/zip");
  const png = await upload("image/png");
  const other = await t.run(({ db }) => db.insert("users", {}));
  await expect(t.mutation(sendMessage, { userId: other, attachments: [png] })).rejects.toThrow(
    "File not found",
  );
  const { page: runs } = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(runs).toEqual([]);
  const { threadId } = await t.mutation(sendMessage, {
    userId,
    attachments: [
      { ...png, filename: "test.png" },
      { ...(await upload("application/pdf")), filename: "test.pdf" },
      await upload("audio/mpeg"),
      await upload("video/webm"),
    ],
  });
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[0].parts[0]).toMatchObject({
    type: "file",
    mediaType: "image/png",
    filename: "test.png",
    url: expect.stringContaining("/api/storage/"),
  });
  await finish();
  expect(requests[0].messages[0].content).toMatchObject([
    { type: "image_url", image_url: { url: expect.stringMatching(/^https:\/\/.+\/api\/storage\//) } },
    {
      type: "file",
      file: { filename: "test.pdf", file_data: expect.stringMatching(/^https:\/\/.+\/api\/storage\//) },
    },
    { type: "input_audio", input_audio: { format: "mp3", data: "c2FtcGxl" } },
    { type: "video_url", video_url: { url: expect.stringMatching(/^https:\/\/.+\/api\/storage\//) } },
  ]);
});

test("attachments allow up to 100 MB per file and 500 MB total, with local HTTP base64 fallback", async () => {
  const { t, userId, upload, finish, requests, downloads } = await setup();
  const MB = 1024 * 1024;
  const overFileLimit = await upload("video/mp4", { size: 100 * MB + 1 });
  await expect(t.mutation(sendMessage, { userId, attachments: [overFileLimit] })).rejects.toThrow(
    "Each attachment must be 100 MB or smaller.",
  );

  const sixAt90Mb = await Promise.all(
    Array.from({ length: 6 }, () => upload("video/mp4", { size: 90 * MB })),
  );
  await expect(t.mutation(sendMessage, { userId, attachments: sixAt90Mb })).rejects.toThrow(
    "Attachments exceed the 500 MB limit.",
  );

  const fiveAt100Mb = await Promise.all(
    Array.from({ length: 5 }, () => upload("video/mp4", { size: 100 * MB })),
  );
  await t.mutation(sendMessage, { userId, attachments: fiveAt100Mb });
  await finish();
  expect(requests[0].messages[0].content).toHaveLength(5);
  expect(downloads).toEqual([]);

  const localPng = await upload("image/png", { url: "http://127.0.0.1:3210/api/storage/local" });
  await t.mutation(sendMessage, { userId, attachments: [localPng] });
  await finish();
  expect(requests[1].messages[0].content).toMatchObject([
    { type: "image_url", image_url: { url: "data:image/png;base64,c2FtcGxl" } },
  ]);

  const bucketOversized = await upload("video/mp4", {
    size: undefined,
    url: `https://bucket.example.com/api/storage/big?size=${100 * MB + 1}`,
  });
  const { threadId } = await t.mutation(sendMessage, { userId, attachments: [bucketOversized] });
  await finish();
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "failed" });
  expect(downloads.at(-1)).toMatchObject({ range: "bytes=0-0" });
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

test("the live stream supports cursors and stopping keeps partial text", async () => {
  let controller;
  const { t, userId } = await setup(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            controller = c;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Hello" });
  const thread = { userId, threadId };
  const list = () => t.query(getMessages, { ...thread, paginationOpts, streamArgs });
  const tick = async () => {
    jest.advanceTimersByTime(300);
    await new Promise((resolve) => setImmediate(resolve));
  };
  for (let i = 0; i < 20 && !controller; i++) await tick();
  const [{ streamId }] = (await list()).streams.messages;
  const first = (await stream({ content: "Partial." }).text()).split("\n\n")[0];
  controller.enqueue(new TextEncoder().encode(first + "\n\n"));
  await tick();
  await tick();
  const sync = (cursor) =>
    t.query(getMessages, {
      ...thread,
      paginationOpts: { cursor: null, numItems: 0 },
      streamArgs: { kind: "deltas", cursors: [{ streamId, cursor }] },
    });
  const { deltas } = (await sync(0)).streams;
  expect(deltas.flatMap((d) => d.parts)).toContainEqual(
    expect.objectContaining({ type: "text-delta", delta: "Partial." }),
  );
  expect((await sync(deltas.at(-1).end)).streams.deltas).toEqual([]);

  expect(await t.mutation(stopMessage, thread)).toBe(true);
  await tick();
  controller.close();
  await t.finishInProgressScheduledFunctions();
  await tick();
  const stopped = await list();
  expect(stopped.streams.messages).toEqual([]);
  expect(stopped.page[1]).toMatchObject({ status: "failed", text: "Partial." });
  expect(await t.mutation(stopMessage, thread)).toBe(false);
});

test("permanent gateway errors end the workflow without retrying", async () => {
  const { t, userId, finish, requests } = await setup(() =>
    Response.json({ error: { message: "Invalid input", code: 400 } }, { status: 400 }),
  );
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Bad request" });
  await finish();
  expect(requests).toHaveLength(1);
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "failed" });
});

test("a temporary outage retries the continuation without replaying the tool", async () => {
  const { t, userId, finish, requests } = await setup((n) => {
    if (n === 1) return clockCall();
    if (n === 2) return Response.json({ error: { message: "Busy", code: 503 } }, { status: 503 });
    return stream({ content: "Recovered" });
  });
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Check the time" });
  await finish();
  expect(requests).toHaveLength(3);
  expect(requests[2].messages.at(-1)).toEqual(requests[1].messages.at(-1));
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.map(({ role, status, text }) => [role, status, text])).toEqual([
    ["user", "success", "Check the time"],
    ["assistant", "success", "Recovered"],
  ]);
});

test("a restarted action resumes from a saved tool result before the workflow journal catches up", async () => {
  const { t, userId, requests, finish } = await setup((n) =>
    n === 1 ? clockCall() : stream({ content: "Finished" }),
  );
  const { threadId, userMessageId } = await t.mutation(sendMessage, { userId, message: "What time is it?" });
  // Commit the first result without advancing the scheduler, then replay the same step.
  const step = {
    threadId,
    userId,
    after: userMessageId,
    promptMessageId: userMessageId,
    index: 0,
  };
  const saved = await t.action(internal.agent.workflow.streamStep, step);
  expect(saved.toolMessageId).toBeString();
  expect(await t.action(internal.agent.workflow.streamStep, step)).toEqual(saved);
  expect(requests).toHaveLength(1);
  await finish();
  expect(requests).toHaveLength(2);
  expect(requests[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "time" });
});

test("stopping between tool execution and continuation prevents the next workflow step", async () => {
  const { t, userId, requests, finish } = await setup((n) =>
    n === 1 ? clockCall() : stream({ content: "Should not run" }),
  );
  const { threadId, userMessageId } = await t.mutation(sendMessage, { userId, message: "What time is it?" });
  const saved = await t.action(internal.agent.workflow.streamStep, {
    threadId,
    userId,
    after: userMessageId,
    promptMessageId: userMessageId,
    index: 0,
  });
  expect(saved.toolMessageId).toBeString();
  expect(await t.mutation(stopMessage, { userId, threadId })).toBe(true);
  expect(await t.mutation(stopMessage, { userId, threadId })).toBe(false);
  await finish();
  expect(requests).toHaveLength(1);
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "failed", text: "Stopped by user" });
});
