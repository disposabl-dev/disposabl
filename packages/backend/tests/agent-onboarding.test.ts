import { expect, test } from "bun:test";
import { getFunctionAddress, getFunctionName } from "convex/server";
import { processTurn } from "../convex/agent/actions/run";
import { abortMessage, authorize, claimApp, getConversation, getSandboxSession, getTurn, queueMessage } from "../convex/agent/internal";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../convex/_generated/server";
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
    db: { get: async () => ({ agentTurn: current }), query: () => ({ withIndex: () => ({ unique: async () => null }) }) },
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

test("one account can start two builds with isolated steering, app claims and sandbox sessions", async () => {
  const userId = "account" as Id<"users">;
  const workspaces: Doc<"agentWorkspaces">[] = [];
  let threads = 0;
  let messages = 0;
  const ctx = {
    db: {
      get: async () => ({ _id: userId }),
      query: (table: string) => ({
        withIndex: (_index: string, range: (query: unknown) => unknown) => {
          const filters: [string, unknown][] = [];
          const query = { eq: (key: string, value: unknown) => { filters.push([key, value]); return query; } };
          range(query);
          const matches = (table === "agentWorkspaces" ? workspaces : []).filter(row => filters.every(([key, value]) => {
            const field = key.split(".").reduce<unknown>((object, part) => (object as Record<string, unknown> | undefined)?.[part], row);
            return field === value;
          }));
          return { unique: async () => matches[0] ?? null, first: async () => matches[0] ?? null };
        },
      }),
      insert: async (table: string, value: Omit<Doc<"agentWorkspaces">, "_id" | "_creationTime">) => {
        if (table === "agentWorkspaces") workspaces.push({ ...value, _id: value.threadId as Id<"agentWorkspaces">, _creationTime: Date.now() });
      },
      patch: async (_table: string, id: string, patch: Partial<Doc<"agentWorkspaces">>) => {
        const workspace = workspaces.find(row => row._id === id);
        if (workspace) Object.assign(workspace, patch);
      },
    },
    runQuery: async () => ({ userId }),
    runMutation: async (ref: Parameters<typeof getFunctionAddress>[0]) => {
      const address = getFunctionAddress(ref).reference;
      if (address?.endsWith("/threads/createThread")) return { _id: `thread${++threads}` };
      if (address?.endsWith("/messages/addMessages")) return { messages: [{ _id: `message${++messages}`, order: 0, stepOrder: 1 }] };
      if (address?.endsWith("/streams/create")) return `stream${messages}`;
    },
    scheduler: { runAfter: async () => undefined },
  } as unknown as MutationCtx;

  type Started = { threadId: string; messageId: string; assistantMessageId: string };
  const send = (queueMessage as unknown as { _handler: (ctx: MutationCtx, args: { userId: typeof userId; prompt: string; threadId?: string }) => Promise<Started> })._handler;
  const first = await send(ctx, { userId, prompt: "Build the first app" });
  const second = await send(ctx, { userId, prompt: "Build the second app" });
  expect(first.threadId).not.toBe(second.threadId);
  expect(workspaces).toHaveLength(2);
  const steer = await send(ctx, { userId, threadId: first.threadId, prompt: "Add a landing page" });
  expect(steer.assistantMessageId).toBe(first.assistantMessageId);
  expect(workspaces[0].activeTurn?.pendingSteers).toEqual(["Add a landing page"]);
  expect(workspaces[1].activeTurn?.pendingSteers).toBeUndefined();

  type TurnRef = { userId: typeof userId; messageId: string };
  const get = (getTurn as unknown as { _handler: (ctx: QueryCtx, ref: TurnRef) => Promise<{ sandboxKey?: string }> })._handler;
  expect((await get(ctx, { userId, messageId: first.messageId })).sandboxKey).not.toBe((await get(ctx, { userId, messageId: second.messageId })).sandboxKey);
  const claim = (claimApp as unknown as { _handler: (ctx: MutationCtx, args: TurnRef & { appSlug: string }) => Promise<boolean> })._handler;
  expect(await claim(ctx, { userId, messageId: first.messageId, appSlug: "first-app" })).toBe(true);
  expect(await claim(ctx, { userId, messageId: second.messageId, appSlug: "first-app" })).toBe(false);
  expect(await claim(ctx, { userId, messageId: second.messageId, appSlug: "second-app" })).toBe(true);

  const authorizeTurn = (authorize as unknown as { _handler: (ctx: MutationCtx, args: TurnRef & { tokenHash: string }) => Promise<number> })._handler;
  await authorizeTurn(ctx, { userId, messageId: first.messageId, tokenHash: "first-token" });
  await authorizeTurn(ctx, { userId, messageId: second.messageId, tokenHash: "second-token" });
  const session = (getSandboxSession as unknown as { _handler: (ctx: QueryCtx, args: { tokenHash: string; now: number }) => Promise<{ turn?: { appSlug: string } }> })._handler;
  expect((await session(ctx, { tokenHash: "first-token", now: Date.now() })).turn?.appSlug).toBe("first-app");
  expect((await session(ctx, { tokenHash: "second-token", now: Date.now() })).turn?.appSlug).toBe("second-app");

  const abort = (abortMessage as unknown as { _handler: (ctx: MutationCtx, args: TurnRef & { threadId: string }) => Promise<{ accepted: boolean }> })._handler;
  expect(await abort(ctx, { userId, threadId: first.threadId, messageId: second.messageId })).toEqual({ accepted: false });
  expect(await abort(ctx, { userId, threadId: first.threadId, messageId: first.messageId })).toEqual({ accepted: true });
  expect((await session(ctx, { tokenHash: "first-token", now: Date.now() })).turn).toBeUndefined();
  expect((await session(ctx, { tokenHash: "second-token", now: Date.now() })).turn?.appSlug).toBe("second-app");
});
