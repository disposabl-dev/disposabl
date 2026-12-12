import type { FunctionType } from "convex/server";
import type { GenericValidator, PropertyValidators } from "convex/values";
import {
  internalAction as action,
  internalMutation as mutation,
  internalQuery as query,
} from "../../backend/convex/_generated/server";

type PlatformOptions = true | { api?: boolean; mcp?: boolean };
type Definition = {
  args: PropertyValidators;
  returns: GenericValidator;
  platforms?: PlatformOptions;
  description?: string;
  destructive?: true;
};

export const exposed = new WeakMap<object, Definition & { kind: FunctionType }>();

function expose<D, R>(builder: (definition: D) => R, kind: FunctionType) {
  return (definition: D & Definition): R => {
    const fn = builder(definition);
    if (definition.platforms) exposed.set(fn as object, { ...definition, kind });
    return fn;
  };
}

export const internalQuery = expose(query, "query");
export const internalMutation = expose(mutation, "mutation");
export const internalAction = expose(action, "action");
