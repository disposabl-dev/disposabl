import { expect, test } from "bun:test";
import type { Id } from "../convex/_generated/dataModel";
import { createAppTool } from "../convex/agent/createApp";
import { studioPreviewReady } from "../convex/agent/sandboxCore";
import { journalDropsCheckpoint, journalTail, journalWriteKey } from "../convex/components/agent/journal";

test("studio requires a ready board through the authenticated guest route", async () => {
  const preview = { url: "https://preview.example/", token: "test-token" };
  for (const [response, ready] of [
    [new Response("Guest port unavailable", { status: 502 }), false],
    [new Response("Private preview"), false],
    [Response.json({ ok: true, boardReady: false }), false],
    [Response.json({ ok: true, boardReady: true }), true],
  ] as const) {
    const request = async (url: URL, init: RequestInit) => {
      expect(url.href).toBe("https://preview.example/__proxy_health");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ "X-Cubicle-Preview-Token": preview.token });
      return response;
    };
    expect(await studioPreviewReady(preview, request as typeof fetch)).toBe(ready);
  }
});

test("new app retries reuse the request key and cannot override the signed-in account", async () => {
  const calls: unknown[] = [];
  const ctx = {
    runAction: async (_ref: unknown, args: unknown) => {
      calls.push(args);
      return { status: "ready", slug: "orbit" };
    },
  } as Parameters<typeof createAppTool>[0];
  const create = (message: string, stopped = false) =>
    createAppTool(ctx, "owner" as Id<"users">, message, async () => stopped);
  const tool = create("msg1");
  const context = { signal: new AbortController().signal } as Parameters<typeof tool.execute>[1];
  const input = {
    name: "Orbit",
    platforms: ["web", "ios", "android"] as ("web" | "ios" | "android")[],
    userId: "other",
    visibility: "public",
    idempotencyKey: "forged",
  };
  expect(await tool.execute(input, context)).toMatchObject({ status: "ready" });
  await create("msg1").execute({ ...input, name: " orbit " }, context);
  await create("msg2").execute(input, context);
  expect(calls[0]).toEqual({
    userId: "owner",
    visibility: "private",
    name: "Orbit",
    platforms: input.platforms,
    idempotencyKey: "chat:msg1:orbit",
  });
  expect(calls[1]).toMatchObject({ idempotencyKey: "chat:msg1:orbit" });
  expect(calls[2]).toMatchObject({ idempotencyKey: "chat:msg2:orbit" });
  // Steered follow-up message advances the dynamic message id so a later same-name request gets a distinct key
  let activeMsg = "msg-steered-1";
  const dynamicTool = createAppTool(ctx, "owner" as Id<"users">, () => activeMsg, async () => false);
  await dynamicTool.execute(input, context);
  activeMsg = "msg-steered-2";
  await dynamicTool.execute(input, context);
  expect(calls[3]).toMatchObject({ idempotencyKey: "chat:msg-steered-1:orbit" });
  expect(calls[4]).toMatchObject({ idempotencyKey: "chat:msg-steered-2:orbit" });
  await expect(create("msg3", true).execute(input, context)).rejects.toThrow();
  expect(calls).toHaveLength(5);
});

test("journal recovery drops oversized checkpoints on full reset until superseded", () => {
  const k1 = journalWriteKey("t1", "a", "none");
  const k2 = journalWriteKey("t2", "b", "tail");
  const k3 = journalWriteKey("t3", "c", "full");
  const rows = [
    { seq: 1, idempotencyKey: k1 },
    { seq: 2, idempotencyKey: k2 },
  ];
  expect(journalTail(rows).map((r) => r.seq)).toEqual([2]);
  expect(journalDropsCheckpoint(rows, "1")).toBe(false);
  const fullRows = [...rows, { seq: 3, idempotencyKey: k3 }, { seq: 4, idempotencyKey: k1 }];
  expect(journalTail(fullRows).map((r) => r.seq)).toEqual([3, 4]);
  expect(journalDropsCheckpoint(fullRows, "2")).toBe(true);
  // A later tail reset before saveCheckpoint advances must NOT resurrect the oversized checkpoint
  const afterLaterTailReset = [...fullRows, { seq: 5, idempotencyKey: k2 }];
  expect(journalDropsCheckpoint(afterLaterTailReset, "2")).toBe(true);
  // Once a fresh checkpoint advances through seq 4, the old checkpoint is gone
  expect(journalDropsCheckpoint(afterLaterTailReset, "4")).toBe(false);
});
