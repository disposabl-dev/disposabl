import { describe, expect, test } from "bun:test";
import { vi, beforeEach, afterEach } from "vitest";
import { api, internal, components } from "../convex/_generated/api";
import { setup } from "./setupAgentV2";
import { boat } from "../convex/v2/lib/boat";
import { CubicleClient } from "../convex/agent/cubicleClient";
import { CHECK_INTERVAL } from "../convex/v2/billing";

async function start() {
  const { t, client, userId } = await setup();
  const { threadId, assistantMessageId, userMessageId } = await client.mutation(
    api.v2.agent.sendMessage,
    { message: "first" },
  );
  const { activeOrder } = await client.query(api.v2.agent.getStatus, { threadId });
  const turn = { threadId, userId, assistantMessageId, order: activeOrder! };
  const queue = (message?: string, attach = false) =>
    t.run((ctx) =>
      ctx.runMutation(components.agentV2.messages.sendMessage, {
        userId,
        threadId,
        message,
        runStepHandle: "unused",
        attachments: attach ? [{ fileId: "asset", mediaType: "image/png" }] : [],
      }),
    );
  const context = (afterOrder = turn.order) =>
    t.run((ctx) =>
      ctx.runQuery(components.agentV2.workflow.getTurnContext, {
        threadId,
        assistantMessageId,
        afterOrder,
      }),
    );
  return { t, client, turn, userMessageId, queue, context };
}

describe("v2 queue and recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  for (const text of ["include this image", undefined]) {
    test(
      "keeps " + (text ? "mixed" : "file-only") + " prompts and later text for full handoff",
      async () => {
        const { queue, context } = await start();
        const before = await queue("steer me");
        await queue(text, true);
        await queue("follow-up");
        const { queuedUserMessages } = await context();
        expect(queuedUserMessages.map((m) => m.id)).toEqual([before.userMessageId]);
        expect((await context(queuedUserMessages[0].order)).queuedUserMessages).toEqual([]);
      },
    );
  }

  test("pages past recent messages before consuming the queue", async () => {
    const { queue, context, turn } = await start();
    const ids = [];
    for (let i = 0; i < 35; i++) ids.push((await queue("item " + i)).userMessageId);
    let order = turn.order;
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const { queuedUserMessages } = await context(order);
      seen.push(...queuedUserMessages.map((m) => m.id));
      order = queuedUserMessages.at(-1)!.order;
    }
    expect(seen).toEqual(ids);
  });

  test("workflow hands every prompt to a worker across page boundaries", async () => {
    const { t, client, turn, queue } = await start();
    for (let i = 0; i < 18; i++) await queue("follow-up " + i);
    // Missing GitHub keeps this test offline and leaves a visible result per turn.
    await t.finishAllScheduledFunctions(() => vi.runAllTimers(), 300);
    const { threadId } = turn;
    expect((await client.query(api.v2.agent.getStatus, { threadId })).status).toBe("idle");
    const messages = await client.query(api.v2.agent.getMessages, {
      threadId,
      paginationOpts: { cursor: null, numItems: 60 },
    });
    expect(
      messages.page.filter(
        (m) => m.role === "assistant" && JSON.stringify(m.parts).includes("Connect GitHub"),
      ),
    ).toHaveLength(19);
  });

  for (const resume of [true, false]) {
    test(
      "replays an interrupted " + (resume ? "yield" : "output continuation") + " without a second reply",
      async () => {
        const { t, turn, userMessageId, client } = await start();
        const committed = await t.run((ctx) =>
          ctx.runMutation(components.agentV2.workflow.commitStep, {
            ...turn,
            content: "partial",
            status: "success",
            continuation: { resume },
          }),
        );
        expect(committed.nextAssistantMessageId).toBeTruthy();
        const retry = () =>
          t.action(internal.v2.runner.runStep, {
            ...turn,
            userMessageId,
            stepIndex: 3,
            resume: false,
            outputContinuations: 2,
          });
        const expected = {
          kind: "continue",
          order: turn.order,
          userMessageId,
          assistantMessageId: committed.nextAssistantMessageId,
          nextStepIndex: 4,
          resume,
          outputContinuations: resume ? 2 : 3,
        };
        expect(await retry()).toEqual(expected);
        expect(await retry()).toEqual(expected);
        await client.mutation(api.v2.agent.stopMessage, { threadId: turn.threadId });
        expect(await retry()).toEqual({ kind: "done" });
      },
    );
  }
  for (const provider of ["boat", "cubicle"] as const) {
    test(provider + " status error preserves the interval until a confirmed reading", async () => {
      const { t, userId } = await setup();
      const through = Date.now() - CHECK_INTERVAL;
      const sandbox = { provider, through, touched: Date.now() };
      const oldKey = process.env.CUBICLE_API_KEY;
      process.env.CUBICLE_API_KEY = "test-only";
      try {
        const id = await t.run((ctx) =>
          ctx.db.insert("agentUsageV2", { userId, sandbox, remainder: 0, pending: {} }),
        );
        const read =
          provider === "boat" ? vi.spyOn(boat, "refresh") : vi.spyOn(CubicleClient.prototype, "getBox");
        read
          .mockRejectedValueOnce(Error("network error"))
          .mockResolvedValueOnce({ state: "running", labels: { owner: userId } } as never);
        await t.action(internal.v2.lib.sandbox.tick, { userId, through });
        const row = () => t.run((ctx) => ctx.db.get("agentUsageV2", id));
        expect((await row())?.sandbox).toEqual(sandbox);
        const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
        expect(scheduled).toHaveLength(1);
        expect(scheduled[0].name).toContain("sandbox:tick");
        expect(scheduled[0].args).toEqual([{ userId, through }]);
        vi.setSystemTime(Date.now() + 60_000);
        await t.action(internal.v2.lib.sandbox.tick, { userId, through });
        expect((await row())?.sandbox?.through).toBe(through + CHECK_INTERVAL + 60_000);
        expect(Object.values((await row())!.pending)).toEqual([11]);
      } finally {
        if (oldKey === undefined) delete process.env.CUBICLE_API_KEY;
        else process.env.CUBICLE_API_KEY = oldKey;
      }
    });
  }
});
