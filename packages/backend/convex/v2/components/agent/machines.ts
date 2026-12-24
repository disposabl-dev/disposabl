import { defineMachines, type Machines } from "@convex-dev/state-machines";
import { components } from "./_generated/api.js";
import {
  internalMutation as rawInternalMutation,
  internalQuery as rawInternalQuery,
  mutation as rawMutation,
} from "./_generated/server.js";
import { agentThread } from "./machine.js";
import schema from "./schema.js";

export { agentThread };

export const machines: Machines<typeof schema> = defineMachines(schema, [agentThread], {
  mutation: rawMutation,
  internalMutation: rawInternalMutation,
  internalQuery: rawInternalQuery,
  component: components.stateMachines,
});

export const { mutation, internalMutation, internalQuery } = machines;
export const { pruneHistory } = machines.defineFunctions();
