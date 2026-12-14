import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { defineTestApp } from "convex-test";
import { actionGeneric, queryGeneric } from "convex/server";
import * as agent from "../convex/agent/internal";
import * as workflow from "../convex/agent/workflow";
import * as connections from "../convex/connections/internal";
import { sealSecret } from "../convex/lib/crypto";
import schema from "../convex/schema";
import * as files from "../../disposabl-kit/server/files/lib";
import fileSchema from "../../disposabl-kit/server/files/schema";

const TEST_SITE_URL = "https://some.convex.site";
const testEnv = {
  BOAT_API_KEY: "test-boat-key",
  CONVEX_SITE_URL: TEST_SITE_URL,
  GITHUB_CLIENT_ID: "Iv1.test",
  GITHUB_CLIENT_SECRET: "test-gh-secret",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
  CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};
const originalEnv = { ...process.env };
process.env.CONVEX_SITE_URL ??= TEST_SITE_URL;
const platformKeys = await import("../convex/platformKeys");

// These components' test helpers use Vite's import.meta.glob. Load the same modules with Bun.
async function component(pkg, name = pkg.split("/").at(-1), parent = import.meta.dir) {
  const directory = dirname(Bun.resolveSync(`${pkg}/convex.config.js`, parent));
  const modules = Object.fromEntries(
    [...new Bun.Glob("**/*.js").scanSync(directory)].map((file) => [
      file,
      () => import(join(directory, file)),
    ]),
  );
  const { default: schema } = await modules["schema.js"]();
  return { directory, register: (t, path = name) => t.registerComponent(path, schema, modules) };
}
const agents = await component("@convex-dev/agent", "agent");
const boats = await component("@boatdev/convex", "boat");
const mcps = await component("@convex-dev/mcp", "mcp");
const workflows = await component("@convex-dev/workflow", "workflow");
const workpool = await component("@convex-dev/workpool", "workpool", workflows.directory);
const batch = await component("@convex-dev/batch-worker", "batch-worker", workpool.directory);
const { internal, createTest } = defineTestApp({ schema }).defineModules({
  "agent/internal": agent,
  "agent/workflow": workflow,
  "connections/internal": connections,
  platformKeys,
});
const { sendMessage, stopMessage, getMessages } = internal.agent.internal;
const paginationOpts = { cursor: null, numItems: 2 };
const streamArgs = { kind: "list" };
const model = "meta/muse-ember-1.1:free";
const originalFetch = globalThis.fetch;
const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

beforeEach(() => {
  Object.assign(process.env, testEnv);
  jest.useFakeTimers();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(testEnv)) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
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

function bashCall(command = "echo ok") {
  return stream(
    {
      tool_calls: [
        {
          index: 0,
          id: "sh1",
          type: "function",
          function: { name: "bash", arguments: JSON.stringify({ command }) },
        },
      ],
    },
    "tool_calls",
  );
}

async function setup(reply = () => stream({ content: "Hello" }), boatHandler, providerHandler) {
  const t = createTest({ transactionLimits: true });
  agents.register(t);
  const boatApi = boats.register(t);
  const mcpApi = mcps.register(t);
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
        handler: (ctx, { type, body }) => ctx.storage.store(new Blob([body], { type })),
      }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const requests = [];
  const downloads = [];
  const boatCalls = [];
  let sandboxState = "ready";
  globalThis.fetch = async (url, init) => {
    const request = url instanceof Request ? url : new Request(url, init);
    const href = request.url;
    if (href.startsWith("https://boat.dev/api/v1/")) {
      const path = href.slice("https://boat.dev/api/v1".length);
      const method = request.method;
      const body = init?.body ? JSON.parse(init.body) : undefined;
      boatCalls.push({ method, path, body });
      const custom = boatHandler?.({ method, path, body, count: boatCalls.length });
      if (custom) return custom;
      if (method === "POST" && path === "/sandboxes") {
        sandboxState = "ready";
        return Response.json({ sandbox: { id: "sb_1", name: "test", state: sandboxState } });
      }
      if (method === "POST" && path.endsWith("/resume")) {
        sandboxState = "ready";
        return Response.json({ sandbox: { id: "sb_1", name: "test", state: sandboxState } });
      }
      if (method === "POST" && path.endsWith("/stop")) {
        sandboxState = "archived";
        return Response.json({ sandbox: { id: "sb_1", name: "test", state: sandboxState } });
      }
      if (method === "POST" && path.endsWith("/commands")) {
        return Response.json({ exitCode: 0, stdout: `ran:${body.command}\n`, stderr: "", timedOut: false });
      }
      if (method === "DELETE") return Response.json({ ok: true });
      return Response.json({ sandbox: { id: "sb_1", name: "test", state: sandboxState } });
    }
    if (
      href.startsWith("https://api.github.com/") ||
      href.startsWith("https://github.com/") ||
      href.startsWith("https://api.convex.dev/")
    ) {
      const custom = await providerHandler?.(request);
      if (custom) return custom;
      throw new Error(`Unexpected provider call: ${request.method} ${href}`);
    }
    if (href.includes("/api/storage/")) {
      downloads.push({ url: href, range: request.headers.get("Range") ?? undefined });
      if (request.headers.get("Range") === "bytes=0-0") {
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
    const storageId = await t.action(uploads.test.upload, {
      type: file.contentType,
      body: `sample:${file.fileId}`,
    });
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
  return { t, userId, boatApi, mcpApi, boatCalls, workflowApi, requests, downloads, upload, finish };
}

test("a bash tool call and its streamed continuation run in separate durable steps with one sandbox per user", async () => {
  const { t, userId, requests, boatApi, mcpApi, boatCalls, finish, workflowApi } = await setup((n) =>
    n === 1 ? bashCall("ls -la") : stream({ content: "Done" }),
  );
  const { threadId } = await t.mutation(sendMessage, { userId, message: "List files" });
  await finish();
  const { page: runs } = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    url: "https://ai-gateway.convex.dev/v1/chat/completions",
    model,
    stream: true,
  });
  expect(requests[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "sh1" });
  const createdKey = boatCalls[0].body.env.DISPOSABL_API_KEY;
  expect(boatCalls).toEqual([
    {
      method: "POST",
      path: "/sandboxes",
      body: {
        noEnv: true,
        ttlSeconds: 1800,
        env: {
          DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
          DISPOSABL_API_ORIGIN: TEST_SITE_URL,
        },
      },
    },
    { method: "POST", path: "/sandboxes/sb_1/commands", body: { command: "ls -la", timeoutSeconds: 60 } },
    { method: "POST", path: "/sandboxes/sb_1/stop", body: {} },
  ]);
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(createdKey), now: Date.now() })).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  expect(await t.query(boatApi.sandboxes.get, { ownerId: userId, key: userId })).toMatchObject({
    ownerId: userId,
    key: userId,
    state: "archived",
  });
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
  expect(page.at(-1)).toMatchObject({ status: "success", text: "Done" });

  // A follow-up turn resumes the same per-user sandbox with a fresh CLI key and revokes it on stop.
  await t.mutation(sendMessage, { userId, threadId, message: "Again" });
  await finish();
  const resumedKey = boatCalls[3].body.env.DISPOSABL_API_KEY;
  expect(boatCalls.slice(3)).toEqual([
    {
      method: "POST",
      path: "/sandboxes/sb_1/resume",
      body: {
        noEnv: true,
        ttlSeconds: 1800,
        env: {
          DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
          DISPOSABL_API_ORIGIN: TEST_SITE_URL,
        },
      },
    },
    { method: "POST", path: "/sandboxes/sb_1/stop", body: {} },
  ]);
  expect(resumedKey).not.toBe(createdKey);
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(resumedKey), now: Date.now() })).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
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
      await upload("text/plain"),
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
  const userMessage = requests[0].messages.find((m) => m.role === "user");
  expect(userMessage.content).toMatchObject([
    { type: "image_url", image_url: { url: expect.stringMatching(/^https:\/\/.+\/api\/storage\//) } },
    { type: "file", file: { filename: "test.pdf", file_data: "data:application/pdf;base64,c2FtcGxl" } },
    { type: "input_audio", input_audio: { format: "mp3", data: "c2FtcGxl" } },
    { type: "text", text: "sample" },
  ]);
});

test("attachments allow up to 100 MB per file and 500 MB total", async () => {
  const { t, userId, upload, finish, requests, downloads } = await setup();
  const MB = 1024 * 1024;
  const unsupportedVideo = await upload("video/mp4");
  await expect(t.mutation(sendMessage, { userId, attachments: [unsupportedVideo] })).rejects.toThrow(
    "Unsupported attachment type: video/mp4",
  );

  const overFileLimit = await upload("image/png", { size: 100 * MB + 1 });
  await expect(t.mutation(sendMessage, { userId, attachments: [overFileLimit] })).rejects.toThrow(
    "Each attachment must be 100 MB or smaller.",
  );

  const sixAt90Mb = await Promise.all(
    Array.from({ length: 6 }, () => upload("image/png", { size: 90 * MB })),
  );
  await expect(t.mutation(sendMessage, { userId, attachments: sixAt90Mb })).rejects.toThrow(
    "Attachments exceed the 500 MB limit.",
  );

  const fiveAt100Mb = await Promise.all(
    Array.from({ length: 5 }, () => upload("image/png", { size: 100 * MB })),
  );
  await t.mutation(sendMessage, { userId, attachments: fiveAt100Mb });
  await finish();
  expect(requests[0].messages.find((m) => m.role === "user").content).toHaveLength(5);
  expect(downloads).toEqual([]);

  const bucketOversized = await upload("image/png", {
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
    if (n === 1) return bashCall("pwd");
    if (n === 2) return Response.json({ error: { message: "Busy", code: 503 } }, { status: 503 });
    return stream({ content: "Recovered" });
  });
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Check pwd" });
  await finish();
  expect(requests).toHaveLength(3);
  expect(requests[2].messages.at(-1)).toEqual(requests[1].messages.at(-1));
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.map(({ role, status, text }) => [role, status, text])).toEqual([
    ["user", "success", "Check pwd"],
    ["assistant", "success", "Recovered"],
  ]);
});

test("a restarted action resumes from a saved tool result before the workflow journal catches up", async () => {
  const { t, userId, requests, finish } = await setup((n) =>
    n === 1 ? bashCall("pwd") : stream({ content: "Finished" }),
  );
  const { threadId, userMessageId } = await t.mutation(sendMessage, { userId, message: "Check pwd" });
  // Commit the first result without advancing the scheduler, then replay the same step.
  const step = {
    threadId,
    userId,
    after: userMessageId,
    promptMessageId: userMessageId,
    order: 0,
    index: 0,
  };
  const saved = await t.action(internal.agent.workflow.streamStep, step);
  expect(saved).not.toBe("done");
  expect(saved).not.toBe("failed");
  expect(await t.action(internal.agent.workflow.streamStep, step)).toBe(saved);
  expect(requests).toHaveLength(1);
  await finish();
  expect(requests).toHaveLength(2);
  expect(requests[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "sh1" });
});

test("stopping between tool execution and continuation prevents the next workflow step and stops the sandbox", async () => {
  const { t, userId, requests, boatApi, mcpApi, boatCalls, finish } = await setup((n) =>
    n === 1 ? bashCall("pwd") : stream({ content: "Should not run" }),
  );
  const { threadId, userMessageId } = await t.mutation(sendMessage, { userId, message: "Check pwd" });
  const saved = await t.action(internal.agent.workflow.streamStep, {
    threadId,
    userId,
    after: userMessageId,
    promptMessageId: userMessageId,
    order: 0,
    index: 0,
  });
  expect(saved).not.toBe("done");
  expect(saved).not.toBe("failed");
  expect(await t.mutation(stopMessage, { userId, threadId })).toBe(true);
  expect(await t.mutation(stopMessage, { userId, threadId })).toBe(false);
  await finish();
  expect(requests).toHaveLength(1);
  expect(boatCalls.at(-1)).toEqual({ method: "POST", path: "/sandboxes/sb_1/stop", body: {} });
  expect(await t.query(boatApi.sandboxes.get, { ownerId: userId, key: userId })).toMatchObject({
    state: "archived",
  });
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "failed", text: "Stopped by user" });
});

test("transient Boat 503 retries and self-heals sandboxes in error state", async () => {
  let creates = 0;
  const { t, userId, boatCalls, finish } = await setup(
    () => stream({ content: "Recovered" }),
    ({ method, path }) => {
      if (method === "POST" && path === "/sandboxes" && creates++ === 0)
        return Response.json({ error: { code: "no_ready_machine", message: "Busy" } }, { status: 503 });
    },
  );
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Hi" });
  await finish();
  expect(creates).toBe(2);
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /sandboxes",
    "POST /sandboxes",
    "POST /sandboxes/sb_1/stop",
  ]);
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Recovered" });
});

test("stale ready sandbox refreshes and resumes after TTL auto-stop", async () => {
  let remoteArchived = false;
  const { t, userId, boatApi, boatCalls, finish } = await setup(
    () => stream({ content: "Ok" }),
    ({ method, path }) => {
      if (method === "GET" && path === "/sandboxes/sb_1" && remoteArchived)
        return Response.json({ sandbox: { id: "sb_1", name: "test", state: "archived" } });
    },
  );
  // Provision once without stopping (simulates a cached ready row that later auto-stopped remotely).
  await t.action(boatApi.lifecycle.create, { ownerId: userId, key: userId });
  remoteArchived = true;
  boatCalls.length = 0;
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Resume please" });
  await finish();
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "GET /sandboxes/sb_1",
    "POST /sandboxes/sb_1/resume",
    "POST /sandboxes/sb_1/stop",
  ]);
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Ok" });
});

test("a sandbox left in error state is destroyed and recreated on the next turn", async () => {
  let broken = true;
  const { t, userId, boatApi, boatCalls, finish } = await setup(
    () => stream({ content: "Fresh" }),
    ({ method, path }) => {
      if (method === "POST" && path === "/sandboxes" && broken) {
        broken = false;
        return Response.json({ sandbox: { id: "sb_bad", name: "test", state: "error" } });
      }
    },
  );
  await t.action(boatApi.lifecycle.create, { ownerId: userId, key: userId });
  boatCalls.length = 0;
  const { threadId } = await t.mutation(sendMessage, { userId, message: "Try again" });
  await finish();
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "DELETE /sandboxes/sb_bad",
    "POST /sandboxes",
    "POST /sandboxes/sb_1/stop",
  ]);
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Fresh" });
});

test("500 MB attachment limit applies per message rather than across thread history", async () => {
  const { t, userId, upload, finish } = await setup();
  const MB = 1024 * 1024;
  const first = await Promise.all(Array.from({ length: 3 }, () => upload("image/png", { size: 100 * MB })));
  const second = await Promise.all(Array.from({ length: 3 }, () => upload("image/png", { size: 100 * MB })));
  const { threadId } = await t.mutation(sendMessage, { userId, attachments: first });
  await finish();
  await t.mutation(sendMessage, { userId, threadId, attachments: second });
  await finish();
  const { page } = await t.query(getMessages, {
    threadId,
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.filter((m) => m.role === "assistant").every((m) => m.status === "success")).toBe(true);
});

test("sandbox create and resume inject personal GitHub, Convex, and Disposabl CLI auth and refresh expired GitHub tokens", async () => {
  let validGithubToken = "ghu_initial_token";
  const convexToken = "team:acme|secret_team_token";
  const providerCalls = [];
  const { t, userId, mcpApi, boatCalls, finish } = await setup(
    (n) => (n === 1 ? bashCall("disposabl whoami") : stream({ content: "Authenticated" })),
    undefined,
    async (request) => {
      const { host, pathname } = new URL(request.url);
      providerCalls.push(`${request.method} ${host}${pathname}`);
      if (host === "api.github.com" && pathname === "/user") {
        if (request.headers.get("authorization") === `token ${validGithubToken}`) {
          return Response.json({ id: 7, login: "octocat" });
        }
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      if (host === "github.com" && pathname === "/login/oauth/access_token") {
        const body = new URLSearchParams(await request.text());
        expect(body.get("grant_type")).toBe("refresh_token");
        expect(body.get("refresh_token")).toBe("ghr_refresh_1");
        validGithubToken = "ghu_refreshed_token";
        return Response.json({
          access_token: validGithubToken,
          refresh_token: "ghr_refresh_2",
        });
      }
      if (host === "api.convex.dev" && pathname === "/v1/token_details") {
        expect(request.headers.get("authorization")).toBe(`Bearer ${convexToken}`);
        return Response.json({ type: "teamToken", teamId: 99 });
      }
    },
  );

  const sealedUserToken = await sealSecret(userId, "github:7", validGithubToken);
  const sealedRefreshToken = await sealSecret(userId, "github:7", "ghr_refresh_1");
  const sealedAccessToken = await sealSecret(userId, "convex:99", convexToken);
  await t.run(({ db }) =>
    db.insert("connections", {
      userId,
      github: {
        owner: "octocat",
        installationId: "123",
        member: { id: 7, login: "octocat" },
        sealedUserToken,
        sealedRefreshToken,
      },
      convex: { teamId: 99, teamSlug: "acme", sealedAccessToken },
    }),
  );

  // Step 0 opens the sandbox and leaves it running after a tool call so we can verify the key is live mid-turn.
  const { threadId, userMessageId } = await t.mutation(sendMessage, { userId, message: "Check auth" });
  const saved = await t.action(internal.agent.workflow.streamStep, {
    threadId,
    userId,
    after: userMessageId,
    promptMessageId: userMessageId,
    order: 0,
    index: 0,
  });
  expect(saved).not.toBe("done");
  expect(saved).not.toBe("failed");

  const createEnv = { ...boatCalls[0].body.env };
  const createdApiKey = createEnv.DISPOSABL_API_KEY;
  expect(createdApiKey).toMatch(/^mcp_sk_/);
  expect(createEnv).toMatchObject({
    DISPOSABL_API_ORIGIN: TEST_SITE_URL,
    GH_TOKEN: "ghu_initial_token",
    GITHUB_TOKEN: "ghu_initial_token",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_1: expect.stringContaining("$GH_TOKEN"),
    CONVEX_OVERRIDE_ACCESS_TOKEN: convexToken,
    CONVEX_ACCESS_TOKEN: convexToken,
  });

  // The minted Disposabl CLI key is valid mid-turn for this user and grants CLI scopes.
  const verified = await t.query(mcpApi.tokens.verify, {
    hash: sha256Hex(createdApiKey),
    now: Date.now(),
  });
  expect(verified).toMatchObject({
    userId,
    kind: "apiKey",
    resource: `${TEST_SITE_URL}/mcp`,
  });
  expect(verified.scopes).toContain("users_me");
  expect(verified.scopes).toContain("apps_list");
  expect(verified.scopes).toContain("connections_list");

  // Completing the turn stops the sandbox and revokes the managed CLI key.
  await finish();
  expect(
    await t.query(mcpApi.tokens.verify, { hash: sha256Hex(createdApiKey), now: Date.now() }),
  ).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);

  // On the next turn, expire the initial GitHub token and verify resume receives the refreshed token and a new CLI key.
  validGithubToken = "ghu_expired_now";
  boatCalls.length = 0;
  await t.mutation(sendMessage, { userId, threadId, message: "Push changes" });
  await finish();

  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /sandboxes/sb_1/resume",
    "POST /sandboxes/sb_1/stop",
  ]);
  const resumedApiKey = boatCalls[0].body.env.DISPOSABL_API_KEY;
  expect(resumedApiKey).toMatch(/^mcp_sk_/);
  expect(resumedApiKey).not.toBe(createdApiKey);
  expect(boatCalls[0].body.env).toMatchObject({
    DISPOSABL_API_ORIGIN: TEST_SITE_URL,
    GH_TOKEN: "ghu_refreshed_token",
    GITHUB_TOKEN: "ghu_refreshed_token",
    CONVEX_OVERRIDE_ACCESS_TOKEN: convexToken,
    CONVEX_ACCESS_TOKEN: convexToken,
  });
  const updated = await t.query(internal.connections.internal.get, { userId });
  expect(updated.github.sealedUserToken).not.toBe(sealedUserToken);
  expect(updated.github.sealedRefreshToken).not.toBe(sealedRefreshToken);
  expect(providerCalls).toContain("POST github.com/login/oauth/access_token");
});

test("sandbox create and resume mint an organization GitHub installation token when no personal token is stored", async () => {
  const tokenRequestBodies = [];
  let tokenCount = 0;
  const { t, userId, boatCalls, finish } = await setup(
    () => stream({ content: "Org ready" }),
    undefined,
    async (request) => {
      const { host, pathname } = new URL(request.url);
      if (host === "api.github.com" && pathname === "/app/installations/42") {
        return Response.json({
          id: 42,
          app_slug: "disposabl-dev",
          account: { type: "Organization", login: "acme-org" },
        });
      }
      if (host === "api.github.com" && pathname === "/app/installations/42/access_tokens") {
        tokenRequestBodies.push(await request.text());
        return Response.json({ token: `ghs_org_token_${++tokenCount}` }, { status: 201 });
      }
      if (host === "api.github.com" && pathname === "/orgs/acme-org/memberships/alice") {
        return Response.json({ state: "active", role: "admin", user: { id: 22, login: "alice" } });
      }
    },
  );

  await t.run(({ db }) =>
    db.insert("connections", {
      userId,
      github: {
        owner: "acme-org",
        installationId: "42",
        member: { id: 22, login: "alice" },
      },
    }),
  );

  const { threadId } = await t.mutation(sendMessage, { userId, message: "Clone org repo" });
  await finish();
  expect(boatCalls[0].body.env).toMatchObject({
    GH_TOKEN: "ghs_org_token_1",
    GITHUB_TOKEN: "ghs_org_token_1",
    GIT_CONFIG_COUNT: "2",
    DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
    DISPOSABL_API_ORIGIN: TEST_SITE_URL,
  });
  expect(boatCalls[0].body.env.CONVEX_OVERRIDE_ACCESS_TOKEN).toBeUndefined();
  // Full installation permissions are requested (no restricted permissions payload).
  expect(tokenRequestBodies[0]).toBe("");

  boatCalls.length = 0;
  await t.mutation(sendMessage, { userId, threadId, message: "Resume org repo" });
  await finish();
  expect(boatCalls[0]).toMatchObject({
    method: "POST",
    path: "/sandboxes/sb_1/resume",
    body: {
      noEnv: true,
      ttlSeconds: 1800,
      env: expect.objectContaining({
        GH_TOKEN: "ghs_org_token_2",
        GITHUB_TOKEN: "ghs_org_token_2",
      }),
    },
  });
});

test("revoked GitHub and Convex connections degrade gracefully while keeping Disposabl CLI auto-login", async () => {
  const { t, userId, mcpApi, boatCalls, finish } = await setup(
    () => stream({ content: "Still works" }),
    undefined,
    async (request) => {
      const { host, pathname } = new URL(request.url);
      if (host === "api.github.com" && pathname === "/user") {
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      if (host === "api.convex.dev" && pathname === "/v1/token_details") {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
    },
  );

  await t.run(async ({ db }) =>
    db.insert("connections", {
      userId,
      github: {
        owner: "octocat",
        installationId: "123",
        member: { id: 7, login: "octocat" },
        sealedUserToken: await sealSecret(userId, "github:7", "ghu_revoked"),
      },
      convex: {
        teamId: 99,
        teamSlug: "acme",
        sealedAccessToken: await sealSecret(userId, "convex:99", "team:acme|revoked"),
      },
    }),
  );

  const { threadId } = await t.mutation(sendMessage, { userId, message: "Hello" });
  await finish();
  expect(boatCalls[0].body.env).toEqual({
    DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
    DISPOSABL_API_ORIGIN: TEST_SITE_URL,
  });
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  const { page } = await t.query(getMessages, { threadId, userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Still works" });
});
