import { expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { processTurn } from "../convex/agent/actions/run";
import { getConversation } from "../convex/agent/internal";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../convex/_generated/server";
import type { Provider } from "../convex/connections/validators";

const run = (processTurn as unknown as {
  _handler: (ctx: ActionCtx, ref: { userId: Id<"users">; messageId: string }) => Promise<null>;
})._handler;

test("first prompt waits for each missing connection and resumes the original turn", async () => {
  const ref = { userId: "first-account" as Id<"users">, messageId: "original-prompt" };
  const authorized = { github: false, convex: false };
  let waitingForConnection: { provider: Provider; expiresAt: number } | undefined;
  const opened: Provider[] = [];
  const updates: Array<typeof ref & { text?: string; delay: number; finish?: boolean }> = [];
  const conversationReads: string[] = [];
  const ctx = {
    runQuery: async (query: Parameters<typeof getFunctionName>[0], args: typeof ref) => {
      expect(args.userId).toBe(ref.userId);
      switch (getFunctionName(query)) {
        case "agent/internal:getTurn":
          return { deadline: Date.now() + 60_000, waitingForConnection };
        case "connections/internal:status":
          return { github: { connected: authorized.github }, convex: { connected: authorized.convex } };
        case "agent/internal:getConversation":
          conversationReads.push(args.messageId);
          return null;
        default:
          throw new Error("Unexpected query " + getFunctionName(query));
      }
    },
    runAction: async (action: Parameters<typeof getFunctionName>[0], args: { userId: Id<"users">; provider: Provider }) => {
      expect(getFunctionName(action)).toBe("connections/actions/oauth:start");
      expect(args.userId).toBe(ref.userId);
      opened.push(args.provider);
      return { url: `https://provider.example/${args.provider}` };
    },
    runMutation: async (mutation: Parameters<typeof getFunctionName>[0], args: typeof updates[number] & {
      waitingForConnection?: typeof waitingForConnection;
    }) => {
      expect(getFunctionName(mutation)).toBe("agent/internal:update");
      expect(args).toMatchObject(ref);
      waitingForConnection = args.waitingForConnection ?? waitingForConnection;
      updates.push(args);
    },
  } as unknown as ActionCtx;

  await run(ctx, ref);
  await run(ctx, ref);
  expect(opened).toEqual(["github"]);
  expect(updates[0].text).toContain("Connect GitHub");
  expect(updates[1].text).toBeUndefined();
  expect(conversationReads).toEqual([]);

  authorized.github = true;
  await run(ctx, ref);
  await run(ctx, ref);
  expect(opened).toEqual(["github", "convex"]);
  expect(updates[2].text).toContain("Connect Convex");
  expect(updates[3].text).toBeUndefined();

  authorized.convex = true;
  await run(ctx, ref);
  await run(ctx, { ...ref, messageId: "follow-up" });
  expect(conversationReads).toEqual(["original-prompt", "follow-up"]);
  expect(opened).toEqual(["github", "convex"]);
  expect(updates.some(update => update.finish)).toBe(false);
});

test("a follow-up sends the newest user request separately from earlier instructions", async () => {
  const current = { messageId: "latest", assistantMessageId: "pending", threadId: "thread" };
  const ref = { userId: "first-account" as Id<"users">, messageId: current.messageId };
  const message = (_id: string, order: number, role: "user" | "assistant", content: string) => ({
    _id, _creationTime: order, order, stepOrder: role === "user" ? 0 : 1, threadId: current.threadId,
    status: "success", message: { role, content },
  });
  const ctx = {
    db: { get: async () => ({ agentTurn: current }) },
    runQuery: async () => ({ page: [
      message("pending", 1, "assistant", ""),
      message("latest", 1, "user", "Build the website and report the commit."),
      message("previous-reply", 0, "assistant", "OK"),
      message("previous", 0, "user", "Reply exactly OK."),
    ], isDone: true, continueCursor: "" }),
  } as unknown as QueryCtx;
  const read = (getConversation as unknown as { _handler: (ctx: QueryCtx, args: typeof ref) => Promise<unknown> })._handler;
  expect(await read(ctx, ref)).toEqual({ repository: undefined, prompt: "Build the website and report the commit.",
    history: [{ role: "user", text: "Reply exactly OK." }, { role: "assistant", text: "OK" }] });
});
