import type { FunctionType } from "convex/server";
import type { GenericValidator, PropertyValidators } from "convex/values";
import {
  internalAction as action,
  internalMutation as mutation,
  internalQuery as query,
} from "../../../backend/convex/_generated/server";

export type Platforms = boolean | { api?: boolean; mcp?: boolean };

type Definition = {
  args: PropertyValidators;
  returns: GenericValidator;
  platforms?: Platforms;
  description?: string;
  destructive?: boolean;
};

// Keep Convex's registered functions intact, including their inferred handler types.
export const exposed = new WeakMap<object, Definition & { kind: FunctionType }>();

function expose<D, R extends object>(builder: (definition: D) => R, kind: FunctionType) {
  return (definition: D & Definition): R => {
    const fn = builder(definition);
    const { platforms, args, returns, description, destructive } = definition;
    if (platforms === true || (platforms && (platforms.api || platforms.mcp))) {
      exposed.set(fn, { kind, platforms, args, returns, description, destructive });
    }
    return fn;
  };
}

export const internalQuery = expose(query, "query");
export const internalMutation = expose(mutation, "mutation");
export const internalAction = expose(action, "action");
