import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { defineTestApp } from "convex-test";
import { actionGeneric, queryGeneric } from "convex/server";
import * as fxRunner from "../convex/agent/fxRunner";
import * as agent from "../convex/agent/internal";
import * as persistence from "../convex/agent/persistence";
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
  "agent/fxRunner": fxRunner,
  "agent/internal": agent,
  "agent/persistence": persistence,
  "agent/workflow": workflow,
  "connections/internal": connections,
  platformKeys,
});
const { sendMessage, stopMessage, getMessages, getUsage } = internal.agent.internal;
const paginationOpts = { cursor: null, numItems: 2 };
const streamArgs = { kind: "list" };
const model = "meta/muse-ember-1.1:free";
const GATEWAY_CHAT_URL = "https://ai-gateway.convex.test/v1/chat/completions";
const SAMPLE_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SAMPLE_PNG_BYTES = Buffer.from(SAMPLE_PNG_B64, "base64");
const originalFetch = globalThis.fetch;
// Yields a few ms of real wall-clock time without blocking the event loop or being intercepted by jest.useFakeTimers().
const sleepReal = async () => {
  await Bun.spawn(["sleep", "0.01"], { stdout: "ignore", stderr: "ignore" }).exited;
};
const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");

function toolCallStream(name, args, id = "tc1", usage) {
  return stream(
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    "tool_calls",
    usage,
  );
}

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

function stream(delta, finish_reason = "stop", usage) {
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason }], ...(usage ? { usage } : {}) },
  ];
  const chunks = events.map((event) =>
    JSON.stringify({
      id: "test",
      model,
      object: "chat.completion.chunk",
      created: 1,
      ...event,
    }),
  );
  return new Response([...chunks, "[DONE]"].map((chunk) => `data: ${chunk}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function completionJson(content, usage) {
  return Response.json({
    id: "compact-1",
    model,
    object: "chat.completion",
    created: 1,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  });
}

function bashCall(command = "echo ok", id = "sh1", usage) {
  return stream(
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: "function",
          function: { name: "bash", arguments: JSON.stringify({ command }) },
        },
      ],
    },
    "tool_calls",
    usage,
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
      const custom = await boatHandler?.({ method, path, body, count: boatCalls.length });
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
      if (href.includes("realpng=1")) {
        return new Response(SAMPLE_PNG_BYTES, { headers: { "Content-Type": "image/png" } });
      }
      return new Response("sample");
    }
    const parsed = JSON.parse(init.body);
    requests.push({ url: href, ...parsed });
    return reply(requests.length, parsed);
  };
  async function upload(contentType, override, bodyOverride) {
    const file = await t.mutation(uploads.lib.generateUploadUrl, { userId, contentType });
    const storageId = await t.action(uploads.test.upload, {
      type: file.contentType,
      body: bodyOverride ?? `sample:${file.fileId}`,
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

const SANDBOX_SNAPSHOT = "android-dual-emu";
const sandboxKey = (userId) => `${userId}:${SANDBOX_SNAPSHOT}`;
const ANDROID_ENV = {
  ANDROID_HOME: "/opt/android-sdk",
  ANDROID_SDK_ROOT: "/opt/android-sdk",
  JAVA_HOME: "/usr/lib/jvm/java-21-openjdk-amd64",
};
const INSTALL_DISPOSABL_CLI_CALL = {
  method: "POST",
  path: "/sandboxes/sb_1/commands",
  body: {
    command:
      'npm install -g @disposabl/cli@latest; command -v one >/dev/null 2>&1 || (curl -fsSL https://onestack.dev/install.sh | ONE_NO_MODIFY_PATH=1 sh && ln -sf "$HOME/.local/bin/one" "$(dirname "$(command -v node)")/one")',
    timeoutSeconds: 90,
  },
};

test("one persistent thread per user runs bash tool calls and continuations in durable steps with append-only prefix", async () => {
  const { t, userId, requests, boatApi, mcpApi, boatCalls, finish, workflowApi } = await setup((n) =>
    n === 1 ? bashCall("ls -la") : stream({ content: "Done" }),
  );
  const first = await t.mutation(sendMessage, { userId, message: "List files" });
  expect(first.steered).toBe(false);
  await finish();
  const { page: runs } = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    url: GATEWAY_CHAT_URL,
    model,
    stream: true,
    user: userId,
    cache_control: { type: "ephemeral" },
  });
  expect(typeof requests[0].session_id).toBe("string");
  expect(requests[0].prompt_cache_key).toBe(requests[0].session_id);
  expect(requests[1].session_id).toBe(requests[0].session_id);
  expect(requests[1].prompt_cache_key).toBe(requests[0].prompt_cache_key);
  expect(requests[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "sh1" });
  // Request 1 must be a strict append-only extension of request 0 for prompt caching.
  expect(requests[1].messages.slice(0, requests[0].messages.length)).toEqual(requests[0].messages);
  const createdKey = boatCalls[0].body.env.DISPOSABL_API_KEY;
  expect(boatCalls).toEqual([
    {
      method: "POST",
      path: "/sandboxes",
      body: {
        from: SANDBOX_SNAPSHOT,
        type: "large",
        noEnv: true,
        ttlSeconds: 1800,
        env: {
          DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
          DISPOSABL_API_ORIGIN: TEST_SITE_URL,
          ...ANDROID_ENV,
        },
      },
    },
    INSTALL_DISPOSABL_CLI_CALL,
    { method: "POST", path: "/sandboxes/sb_1/commands", body: { command: "ls -la", timeoutSeconds: 300 } },
    { method: "POST", path: "/sandboxes/sb_1/stop", body: {} },
  ]);
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(createdKey), now: Date.now() })).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  expect(await t.query(boatApi.sandboxes.get, { ownerId: userId, key: sandboxKey(userId) })).toMatchObject({
    ownerId: userId,
    key: sandboxKey(userId),
    state: "archived",
  });
  const steps = await t.query(workflowApi.workflow.listSteps, {
    workflowId: runs[0].workflowId,
    order: "asc",
    paginationOpts,
  });
  // libfx runs the entire multi-step turn inside one minimal workflow step.
  expect(steps.page).toHaveLength(1);
  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ status: "success", text: "Done" });

  // A follow-up turn without threadId continues the exact same persistent thread, resumes the sandbox with a fresh CLI key, and revokes it on stop.
  const followUp = await t.mutation(sendMessage, { userId, message: "Again" });
  expect(followUp.steered).toBe(false);
  await finish();
  expect(requests).toHaveLength(3);
  // Request 2 must preserve the exact prefix of request 1 + assistant reply + new user turn.
  expect(requests[2].messages.slice(0, requests[1].messages.length)).toEqual(requests[1].messages);
  expect(requests[2].messages.at(-1)).toEqual({ role: "user", content: "Again" });
  const resumedKey = boatCalls[4].body.env.DISPOSABL_API_KEY;
  expect(boatCalls.slice(4)).toEqual([
    {
      method: "POST",
      path: "/sandboxes/sb_1/resume",
      body: {
        type: "large",
        noEnv: true,
        ttlSeconds: 1800,
        env: {
          DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
          DISPOSABL_API_ORIGIN: TEST_SITE_URL,
          ...ANDROID_ENV,
        },
      },
    },
    INSTALL_DISPOSABL_CLI_CALL,
    { method: "POST", path: "/sandboxes/sb_1/stop", body: {} },
  ]);
  expect(resumedKey).not.toBe(createdKey);
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(resumedKey), now: Date.now() })).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
});

test("empty initial state, pagination, steering before generation, and stopping queued steered replies", async () => {
  const { t, userId, finish, requests, workflowApi } = await setup();
  expect(await t.query(getMessages, { userId, paginationOpts, streamArgs })).toEqual({
    page: [],
    isDone: true,
    continueCursor: "",
    streams: { kind: "list", messages: [] },
  });
  expect(await t.mutation(stopMessage, { userId })).toBe(false);

  // Sending two messages back-to-back steers into the single active workflow instead of spawning two.
  const first = await t.mutation(sendMessage, { userId, message: "First" });
  const second = await t.mutation(sendMessage, { userId, message: "Second" });
  expect(first.steered).toBe(false);
  expect(second.steered).toBe(true);
  const runsBeforeStop = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(runsBeforeStop.page).toHaveLength(1);

  // Stopping cancels both the active turn and any queued steered messages.
  expect(await t.mutation(stopMessage, { userId })).toBe(true);
  await finish();
  expect(requests).toHaveLength(0);
  const latest = await t.query(getMessages, { userId, paginationOpts: { cursor: null, numItems: 10 }, streamArgs });
  expect(latest.streams.messages).toEqual([]);
  expect(latest.page).toMatchObject([
    { id: first.userMessageId, text: "First" },
    { id: second.userMessageId, text: "Second" },
    { role: "assistant", status: "failed", text: "Stopped by user" },
  ]);
  expect(await t.mutation(stopMessage, { userId })).toBe(false);

  // Subsequent messages after stopping work normally and paginate cleanly.
  const third = await t.mutation(sendMessage, { userId, message: "Third" });
  expect(third.steered).toBe(false);
  await finish();
  const page1 = await t.query(getMessages, { userId, paginationOpts, streamArgs });
  expect(page1.isDone).toBe(false);
  expect(page1.page).toMatchObject([
    { id: third.userMessageId, text: "Third" },
    { role: "assistant", status: "success", text: "Hello" },
  ]);
  const page2 = await t.query(getMessages, {
    userId,
    paginationOpts: { ...paginationOpts, cursor: page1.continueCursor },
  });
  expect(page2.page.length).toBeGreaterThan(0);
});

test("steering while bash is executing pivots the active workflow without restarting the sandbox", async () => {
  let commandStarted;
  let releaseCommand;
  const commandInFlight = new Promise((resolve) => {
    commandStarted = resolve;
  });
  const waitForSteer = new Promise((resolve) => {
    releaseCommand = resolve;
  });
  const { t, userId, requests, mcpApi, boatCalls, workflowApi, finish } = await setup(
    (n) => (n === 1 ? bashCall("ls -la") : stream({ content: "Pivoted to git status" })),
    async ({ method, path, body }) => {
      // Pause the sandbox command so the test can send steering messages while bash is executing.
      if (method === "POST" && path.endsWith("/commands") && body?.command === "ls -la") {
        commandStarted();
        await waitForSteer;
      }
    },
  );

  await t.mutation(sendMessage, { userId, message: "List files and run tests" });
  // Advance scheduler until the bash command fetch is in-flight.
  const tick = async () => {
    jest.advanceTimersByTime(250);
    await sleepReal(5);
  };
  let started = false;
  commandInFlight.then(() => {
    started = true;
  });
  for (let i = 0; i < 60 && !started; i++) await tick();
  expect(started).toBe(true);

  const liveKey = boatCalls[0].body.env.DISPOSABL_API_KEY;
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(liveKey), now: Date.now() })).toMatchObject({
    userId,
    kind: "apiKey",
  });

  const steered = await t.mutation(sendMessage, { userId, message: "Actually just check git status" });
  expect(steered.steered).toBe(true);
  const steeredMsgId = steered.userMessageId;
  releaseCommand();
  await finish();

  // Only one workflow ran, steering happened in-place inside libfx without restarting the sandbox, and stopped once at the end.
  const runs = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(runs.page).toHaveLength(1);
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /sandboxes",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/stop",
  ]);
  expect(boatCalls[1]).toEqual(INSTALL_DISPOSABL_CLI_CALL);
  expect(await t.query(mcpApi.tokens.verify, { hash: sha256Hex(liveKey), now: Date.now() })).toBeNull();
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);

  // Step 1 kept the exact append-only prefix from Step 0 + tool call + tool result + steered user message.
  expect(requests).toHaveLength(2);
  expect(requests[1].messages.slice(0, requests[0].messages.length)).toEqual(requests[0].messages);
  expect(requests[1].messages.slice(-2)).toMatchObject([
    { role: "tool", tool_call_id: "sh1" },
    { role: "user", content: expect.stringContaining("Actually just check git status") },
  ]);

  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.some((m) => m.id === steeredMsgId)).toBe(true);
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "success", text: "Pivoted to git status" });
});

test("steering multiple rapid messages before generation coalesces them into one turn", async () => {
  const { t, userId, requests, workflowApi, finish } = await setup(() =>
    stream({ content: "Got both messages" }),
  );
  const first = await t.mutation(sendMessage, { userId, message: "Hey" });
  const second = await t.mutation(sendMessage, { userId, message: "Build a notes app" });
  expect(first.steered).toBe(false);
  expect(second.steered).toBe(true);
  await finish();

  const runs = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(runs.page).toHaveLength(1);
  expect(requests).toHaveLength(1);
  const userContent = String(requests[0].messages.at(-1).content);
  expect(userContent).toContain("Hey");
  expect(userContent).toContain("Build a notes app");
});

test("multiple messages sent while the agent is processing are all added as steer in order", async () => {
  let commandStarted;
  let releaseCommand;
  const commandInFlight = new Promise((resolve) => {
    commandStarted = resolve;
  });
  const waitForSteers = new Promise((resolve) => {
    releaseCommand = resolve;
  });
  const { t, userId, requests, boatCalls, workflowApi, finish } = await setup(
    (n) => (n === 1 ? bashCall("disposabl apps list") : stream({ content: "Handled all steers" })),
    async ({ method, path, body }) => {
      if (method === "POST" && path.endsWith("/commands") && body?.command === "disposabl apps list") {
        commandStarted();
        await waitForSteers;
      }
    },
  );

  const first = await t.mutation(sendMessage, { userId, message: "List my apps" });
  expect(first.steered).toBe(false);

  let started = false;
  commandInFlight.then(() => {
    started = true;
  });
  for (let i = 0; i < 60 && !started; i++) {
    jest.advanceTimersByTime(250);
    await sleepReal(5);
  }
  expect(started).toBe(true);

  const steer1 = await t.mutation(sendMessage, { userId, message: "Delete app A" });
  const steer2 = await t.mutation(sendMessage, { userId, message: "Also delete app B" });
  const steer3 = await t.mutation(sendMessage, { userId, message: "Keep Disposabl untouched" });
  expect([steer1.steered, steer2.steered, steer3.steered]).toEqual([true, true, true]);

  releaseCommand();
  await finish();

  const runs = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(runs.page).toHaveLength(1);
  expect(boatCalls.filter((c) => c.body?.command === INSTALL_DISPOSABL_CLI_CALL.body.command)).toHaveLength(1);
  expect(requests).toHaveLength(2);
  expect(requests[1].messages.slice(-4)).toMatchObject([
    { role: "tool", tool_call_id: "sh1" },
    { role: "user", content: expect.stringContaining("Delete app A") },
    { role: "user", content: expect.stringContaining("Also delete app B") },
    { role: "user", content: expect.stringContaining("Keep Disposabl untouched") },
  ]);
  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "success", text: "Handled all steers" });
});

test("libfx loads default skills, inspects PNG screenshots visually via read_file, and tracks prompt cache hit rates", async () => {
  const { t, userId, requests, boatCalls, finish } = await setup(
    (n) => {
      if (n === 1) {
        return toolCallStream("read_file", { path: "/tmp/android-screen.png" }, "img1", {
          prompt_tokens: 1_000,
          completion_tokens: 40,
          total_tokens: 1_040,
          prompt_tokens_details: { cached_tokens: 0 },
          cost: 0.001,
        });
      }
      if (n === 2) {
        return stream({ content: "Screenshot inspected: layout looks clean." }, "stop", {
          prompt_tokens: 1_400,
          completion_tokens: 30,
          total_tokens: 1_430,
          prompt_tokens_details: { cached_tokens: 950 },
          cost: 0.0015,
        });
      }
      return stream({ content: "Follow-up confirmed with warm cache." }, "stop", {
        prompt_tokens: 1_600,
        completion_tokens: 20,
        total_tokens: 1_620,
        prompt_tokens_details: { cached_tokens: 1_380 },
        cost: 0.001,
      });
    },
    ({ method, path }) => {
      if (method === "GET" && path.startsWith("/sandboxes/sb_1/files")) {
        return Response.json({ content: SAMPLE_PNG_B64 });
      }
    },
  );

  await t.mutation(sendMessage, { userId, message: "Inspect /tmp/android-screen.png" });
  await finish();

  // Default libfx skills are present in the system prompt.
  const systemPrompt = requests[0].messages[0].content;
  expect(systemPrompt).toContain('<skill name="disposabl-workflow">');
  expect(systemPrompt).toContain('<skill name="android-emulator-qa">');
  expect(systemPrompt).toContain('<skill name="ui-design-craft">');

  // read_file read base64 from Boat and libfx attached a real image_url block to the model request.
  expect(boatCalls.some((c) => c.method === "GET" && c.path.startsWith("/sandboxes/sb_1/files"))).toBe(true);
  const hasImagePart = requests[1].messages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((p) => p.type === "image_url" && p.image_url?.url?.startsWith("data:image/png;base64,")),
  );
  expect(hasImagePart).toBe(true);

  // Follow-up turn resumes from Convex fxSessions / fxJournal persistence and keeps prompt cache warm.
  await t.mutation(sendMessage, { userId, message: "Double check spacing" });
  await finish();
  expect(requests).toHaveLength(3);
  expect(requests[2].session_id).toBe(requests[0].session_id);
  expect(requests[2].prompt_cache_key).toBe(requests[0].prompt_cache_key);
  expect(requests[2].cache_control).toEqual({ type: "ephemeral" });

  // Verify Convex libfx persistence tables recorded the session.
  const persisted = await t.run(async ({ db }) => ({
    sessions: await db.query("fxSessions").collect(),
    journal: await db.query("fxJournal").collect(),
  }));
  expect(persisted.sessions).toHaveLength(1);
  expect(persisted.sessions[0].headCursor).not.toBeNull();
  expect(persisted.journal.length).toBeGreaterThan(0);

  // Verify cumulative token counts, gateway cost, and cache hit rate.
  const usage = await t.query(getUsage, { userId });
  expect(usage.model).toBe(model);
  expect(usage.totalInputTokens).toBe(4_000);
  expect(usage.totalCachedInputTokens).toBe(2_330);
  expect(usage.totalOutputTokens).toBe(90);
  expect(usage.totalCostUsd).toBeCloseTo(0.0035, 6);
  expect(usage.cacheHitRate).toBeCloseTo(2_330 / 4_000, 6);
});

test("subagent tool spawns scoped child libfx engines with per-role models and aggregates usage", async () => {
  const { t, userId, requests, finish } = await setup((n, body) => {
    if (n === 1) {
      return toolCallStream(
        "subagent",
        {
          role: "research",
          task: "Inspect README.md and summarize architecture",
          model: "anthropic/claude-haiku-5.5",
        },
        "sub1",
        {
          prompt_tokens: 500,
          completion_tokens: 30,
          prompt_tokens_details: { cached_tokens: 0 },
          cost: 0.001,
        },
      );
    }
    if (n === 2) {
      // Child research subagent call.
      expect(body.model).toBe("anthropic/claude-haiku-5.5");
      const childToolNames = body.tools.map((toolDef) => toolDef.function.name);
      expect(childToolNames).toContain("read_file");
      expect(childToolNames).toContain("web_search");
      expect(childToolNames).not.toContain("bash");
      expect(childToolNames).not.toContain("write_file");
      expect(childToolNames).not.toContain("subagent");
      return stream({ content: "Architecture summary from research subagent." }, "stop", {
        prompt_tokens: 300,
        completion_tokens: 45,
        prompt_tokens_details: { cached_tokens: 200 },
        cost: 0.0005,
      });
    }
    return stream({ content: "Subagent finished and reported back." }, "stop", {
      prompt_tokens: 700,
      completion_tokens: 25,
      prompt_tokens_details: { cached_tokens: 450 },
      cost: 0.001,
    });
  });

  await t.mutation(sendMessage, { userId, message: "Research the architecture using a subagent" });
  await finish();

  expect(requests).toHaveLength(3);
  expect(requests[0].model).toBe(model);
  expect(requests[1].model).toBe("anthropic/claude-haiku-5.5");
  expect(requests[2].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "sub1" });
  expect(requests[2].messages.at(-1).content).toContain("Architecture summary from research subagent.");

  const usage = await t.query(getUsage, { userId });
  expect(usage.totalInputTokens).toBe(1_500);
  expect(usage.totalCachedInputTokens).toBe(650);
  expect(usage.totalOutputTokens).toBe(100);
  expect(usage.totalCostUsd).toBeCloseTo(0.0025, 6);
});

test("web_search tool uses Meta native web search via Convex AI Gateway and returns citations + cost", async () => {
  const { t, userId, requests, finish } = await setup((n, body) => {
    if (n === 1) {
      return toolCallStream("web_search", { query: "Convex AI Gateway latest models", maxResults: 3 }, "ws1");
    }
    if (n === 2) {
      // Meta native web search grounding request.
      expect(body).toMatchObject({
        model,
        user: userId,
        plugins: [{ id: "web", engine: "native", max_results: 3 }],
        web_search_options: { search_context_size: "medium" },
      });
      return Response.json({
        id: "ws-resp-1",
        model,
        object: "chat.completion",
        created: 1,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "Convex AI Gateway supports Meta Muse models with native search.",
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {
                    title: "Convex AI Gateway Docs",
                    url: "https://docs.convex.dev/ai-gateway",
                    content: "Unified gateway for models and search.",
                  },
                },
              ],
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 40,
          cost: 0.0025,
        },
      });
    }
    return stream({ content: "Found the latest Convex AI Gateway docs." });
  });

  await t.mutation(sendMessage, { userId, message: "Look up Convex AI Gateway models" });
  await finish();

  expect(requests).toHaveLength(3);
  const toolResult = JSON.parse(requests[2].messages.at(-1).content);
  expect(toolResult).toMatchObject({
    query: "Convex AI Gateway latest models",
    model,
    answer: "Convex AI Gateway supports Meta Muse models with native search.",
    sources: [
      {
        title: "Convex AI Gateway Docs",
        url: "https://docs.convex.dev/ai-gateway",
      },
    ],
  });
  const usage = await t.query(getUsage, { userId });
  expect(usage.totalCostUsd).toBeCloseTo(0.0025, 6);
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
  const png = await upload("image/png", { url: "https://storage.example.com/api/storage/img?realpng=1" });
  const other = await t.run(({ db }) => db.insert("users", {}));
  await expect(t.mutation(sendMessage, { userId: other, attachments: [png] })).rejects.toThrow(
    "File not found",
  );
  const { page: runs } = await t.query(workflowApi.workflow.list, {
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  expect(runs).toEqual([]);
  await t.mutation(sendMessage, {
    userId,
    attachments: [
      { ...png, filename: "test.png" },
      { ...(await upload("application/pdf")), filename: "test.pdf" },
      await upload("audio/mpeg"),
      await upload("text/plain"),
    ],
  });
  const { page } = await t.query(getMessages, { userId, paginationOpts });
  expect(page[0].parts[0]).toMatchObject({
    type: "file",
    mediaType: "image/png",
    filename: "test.png",
    url: expect.stringContaining("/api/storage/"),
  });
  await finish();
  const userMessage = requests[0].messages.find((m) => m.role === "user");
  expect(Array.isArray(userMessage.content)).toBe(true);
  expect(
    userMessage.content.some(
      (p) => p.type === "image_url" && p.image_url?.url === `data:image/png;base64,${SAMPLE_PNG_B64}`,
    ),
  ).toBe(true);
  const joinedText = userMessage.content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  expect(joinedText).toContain("test.pdf");
  expect(joinedText).toContain("audio/mpeg");
  expect(joinedText).toContain("text/plain");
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
    Array.from({ length: 5 }, () => upload("application/pdf", { size: 100 * MB })),
  );
  await t.mutation(sendMessage, { userId, attachments: fiveAt100Mb });
  await finish();
  expect(String(requests[0].messages.find((m) => m.role === "user").content).split("[Attached file").length - 1).toBe(5);
  expect(downloads).toEqual([]);

  const bucketOversized = await upload("image/png", {
    size: undefined,
    url: `https://bucket.example.com/api/storage/big?size=${100 * MB + 1}`,
  });
  await t.mutation(sendMessage, { userId, attachments: [bucketOversized] });
  await finish();
  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "failed" });
  expect(downloads.at(-1)).toMatchObject({ range: "bytes=0-0" });
});

test("each user gets an isolated persistent thread", async () => {
  const { t, userId, finish } = await setup();
  await t.mutation(sendMessage, { userId, message: "Private" });
  await finish();
  const otherUserId = await t.run(({ db }) => db.insert("users", {}));
  expect(await t.query(getMessages, { userId: otherUserId, paginationOpts, streamArgs })).toEqual({
    page: [],
    isDone: true,
    continueCursor: "",
    streams: { kind: "list", messages: [] },
  });
  expect(await t.mutation(stopMessage, { userId: otherUserId })).toBe(false);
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
  await t.mutation(sendMessage, { userId, message: "Hello" });
  const list = () => t.query(getMessages, { userId, paginationOpts, streamArgs });
  const tick = async () => {
    jest.advanceTimersByTime(300);
    await sleepReal(5);
  };
  for (let i = 0; i < 60 && !controller; i++) await tick();
  const [{ streamId }] = (await list()).streams.messages;
  const first = (await stream({ content: "Partial." }).text()).split("\n\n")[0];
  controller.enqueue(new TextEncoder().encode(first + "\n\n"));
  await tick();
  await tick();
  await tick();
  const sync = (cursor) =>
    t.query(getMessages, {
      userId,
      paginationOpts: { cursor: null, numItems: 0 },
      streamArgs: { kind: "deltas", cursors: [{ streamId, cursor }] },
    });
  const { deltas } = (await sync(0)).streams;
  expect(deltas.flatMap((d) => d.parts)).toContainEqual(
    expect.objectContaining({ type: "text-delta", delta: "Partial." }),
  );
  expect((await sync(deltas.at(-1).end)).streams.deltas).toEqual([]);

  expect(await t.mutation(stopMessage, { userId })).toBe(true);
  await tick();
  controller.close();
  await t.finishInProgressScheduledFunctions();
  await tick();
  const stopped = await list();
  expect(stopped.streams.messages).toEqual([]);
  expect(stopped.page[1]).toMatchObject({ status: "failed", text: "Partial." });
  expect(await t.mutation(stopMessage, { userId })).toBe(false);
});

test("permanent gateway errors end the workflow without retrying", async () => {
  const { t, userId, finish, requests } = await setup(() =>
    Response.json({ error: { message: "Invalid input", code: 400 } }, { status: 400 }),
  );
  await t.mutation(sendMessage, { userId, message: "Bad request" });
  await finish();
  expect(requests).toHaveLength(1);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "failed" });
});

test("a temporary outage retries the continuation without replaying the tool", async () => {
  const { t, userId, finish, requests } = await setup((n) => {
    if (n === 1) return bashCall("pwd");
    if (n === 2) return Response.json({ error: { message: "Busy", code: 503 } }, { status: 503 });
    return stream({ content: "Recovered" });
  });
  await t.mutation(sendMessage, { userId, message: "Check pwd" });
  await finish();
  expect(requests).toHaveLength(3);
  expect(requests[2].messages.at(-1)).toEqual(requests[1].messages.at(-1));
  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.map(({ role, status, text }) => [role, status, text])).toEqual([
    ["user", "success", "Check pwd"],
    ["assistant", "success", "Recovered"],
  ]);
});

test("libfx yieldAt cleanly yields mid-turn and resumes from Convex persistence without replaying the tool", async () => {
  const { t, userId, requests, boatCalls, finish } = await setup((n) =>
    n === 1 ? bashCall("pwd") : stream({ content: "Finished after resume" }),
  );
  const { userMessageId } = await t.mutation(sendMessage, { userId, message: "Check pwd" });
  const yielded = await t.action(internal.agent.fxRunner.runTurn, {
    userId,
    promptMessageId: userMessageId,
    order: 0,
    resume: false,
    stepIndex: 0,
    yieldBudgetMs: 0,
  });
  expect(yielded).toMatchObject({ kind: "continue", order: 0, resume: true, nextStepIndex: 1 });
  expect(requests).toHaveLength(1);
  expect(boatCalls.filter((c) => c.body?.command === "pwd")).toHaveLength(1);

  const resumed = await t.action(internal.agent.fxRunner.runTurn, {
    userId,
    promptMessageId: userMessageId,
    order: 0,
    resume: true,
    stepIndex: 1,
  });
  expect(resumed).toEqual({ kind: "done" });
  expect(requests).toHaveLength(2);
  expect(requests[1].messages.some((m) => m.role === "tool" && m.tool_call_id === "sh1")).toBe(true);
  expect(boatCalls.filter((c) => c.body?.command === "pwd")).toHaveLength(1);
  await finish();
});

test("stopping after a yielded turn prevents continuation and stops the sandbox", async () => {
  const { t, userId, requests, boatApi, mcpApi, boatCalls, finish } = await setup((n) =>
    n === 1 ? bashCall("pwd") : stream({ content: "Should not run" }),
  );
  const { userMessageId } = await t.mutation(sendMessage, { userId, message: "Check pwd" });
  const yielded = await t.action(internal.agent.fxRunner.runTurn, {
    userId,
    promptMessageId: userMessageId,
    order: 0,
    resume: false,
    stepIndex: 0,
    yieldBudgetMs: 0,
  });
  expect(yielded).toMatchObject({ kind: "continue", order: 0, resume: true, nextStepIndex: 1 });
  expect(await t.mutation(stopMessage, { userId })).toBe(true);
  expect(await t.mutation(stopMessage, { userId })).toBe(false);
  await finish();
  expect(requests).toHaveLength(1);
  expect(boatCalls.at(-1)).toEqual({ method: "POST", path: "/sandboxes/sb_1/stop", body: {} });
  expect(await t.query(boatApi.sandboxes.get, { ownerId: userId, key: sandboxKey(userId) })).toMatchObject({
    state: "archived",
  });
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  const { page } = await t.query(getMessages, {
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
  await t.mutation(sendMessage, { userId, message: "Hi" });
  await finish();
  expect(creates).toBe(2);
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /sandboxes",
    "POST /sandboxes",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/stop",
  ]);
  expect(boatCalls[2]).toEqual(INSTALL_DISPOSABL_CLI_CALL);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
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
  await t.action(boatApi.lifecycle.create, { ownerId: userId, key: sandboxKey(userId) });
  remoteArchived = true;
  boatCalls.length = 0;
  await t.mutation(sendMessage, { userId, message: "Resume please" });
  await finish();
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "GET /sandboxes/sb_1",
    "POST /sandboxes/sb_1/resume",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/stop",
  ]);
  expect(boatCalls[2]).toEqual(INSTALL_DISPOSABL_CLI_CALL);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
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
  await t.action(boatApi.lifecycle.create, { ownerId: userId, key: sandboxKey(userId) });
  boatCalls.length = 0;
  await t.mutation(sendMessage, { userId, message: "Try again" });
  await finish();
  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "DELETE /sandboxes/sb_bad",
    "POST /sandboxes",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/stop",
  ]);
  expect(boatCalls[2]).toEqual(INSTALL_DISPOSABL_CLI_CALL);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Fresh" });
});

test("500 MB attachment limit applies per message rather than across thread history", async () => {
  const { t, userId, upload, finish } = await setup();
  const MB = 1024 * 1024;
  const first = await Promise.all(Array.from({ length: 3 }, () => upload("image/png", { size: 100 * MB })));
  const second = await Promise.all(Array.from({ length: 3 }, () => upload("image/png", { size: 100 * MB })));
  await t.mutation(sendMessage, { userId, attachments: first });
  await finish();
  await t.mutation(sendMessage, { userId, attachments: second });
  await finish();
  const { page } = await t.query(getMessages, {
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

  // Step 0 yields right after tool execution so we can verify the key is live mid-turn.
  const { userMessageId } = await t.mutation(sendMessage, { userId, message: "Check auth" });
  const saved = await t.action(internal.agent.fxRunner.runTurn, {
    userId,
    promptMessageId: userMessageId,
    order: 0,
    resume: false,
    stepIndex: 0,
    yieldBudgetMs: 0,
  });
  expect(saved).toMatchObject({ kind: "continue", order: 0, resume: true, nextStepIndex: 1 });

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
  await t.mutation(sendMessage, { userId, message: "Push changes" });
  await finish();

  expect(boatCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /sandboxes/sb_1/resume",
    "POST /sandboxes/sb_1/commands",
    "POST /sandboxes/sb_1/stop",
  ]);
  expect(boatCalls[1]).toEqual(INSTALL_DISPOSABL_CLI_CALL);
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

  await t.mutation(sendMessage, { userId, message: "Clone org repo" });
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
  await t.mutation(sendMessage, { userId, message: "Resume org repo" });
  await finish();
  expect(boatCalls[0]).toMatchObject({
    method: "POST",
    path: "/sandboxes/sb_1/resume",
    body: {
      type: "large",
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

  await t.mutation(sendMessage, { userId, message: "Hello" });
  await finish();
  expect(boatCalls[0].body.env).toEqual({
    DISPOSABL_API_KEY: expect.stringMatching(/^mcp_sk_/),
    DISPOSABL_API_ORIGIN: TEST_SITE_URL,
    ...ANDROID_ENV,
  });
  expect(await t.query(mcpApi.grants.list, { userId })).toEqual([]);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
  expect(page[1]).toMatchObject({ role: "assistant", status: "success", text: "Still works" });
});

test("supports large (>4000 char) bash commands, unlimited steps, and max reasoning effort", async () => {
  const largeScript = `cat <<'EOF' > /tmp/App.tsx\n${"x".repeat(6_000)}\nEOF`;
  const { t, userId, requests, boatCalls, finish } = await setup((n) => {
    if (n === 1) return bashCall(largeScript, "big1");
    if (n <= 20) return bashCall(`echo step-${n}`, `sh_${n}`);
    return stream({ content: "Completed 20 tool steps cleanly" });
  });

  await t.mutation(sendMessage, { userId, message: "Build a large multi-step app" });
  await finish();

  expect(requests).toHaveLength(21);
  expect(requests.every((r) => r.tool_choice === "auto" && r.reasoning_effort === "max")).toBe(true);
  expect(boatCalls.some((c) => c.body?.command === largeScript)).toBe(true);
  const { page } = await t.query(getMessages, {
    userId,
    paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page.at(-1)).toMatchObject({
    role: "assistant",
    status: "success",
    text: "Completed 20 tool steps cleanly",
  });
});

test("recreates sandbox from android-dual-emu when resume returns 404 for an externally deleted sandbox", async () => {
  let createCount = 0;
  const { t, userId, boatCalls, finish } = await setup(
    (n) => (n === 1 ? stream({ content: "First" }) : stream({ content: "Recovered" })),
    ({ method, path }) => {
      if (method === "POST" && path === "/sandboxes") {
        createCount += 1;
        return Response.json({ sandbox: { id: `sb_${createCount}`, name: "test", state: "ready" } });
      }
      if (method === "POST" && path === "/sandboxes/sb_2/stop") {
        return Response.json({ sandbox: { id: "sb_2", name: "test", state: "archived" } });
      }
      if (method === "POST" && path === "/sandboxes/sb_1/resume") {
        return new Response(JSON.stringify({ code: "sandbox_not_found", message: "Sandbox not found" }), {
          status: 404,
        });
      }
      if (method === "DELETE" && path === "/sandboxes/sb_1") {
        return new Response(JSON.stringify({ code: "sandbox_not_found", message: "Sandbox not found" }), {
          status: 404,
        });
      }
    },
  );

  await t.mutation(sendMessage, { userId, message: "Turn 1" });
  await finish();
  await t.mutation(sendMessage, { userId, message: "Turn 2" });
  await finish();

  expect(createCount).toBe(2);
  expect(boatCalls.filter((c) => c.method === "POST" && c.path === "/sandboxes")).toHaveLength(2);
  const { page } = await t.query(getMessages, { userId, paginationOpts });
  expect(page.at(-1)).toMatchObject({ role: "assistant", status: "success", text: "Recovered" });
});
