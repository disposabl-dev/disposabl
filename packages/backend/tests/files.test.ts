import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { defineTestApp } from "convex-test";
import { api } from "../convex/_generated/api";
import type { MutationCtx } from "../convex/_generated/server";
import * as files from "../convex/files";
import schema from "../convex/schema";
import { getFile, uploadFile } from "../../sdk/files";

mock.module("@convex-dev/auth/server", () => ({
  getAuthUserId: async (ctx: MutationCtx) =>
    (await ctx.auth.getUserIdentity())?.subject ?? null,
}));

const b2 = {
  B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  B2_BUCKET: "b2-files",
  B2_ACCESS_KEY_ID: "b2-key",
  B2_SECRET_ACCESS_KEY: "b2-secret",
};
const r2 = {
  R2_ENDPOINT: "https://example.r2.cloudflarestorage.com/",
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
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

async function setup() {
  const t = defineTestApp({ schema }).defineModules({ files }).createTest();
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const otherId = await t.run((ctx) => ctx.db.insert("users", {}));
  return {
    t,
    userId,
    alice: t.withIdentity({ subject: userId }),
    bob: t.withIdentity({ subject: otherId }),
  };
}

function interceptUpload(handle: (request: Request) => Promise<Response>) {
  const send = mock((url: RequestInfo | URL, init?: RequestInit) =>
    handle(new Request(url, init)),
  );
  globalThis.fetch = Object.assign(send, {
    preconnect: originalFetch.preconnect,
  });
  return send;
}

const type = { contentType: "text/plain" };

test("B2 wins, signs one owner-scoped key, and denies other users", async () => {
  Object.assign(process.env, r2, b2);
  const { t, userId, alice, bob } = await setup();
  await expect(t.mutation(api.files.generateUploadUrl, type)).rejects.toThrow(
    "Sign in required",
  );
  const { fileId, method, url } = await alice.mutation(
    api.files.generateUploadUrl,
    type,
  );
  expect(method).toBe("PUT");
  const put = new URL(url);
  expect(put.origin).toBe(b2.B2_ENDPOINT);
  expect(put.pathname).toBe(`/b2-files/files/${userId}/${fileId}`);
  expect(put.searchParams.get("X-Amz-Credential")).toContain(
    "/us-west-004/s3/",
  );
  expect(put.searchParams.get("X-Amz-Expires")).toBe("3600");
  expect(url).not.toContain(b2.B2_SECRET_ACCESS_KEY);
  const get = new URL(await getFile(alice, fileId));
  expect(get.pathname).toBe(put.pathname);
  expect(get.searchParams.get("X-Amz-Expires")).toBe("300");
  expect(get.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  await expect(getFile(bob, fileId)).rejects.toThrow("File not found");
  await expect(getFile(t, fileId)).rejects.toThrow("Sign in required");
});

test("R2 files stay on R2 when the default changes", async () => {
  Object.assign(process.env, r2, { B2_BUCKET: "incomplete" });
  const { alice } = await setup();
  const { fileId, url } = await alice.mutation(
    api.files.generateUploadUrl,
    type,
  );
  expect(new URL(url).searchParams.get("X-Amz-Credential")).toContain(
    "/auto/s3/",
  );
  Object.assign(process.env, b2);
  expect(await getFile(alice, fileId)).toStartWith(
    r2.R2_ENDPOINT + "r2-files/",
  );
  delete process.env.R2_BUCKET;
  await expect(getFile(alice, fileId)).rejects.toThrow("no longer configured");
});

test("One's existing R2 variables can point to regional B2 storage", async () => {
  Object.assign(process.env, r2, { R2_ENDPOINT: b2.B2_ENDPOINT });
  const { alice } = await setup();
  const { url } = await alice.mutation(api.files.generateUploadUrl, type);
  expect(new URL(url).searchParams.get("X-Amz-Credential")).toContain(
    "/us-west-004/s3/",
  );
});

test("a Convex storage ID can only complete its original owner's upload", async () => {
  const { t, alice, bob } = await setup();
  const upload = await alice.mutation(api.files.generateUploadUrl, type);
  const other = await bob.mutation(api.files.generateUploadUrl, type);
  expect(upload.method).toBe("POST");
  const storageId = await t.run((ctx) =>
    ctx.storage.store(new Blob(["Hello"], { type: upload.contentType })),
  );
  const args = { fileId: upload.fileId, storageId };
  const finish = api.files.finishConvexUpload;
  await expect(getFile(alice, upload.fileId)).rejects.toThrow("File not found");
  await expect(bob.mutation(finish, args)).rejects.toThrow("File not found");
  await expect(
    bob.mutation(finish, { ...args, fileId: other.fileId }),
  ).rejects.toThrow("Invalid upload");
  await alice.mutation(finish, args);
  await expect(alice.mutation(finish, args)).rejects.toThrow(
    "already complete",
  );
  Object.assign(process.env, b2);
  expect(await getFile(alice, upload.fileId)).toContain("/api/storage/");
  await expect(getFile(bob, upload.fileId)).rejects.toThrow("File not found");
});

test("the SDK registers Convex uploads and only then reports completion", async () => {
  const { t, alice } = await setup();
  const progress: number[] = [];
  interceptUpload(async (request) => {
    expect(request.method).toBe("POST");
    const blob = new Blob([await request.arrayBuffer()], {
      type: request.headers.get("Content-Type")!,
    });
    expect(await blob.text()).toBe("Hello");
    const storageId = await t.run((ctx) => ctx.storage.store(blob));
    expect(progress).not.toContain(100);
    return Response.json({ storageId });
  });
  const fileId = await uploadFile(alice, new Blob(["Hello"]), {
    onProgress: (percent) => progress.push(percent),
  });
  expect(await getFile(alice, fileId)).toContain("/api/storage/");
  expect(progress).toEqual([0, 99, 100]);
});

test("a rejected PUT never reports success or retries on another provider", async () => {
  Object.assign(process.env, b2, r2);
  const { alice } = await setup();
  const progress: number[] = [];
  const put = interceptUpload(async () => new Response(null, { status: 403 }));
  await expect(
    uploadFile(alice, new Blob(["Hello"]), {
      onProgress: (percent) => progress.push(percent),
    }),
  ).rejects.toThrow("403");
  expect(put).toHaveBeenCalledTimes(1);
  expect(put.mock.calls[0][1]?.method).toBe("PUT");
  expect(progress).not.toContain(100);
});

test("streams a 100 MiB PUT and reports increasing percentages", async () => {
  Object.assign(process.env, r2);
  const { alice } = await setup();
  const file = new Blob([new Uint8Array(100 * 1024 * 1024)]);
  const progress: number[] = [];
  interceptUpload(async (request) => {
    expect(request.method).toBe("PUT");
    expect(request.url).toStartWith(r2.R2_ENDPOINT);
    let bytes = 0;
    for await (const chunk of request.body!) bytes += chunk.byteLength;
    expect(bytes).toBe(file.size);
    expect(progress.at(-1)).toBe(99);
    return new Response(null, { status: 200 });
  });
  await uploadFile(alice, file, {
    onProgress: (percent) => progress.push(percent),
  });
  expect(progress[0]).toBe(0);
  expect(progress.at(-1)).toBe(100);
  expect(progress.length).toBeGreaterThan(3);
  expect(progress).toEqual([...new Set(progress)].sort((a, b) => a - b));
});

test("a plain upload needs no progress callback or browser globals", async () => {
  Object.assign(process.env, b2);
  const { alice } = await setup();
  interceptUpload(async (request) => {
    expect(request.headers.get("Content-Type")).toBe(
      "application/octet-stream",
    );
    expect(await request.text()).toBe("hello");
    return new Response(null, { status: 204 });
  });
  const id = await uploadFile(alice, new Blob(["hello"]));
  expect(await getFile(alice, id)).toContain(`/${id}?`);
});
