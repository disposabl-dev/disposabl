import assert from "node:assert/strict";
import test from "node:test";
import { createClient, DisposablError } from "./dist/index.js";

const client = createClient({ baseUrl: "https://example.org/api/", auth: "test-key" });

test("typed operations send authenticated JSON to the One API", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer test-key");
    assert.equal(options.redirect, "error");
    calls.push([url, JSON.parse(options.body)]);
    return Response.json(null);
  });
  const ids = { appId: "app" };
  const paginationOpts = { cursor: null, numItems: 25 };
  assert.equal(await client.apps.get(ids), null);
  await client.apps.retryProvisioning(ids);
  await client.apps.delete(ids);
  await client.previews.get({ previewId: "preview" });
  await client.deployments.get({ deploymentId: "build" });
  await client.agents.list();
  await client.agents.get({ agentId: "agent" });
  await client.agents.messages({ agentId: "agent", limit: 3, cursor: "next" });
  assert.deepEqual(calls, [
    ["https://example.org/api/apps/get", ids],
    ["https://example.org/api/apps/retryProvisioning", ids],
    ["https://example.org/api/apps/delete", ids],
    ["https://example.org/api/previews/get", { previewId: "preview" }],
    ["https://example.org/api/deployments/get", { deploymentId: "build" }],
    ["https://example.org/api/agents/list", { paginationOpts }],
    ["https://example.org/api/agents/get", { agentId: "agent" }],
    ["https://example.org/api/agents/messages", { agentId: "agent", paginationOpts: { numItems: 3, cursor: "next" } }],
  ]);
});

test("rejects unsafe origins, missing credentials and invalid page sizes", () => {
  for (const baseUrl of ["http://example.org", "https://user:pass@example.org", "https://example.org/wrong"]) {
    assert.throws(() => createClient({ baseUrl, auth: "key" }), /HTTPS origin/);
  }
  assert.throws(() => createClient({ auth: "" }), /API key/);
  assert.throws(() => client.apps.list({ limit: 101 }), RangeError);
});

test("exposes service errors and treats non-JSON success responses as failures", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "unauthorized" }, { status: 401 }));
  await assert.rejects(client.connections.get(), { name: "DisposablError", message: "unauthorized", status: 401 });
  request.mock.mockImplementation(async () => new Response("<html>"));
  await assert.rejects(client.apps.list(), DisposablError);
});
