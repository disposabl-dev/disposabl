import { defineMachine } from "@convex-dev/state-machines";
import { v } from "convex/values";
import schema from "../schema";

export const agentThread = defineMachine(
  schema,
  {
    name: "agentThread",
    table: "agentThreads",
    description:
      "A user's persistent Disposabl agent chat thread, coordinating active workflow runs, mid-run steering, and explicit user stops.",
    events: {
      server: {
        CREATE: {},
        START_TURN: { workflowId: v.string(), activeOrder: v.number() },
        ADVANCE_ORDER: { activeOrder: v.number() },
        REQUEST_STOP: { stoppedThroughOrder: v.number() },
        HANDOFF_STEERED: { workflowId: v.string(), nextWorkflowId: v.string(), activeOrder: v.number() },
        COMPLETE_TURN: { workflowId: v.string() },
        FAIL_TURN: { workflowId: v.string() },
      },
    },
    guards: {
      matchesWorkflow: "Workflow completion does not match the active workflow run.",
      orderAdvances: "Active order cannot move backwards.",
    },
    states: {
      start: {
        on: {
          CREATE: {
            to: "idle",
            effect: "create",
            description: "Initializes a user's persistent chat thread in the idle state.",
          },
        },
      },
      idle: {
        description: "No agent workflow is currently running on this thread.",
        on: {
          START_TURN: {
            to: "running",
            effect: "startTurn",
            description: "Starts a durable agent workflow run for a newly submitted user message.",
          },
          REQUEST_STOP: {
            effect: "recordStopIdle",
            description: "Records a stop boundary through the latest message order while idle.",
          },
        },
      },
      running: {
        description: "An agent workflow is actively executing and streaming replies for the thread.",
        on: {
          ADVANCE_ORDER: {
            guard: "orderAdvances",
            effect: "advanceOrder",
            description: "Advances the active message order when a steered follow-up message is absorbed mid-run.",
          },
          REQUEST_STOP: {
            to: "stopping",
            effect: "requestStop",
            description: "Marks the active run as stopping so the worker aborts cleanly.",
          },
          HANDOFF_STEERED: {
            guard: "matchesWorkflow",
            effect: "handoffSteered",
            description: "Hands off directly to a follow-up workflow run for a queued steered user message.",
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
        description: "The user requested a stop; waiting for the active workflow to wind down and release the sandbox.",
        on: {
          REQUEST_STOP: {
            effect: "extendStop",
            description: "Advances the stop boundary if additional messages were queued before shutdown.",
          },
          HANDOFF_STEERED: {
            to: "running",
            guard: "matchesWorkflow",
            effect: "handoffSteered",
            description: "Starts a follow-up workflow run for a new user message submitted after the stop request.",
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
            description: "Returns the thread to idle once the stopped workflow terminates with failure.",
          },
        },
      },
    },
  },
  {
    guards: {
      matchesWorkflow: (_ctx, { state, event }) => state.workflowId === event.workflowId,
      orderAdvances: (_ctx, { state, event }) => event.activeOrder > state.activeOrder,
    },
    effects: {
      create: async () => ({
        kind: "idle",
        stoppedThroughOrder: -1,
      }),
      startTurn: async (_ctx, { state, event }) => ({
        kind: "running",
        workflowId: event.workflowId,
        activeOrder: event.activeOrder,
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
      advanceOrder: async (_ctx, { state, event }) => ({
        ...state,
        activeOrder: event.activeOrder,
      }),
      recordStopIdle: async (_ctx, { state, event }) => ({
        ...state,
        stoppedThroughOrder: Math.max(state.stoppedThroughOrder, event.stoppedThroughOrder),
      }),
      requestStop: async (_ctx, { state, event }) => ({
        kind: "stopping",
        workflowId: state.workflowId,
        activeOrder: state.activeOrder,
        stoppedThroughOrder: Math.max(state.stoppedThroughOrder, event.stoppedThroughOrder, state.activeOrder),
      }),
      extendStop: async (_ctx, { state, event }) => ({
        ...state,
        stoppedThroughOrder: Math.max(state.stoppedThroughOrder, event.stoppedThroughOrder),
      }),
      handoffSteered: async (_ctx, { state, event }) => ({
        kind: "running",
        workflowId: event.nextWorkflowId,
        activeOrder: event.activeOrder,
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
      finishToIdle: async (_ctx, { state }) => ({
        kind: "idle",
        stoppedThroughOrder: state.stoppedThroughOrder,
      }),
    },
  },
);
