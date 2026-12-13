import {
  afterEach,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { defineTestApp } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import type { QueryCtx } from "../convex/_generated/server";
import * as files from "../convex/files";
import schema from "../convex/schema";
import * as lib from "../convex/components/files/lib";
import * as cleanup from "../convex/components/files/cleanup";
import fileSchema from "../convex/components/files/schema";
import {
  api as component,
  internal as jobs,
} from "../convex/components/files/_generated/api";

mock.module("@convex-dev/auth/server", () => ({
  getAuthUserId: async (ctx: QueryCtx) =>
    (await ctx.auth.getUserIdentity())?.subject ?? null,
}));

const b2 = {
  B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  B2_BUCKET: "b2-files",
  B2_ACCESS_KEY_ID: "b2-key",
  B2_SECRET_ACCESS_KEY: "b2-secret",
};
const r2 = {
  R2_ENDPOINT: "https://example.r2.cloudflarestorage.com",
  R2_BUCKET: "r2-files",
  R2_ACCESS_KEY_ID: "r2-key",
  R2_SECRET_ACCESS_KEY: "r2-secret",
};
const keys = Object.keys({ ...b2, ...r2 });
const original = { ...process.env };
const originalFetch = globalThis.fetch;
beforeEach(() => {
  for (const key of keys) delete process.env[key];
});
afterEach(() => {
  setSystemTime();
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function intercept(handle: (request: Request) => Response) {
  const send = mock(async (url: RequestInfo | URL, init?: RequestInit) =>
    handle(new Request(url, init)),
  );
  globalThis.fetch = Object.assign(send, {
    preconnect: originalFetch.preconnect,
  });
  return send;
}

const { createTest } = defineTestApp({ schema: fileSchema }).defineModules({
  lib,
  cleanup,
});

test("authenticated API enforces ownership and verifies the object before sharing a URL", async () => {
  Object.assign(process.env, r2, b2);
  const t = defineTestApp({ schema }).defineModules({ files }).createTest();
  t.registerComponent("files", fileSchema, {
    "./_generated/server.ts": () =>
      import("../convex/components/files/_generated/server"),
    "./lib.ts": async () => lib,
    "./cleanup.ts": async () => cleanup,
  });
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const alice = t.withIdentity({ subject: userId });
  const bob = t.withIdentity({
    subject: await t.run((ctx) => ctx.db.insert("users", {})),
  });
  await expect(t.mutation(api.files.generateUploadUrl, {})).rejects.toThrow(
    "Sign in required",
  );
  const { fileId, method, url } = await alice.mutation(
    api.files.generateUploadUrl,
    {},
  );
  const put = new URL(url);
  expect(method).toBe("PUT");
  expect(put.origin).toBe(b2.B2_ENDPOINT);
  expect(put.pathname).toBe(`/b2-files/files/${userId}/${fileId}`);
  expect(put.searchParams.get("X-Amz-Credential")).toContain(
    "/us-west-004/s3/",
  );
  expect(put.searchParams.get("X-Amz-Signature")).toHaveLength(64);
  let status = 404;
  const send = intercept(() => new Response(null, { status }));
  await expect(
    bob.action(api.files.completeUpload, { fileId }),
  ).rejects.toThrow("File not found");
  expect(send).not.toHaveBeenCalled();
  await expect(
    alice.action(api.files.completeUpload, { fileId }),
  ).rejects.toThrow("verify upload");
  await expect(alice.mutation(api.files.getFile, { fileId })).rejects.toThrow(
    "File not found",
  );
  status = 200;
  expect(await alice.action(api.files.completeUpload, { fileId })).toBe(fileId);
  expect(await alice.action(api.files.completeUpload, { fileId })).toBe(fileId);
  expect(send).toHaveBeenCalledTimes(2);
  await expect(bob.mutation(api.files.getFile, { fileId })).rejects.toThrow(
    "File not found",
  );
  const get = new URL(await alice.mutation(api.files.getFile, { fileId }));
  expect(get.pathname).toBe(put.pathname);
  expect(get.searchParams.get("X-Amz-Expires")).toBe("300");
  status = 404;
  await t.mutation(internal.files.deleteUserFiles, { userId });
  await expect(alice.mutation(api.files.getFile, { fileId })).rejects.toThrow(
    "File not found",
  );
  await t.finishAllScheduledFunctions(() => {});
  await t.run((ctx) => ctx.db.delete("users", userId));
  await expect(alice.mutation(api.files.generateUploadUrl, {})).rejects.toThrow(
    "Sign in required",
  );
});

test("partial B2 falls through to R2 and existing files keep their bucket", async () => {
  Object.assign(process.env, r2, { B2_BUCKET: "partial" });
  const t = createTest();
  const userId = "alice";
  const { fileId, url } = await t.mutation(component.lib.generateUploadUrl, {
    userId,
  });
  expect(new URL(url).searchParams.get("X-Amz-Credential")).toContain(
    "/auto/s3/",
  );
  Object.assign(process.env, b2);
  const requests: string[] = [];
  intercept((request) => {
    requests.push(request.method + " " + request.url);
    return new Response(null, { status: 200 });
  });
  await t.action(component.lib.completeUpload, { fileId, userId });
  expect(
    new URL(await t.mutation(component.lib.getFile, { fileId, userId })).origin,
  ).toBe(r2.R2_ENDPOINT);
  await t.mutation(component.cleanup.deleteUserFiles, { userId });
  await t.finishAllScheduledFunctions(() => {});
  const key = url.split("?")[0];
  expect(requests).toEqual(["HEAD " + key, "DELETE " + key]);
  await expect(
    t.action(component.lib.completeUpload, { userId, fileId }),
  ).rejects.toThrow("File not found");
  setSystemTime(Date.now() + 3 * 3600_000);
  await t.mutation(jobs.cleanup.sweep);
  await t.finishAllScheduledFunctions(() => {});
  expect(requests.at(2)).toBe("DELETE " + key);
  expect(await t.run((ctx) => ctx.db.get("files", fileId))).toBeNull();
});

test("B2 under the legacy R2 settings removes every version by ID", async () => {
  Object.assign(process.env, r2, { R2_ENDPOINT: b2.B2_ENDPOINT });
  const t = createTest();
  const { url } = await t.mutation(component.lib.generateUploadUrl, {
    userId: "alice",
  });
  expect(new URL(url).searchParams.get("X-Amz-Credential")).toContain(
    "/us-west-004/s3/",
  );
  const versions = ["new", "old"];
  const removed: (string | null)[] = [];
  intercept((request) => {
    if (request.method === "HEAD") {
      const version = versions.shift();
      return version
        ? new Response(null, { headers: { "x-amz-version-id": version } })
        : new Response(null, { status: 404 });
    }
    removed.push(new URL(request.url).searchParams.get("versionId"));
    return new Response(null, { status: 204 });
  });
  await t.mutation(component.cleanup.deleteUserFiles, { userId: "alice" });
  await t.finishAllScheduledFunctions(() => {});
  expect(removed).toEqual(["new", "old"]);
});

test("Convex binds the POST to a reservation and deletes only the selected user's files across batches", async () => {
  const t = createTest();
  async function upload(userId: string) {
    const ticket = await t.mutation(component.lib.generateUploadUrl, {
      userId,
    });
    expect(ticket.method).toBe("POST");
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(["data"], { type: ticket.contentType })),
    );
    return { userId, fileId: ticket.fileId, storageId };
  }
  const alice = await upload("alice");
  const bob = await upload("bob");
  await expect(
    t.action(component.lib.completeUpload, {
      ...bob,
      storageId: alice.storageId,
    }),
  ).rejects.toThrow("match file");
  await t.action(component.lib.completeUpload, alice);
  await t.action(component.lib.completeUpload, bob);
  await expect(
    t.action(component.lib.completeUpload, {
      ...bob,
      storageId: alice.storageId,
    }),
  ).rejects.toThrow("Already uploaded");
  const missing = await upload("alice");
  await t.action(component.lib.completeUpload, missing);
  await t.run((ctx) => ctx.storage.delete(missing.storageId));
  for (let i = 0; i < 55; i++) {
    await t.mutation(component.lib.generateUploadUrl, { userId: "alice" });
  }
  const last = await upload("alice");
  await t.action(component.lib.completeUpload, last);
  await t.mutation(component.cleanup.deleteUserFiles, { userId: "alice" });
  await t.finishAllScheduledFunctions(() => {});
  const rows = await t.run((ctx) => ctx.db.query("files").collect());
  expect(rows.map((row) => row.userId)).toEqual(["bob"]);
  expect(
    await t.run((ctx) => ctx.db.system.get("_storage", alice.storageId)),
  ).toBeNull();
  expect(
    await t.run((ctx) => ctx.db.system.get("_storage", last.storageId)),
  ).toBeNull();
  const abandoned = await upload("bob");
  setSystemTime(Date.now() + 25 * 3600_000);
  await t.mutation(jobs.cleanup.sweep);
  await t.mutation(jobs.cleanup.sweepBlobs, {});
  expect(
    await t.run((ctx) => ctx.db.system.get("_storage", abandoned.storageId)),
  ).toBeNull();
  expect(
    await t.mutation(component.lib.getFile, {
      fileId: bob.fileId,
      userId: "bob",
    }),
  ).toBeTruthy();
});

test("an unavailable bucket leaves a retryable deletion until credentials return", async () => {
  Object.assign(process.env, r2);
  const t = createTest();
  const userId = "alice";
  const { fileId } = await t.mutation(component.lib.generateUploadUrl, {
    userId,
  });
  const bucketUrl = r2.R2_ENDPOINT + "/" + r2.R2_BUCKET;
  setSystemTime(Date.now() + 3 * 3600_000);
  await t.run((ctx) => ctx.db.patch("files", fileId, { state: "deleting" }));
  delete process.env.R2_ACCESS_KEY_ID;
  await expect(
    t.action(jobs.cleanup.deleteObject, { userId, fileId, bucketUrl }),
  ).rejects.toThrow("no longer configured");
  expect((await t.run((ctx) => ctx.db.get("files", fileId)))?.state).toBe(
    "deleting",
  );
  Object.assign(process.env, r2);
  const send = intercept(() => new Response(null, { status: 204 }));
  await t.mutation(jobs.cleanup.sweep);
  await t.finishAllScheduledFunctions(() => {});
  expect(send).toHaveBeenCalledTimes(1);
  expect(await t.run((ctx) => ctx.db.get("files", fileId))).toBeNull();
});
