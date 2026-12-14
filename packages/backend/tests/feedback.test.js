import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { defineTestApp } from "convex-test";
import { httpRouter } from "convex/server";
import {
  DEFAULT_FEEDBACK_MODEL,
  processFeedback,
  publishToGitHub,
  scrubSecrets,
} from "../../disposabl-kit/server/feedback";
import * as feedback from "../convex/feedback";
import * as feedbackRelay from "../convex/deployments/feedback";
import { hashState } from "../convex/connections/flows";
import schema from "../convex/schema";

const router = httpRouter();
router.route({ path: "/github/feedback", method: "POST", handler: feedbackRelay.relayFeedback });

const { api, createTest } = defineTestApp({ schema }).defineModules({
  feedback,
  "deployments/feedback": feedbackRelay,
  http: { default: router },
});

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pkcs8Base64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");

beforeEach(() => {
  process.env.GITHUB_CLIENT_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = pkcs8Base64;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of [
    "GITHUB_CLIENT_ID",
    "GITHUB_APP_PRIVATE_KEY",
    "DISPOSABL_FEEDBACK_KEY",
    "DISPOSABL_FEEDBACK_URL",
    "FEEDBACK_GITHUB_REPO",
    "GITHUB_TOKEN",
  ]) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test("scrubSecrets redacts credentials, keys, tokens, and local user paths", () => {
  expect(DEFAULT_FEEDBACK_MODEL).toBe("anthropic/claude-haiku-5.5");
  const clean = scrubSecrets(
    "Bearer secret_token_12345 dsp_feedback_0123456789abcdef /Users/alice/app.ts?token=xyz sk-abcdef1234567890",
  );
  for (const leak of ["secret_token_12345", "dsp_feedback_0123456789", "/Users/alice/", "token=xyz", "sk-abcdef"]) {
    expect(clean).not.toContain(leak);
  }
});

test("processFeedback falls back cleanly without AI Gateway, uploads attachments, creates GitHub issue, and deletes temp blobs", async () => {
  const deleted = [];
  const calls = [];
  const blobs = new Map([
    ["s1", new Blob(["Bearer secret_token_12345 log line"], { type: "text/plain" })],
    ["s2", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" })],
  ]);

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.endsWith("/git/ref/heads/feedback-assets")) return new Response("{}", { status: 404 });
    if (url.endsWith("/git/blobs")) return Response.json({ sha: "blob1" });
    if (url.endsWith("/git/trees")) return Response.json({ sha: "tree1" });
    if (url.endsWith("/git/commits")) return Response.json({ sha: "commit1" });
    if (url.endsWith("/git/refs")) return Response.json({ ref: "refs/heads/feedback-assets" }, { status: 201 });
    if (url.includes("/contents/reports/")) return Response.json({ content: {} }, { status: 201 });
    if (url.endsWith("/issues")) return Response.json({ number: 7, html_url: "https://github.com/acme/app/issues/7" }, { status: 201 });
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const ctx = {
    storage: {
      get: async (id) => blobs.get(id) ?? null,
      delete: async (id) => {
        deleted.push(id);
      },
    },
  };

  const result = await processFeedback(
    ctx,
    {
      reportId: "fb_test_1",
      kind: "bug",
      message: "Crash on login\nDetails with Bearer secret_token_999999",
      source: "human",
      platform: "web",
      context: '{"route":"/"}',
      attachments: [
        { storageId: "s1", filename: "trace.log", contentType: "text/plain" },
        { storageId: "s2", filename: "shot.png", contentType: "image/png" },
      ],
    },
    { GITHUB_TOKEN: "ghp_test", FEEDBACK_GITHUB_REPO: "acme/app" },
  );

  expect(result).toEqual({ delivered: true, aiProcessed: false });
  expect(deleted).toEqual(["s1", "s2"]);
  const textUpload = calls.find((c) => c.url.includes("trace.log"));
  expect(atob(textUpload.body.content)).not.toContain("secret_token_12345");
  const issueCall = calls.find((c) => c.url.endsWith("/issues"));
  expect(issueCall.body.title).toBe("Crash on login");
  expect(issueCall.body.body).not.toContain("secret_token_999999");
  expect(issueCall.body.body).toContain("![shot.png]");
  expect(issueCall.body.body).toContain("[trace.log]");
  expect(issueCall.body.labels).toEqual(["bug", "platform:web", "source:human", "triage:needed"]);
});

test("feedback mutations validate inputs and schedule async processing", async () => {
  jest.useFakeTimers();
  try {
    const t = createTest({ transactionLimits: true });
    const upload = await t.mutation(api.feedback.uploadUrl, {});
    expect(upload.uploadUrl).toBeTruthy();
    expect(upload.maxBytes).toBe(10 * 1024 * 1024);

    await expect(t.mutation(api.feedback.submit, { kind: "bug", message: "   " })).rejects.toThrow(
      /INVALID_FEEDBACK/,
    );

    const submitted = await t.mutation(api.feedback.submit, {
      kind: "feedback",
      message: "Add dark mode shortcut",
      platform: "macos",
    });
    expect(submitted.accepted).toBe(true);
    expect(submitted.reportId).toMatch(/^fb_/);
  } finally {
    jest.useRealTimers();
  }
});

test("relayFeedback authenticates key hash, rejects invalid keys, and publishes to app repo", async () => {
  const t = createTest({ transactionLimits: true });
  const key = "dsp_feedback_0123456789abcdef0123456789abcdef";
  const keyHash = await hashState(key);
  await t.run(async ({ db }) => {
    const userId = await db.insert("users", {});
    await db.insert("apps", {
      userId,
      name: "Demo",
      slug: "demo",
      platforms: ["web"],
      githubOwner: "acme",
      githubInstallationId: "101",
      githubRepoName: "demo",
      githubRepositoryId: 999,
      convexProjectId: 1,
      feedbackKeyHash: keyHash,
    });
  });

  const payload = {
    reportId: "fb_relay_1",
    title: "Button misaligned",
    body: "Please align the button",
    labels: ["bug", "source:human"],
    attachments: [],
  };

  // Unauthorized without valid key
  const denied = await t.fetch("/github/feedback", {
    method: "POST",
    headers: { Authorization: "Bearer wrong-key", "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(denied.status).toBe(401);

  // Authorized relay mints repo-scoped GitHub App token and creates issue
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.endsWith("/app/installations/101/access_tokens")) {
      return Response.json({ token: "ghs_install_token" }, { status: 201 });
    }
    if (url.endsWith("/repos/acme/demo/issues")) {
      return Response.json({ number: 42, html_url: "https://github.com/acme/demo/issues/42" }, { status: 201 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const ok = await t.fetch("/github/feedback", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({
    status: "ok",
    issueNumber: 42,
    issueUrl: "https://github.com/acme/demo/issues/42",
  });
  const tokenCall = calls.find((c) => c.url.endsWith("/access_tokens"));
  expect(tokenCall.body).toEqual({ repository_ids: [999], permissions: { issues: "write" } });
});

test("publishToGitHub throws clearly when GitHub returns an error", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  await expect(
    publishToGitHub("tok", "acme", "app", {
      reportId: "fb_err",
      title: "Err",
      body: "Body",
      labels: ["bug"],
      attachments: [],
    }),
  ).rejects.toThrow(/HTTP 500/);
});
