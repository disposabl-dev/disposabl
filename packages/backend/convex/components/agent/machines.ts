import { defineMachine, defineMachines, type Machines } from "@convex-dev/state-machines";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import {
  internalMutation as rawInternalMutation,
  internalQuery as rawInternalQuery,
  mutation as rawMutation,
  type QueryCtx,
} from "./_generated/server.js";
import schema, { vContinuation } from "./schema.js";

const workflowIdArg = { workflowId: v.string() },
  targetArgs = { activeOrder: v.number(), assistantMessageId: v.string() };

export const findThreadRow = (ctx: Pick<QueryCtx, "db">, threadId: string) =>
  ctx.db
    .query("agentThreads")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();

export const agentThread = defineMachine(
  schema,
  {
    name: "agentThread",
    table: "agentThreads",
    description:
      "Tracks the active turn lifecycle for each agent thread, serializing workflow runs, steering, and user stop boundaries.",
    callers: { host: "The host backend invoking the agent component." },
    events: {
      host: {
        CREATE: {},
        START_TURN: { ...workflowIdArg, ...targetArgs },
        ADVANCE_STEP: { continuation: v.optional(vContinuation), ...targetArgs },
        REQUEST_STOP: { stoppedThroughOrder: v.number() },
      },
      server: {
        HANDOFF_QUEUED: { ...workflowIdArg, nextWorkflowId: v.string(), ...targetArgs },
        COMPLETE_TURN: workflowIdArg,
        FAIL_TURN: workflowIdArg,
      },
    },
    guards: {
      matchesWorkflow: "Workflow completion does not match the active workflow run.",
      orderNonDecreasing: "Active order cannot move backwards.",
    },
    states: {
      start: {
        on: {
          CREATE: {
            to: "idle",
            effect: "create",
            description: "Initializes an agent thread row in the idle state.",
          },
        },
      },
      idle: {
        description: "No agent workflow is currently running on this thread.",
        on: {
          START_TURN: {
            to: "running",
            effect: "startTurn",
            description: "Starts a durable workflow turn for a newly submitted user message.",
          },
          REQUEST_STOP: {
            effect: "recordStop",
            description: "Advances the stop boundary while idle.",
          },
        },
      },
      running: {
        description:
          "An agent workflow is actively executing and streaming replies for this thread.",
        on: {
          ADVANCE_STEP: {
            guard: "orderNonDecreasing",
            effect: "advanceStep",
            description:
              "Updates the active order and pending assistant message when yielding or steering.",
          },
          REQUEST_STOP: {
            to: "stopping",
            effect: "requestStop",
            description: "Marks the active turn as stopping so the worker aborts cleanly.",
          },
          HANDOFF_QUEUED: {
            guard: "matchesWorkflow",
            effect: "handoffQueued",
            description:
              "Hands off directly to a follow-up workflow run for a queued user message.",
          },
          COMPLETE_TURN: {
            to: "idle",
            guard: "matchesWorkflow",
            effect: "finishToIdle",
            description: "Returns the thread to idle once the active workflow finishes.",
          },
          FAIL_TURN: {
            to: "idle",
            guard: "matchesWorkflow",
            effect: "finishToIdle",
            description: "Returns the thread to idle after an active workflow fails.",
          },
        },
      },
      stopping: {
        description:
          "The user requested a stop; waiting for the active workflow to finish unwinding.",
        on: {
          REQUEST_STOP: {
            effect: "recordStop",
            description:
              "Extends the stop boundary if additional messages were queued before teardown.",
          },
          HANDOFF_QUEUED: {
            to: "running",
            guard: "matchesWorkflow",
            effect: "handoffQueued",
            description:
              "Starts a follow-up workflow for a new user message submitted after the stop request.",
          },
          COMPLETE_TURN: {
            to: "idle",
            guard: "matchesWorkflow",
            effect: "finishToIdle",
            description: "Returns the thread to idle once the stopped workflow completes teardown.",
          },
          FAIL_TURN: {
            to: "idle",
            guard: "matchesWorkflow",
            effect: "finishToIdle",
            description:
              "Returns the thread to idle once the stopped workflow terminates with failure.",
          },
        },
      },
    },
  },
  {
    callers: { host: () => true },
    guards: {
      matchesWorkflow: (_ctx, { state, event }) => state.workflowId === event.workflowId,
      orderNonDecreasing: (_ctx, { state, event }) => event.activeOrder >= state.activeOrder,
    },
    effects: {
      create: async () => ({ kind: "idle", stoppedThroughOrder: -1 }),
      startTurn: async (_ctx, { state, event }) => ({
        kind: "running",
        workflowId: event.workflowId,
        activeOrder: event.activeOrder,
        assistantMessageId: event.assistantMessageId,
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
      advanceStep: async (_ctx, { state, event }) => ({
        ...state,
        continuation: event.continuation,
        activeOrder: event.activeOrder,
        assistantMessageId: event.assistantMessageId,
      }),
      recordStop: async (_ctx, { state, event }) => ({
        ...state,
        stoppedThroughOrder: Math.max(state.stoppedThroughOrder, event.stoppedThroughOrder),
      }),
      requestStop: async (_ctx, { state, event }) => ({
        kind: "stopping",
        workflowId: state.workflowId,
        activeOrder: state.activeOrder,
        assistantMessageId: state.assistantMessageId,
        stoppedThroughOrder: Math.max(
          state.stoppedThroughOrder,
          event.stoppedThroughOrder,
          state.activeOrder,
        ),
      }),
      handoffQueued: async (_ctx, { state, event }) => ({
        kind: "running",
        workflowId: event.nextWorkflowId,
        activeOrder: event.activeOrder,
        assistantMessageId: event.assistantMessageId,
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
      finishToIdle: async (_ctx, { state }) => ({
        kind: "idle",
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
    },
  },
);

export const machines: Machines<typeof schema> = defineMachines(schema, [agentThread], {
  mutation: rawMutation,
  internalMutation: rawInternalMutation,
  internalQuery: rawInternalQuery,
  component: components.stateMachines,
});
export const { mutation, internalMutation, internalQuery } = machines;
export const { pruneHistory } = machines.defineFunctions();

export const pruneOldHistory = mutation({
  args: { before: v.optional(v.number()) },
  returns: v.object({ deleted: v.number(), more: v.boolean() }),
  handler: async (ctx, { before }): Promise<{ deleted: number; more: boolean }> =>
    ctx.runMutation(internal.machines.pruneHistory, {
      before: before ?? Date.now() - 30 * 24 * 60 * 60 * 1000,
    }),
});
