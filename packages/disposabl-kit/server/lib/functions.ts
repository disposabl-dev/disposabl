import type {
  FunctionType,
  RegisteredAction,
  RegisteredMutation,
  RegisteredQuery,
} from "convex/server";
import type { GenericValidator, Infer, ObjectType, PropertyValidators } from "convex/values";
import {
  internalAction as action,
  internalMutation as mutation,
  internalQuery as query,
} from "../../../backend/convex/_generated/server";

export type Platforms = boolean | { api?: boolean; mcp?: boolean };

type PlatformMeta = {
  platforms?: Platforms;
  description?: string;
  destructive?: boolean;
};

type Definition = PlatformMeta & {
  args: PropertyValidators;
  returns: GenericValidator;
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

type BuilderCtx<B> = B extends {
  (func: { args: PropertyValidators; handler: (ctx: infer C, args: any) => any }): any;
}
  ? C
  : never;

type ExposedBuilder<Kind extends FunctionType, Ctx> = <
  Args extends PropertyValidators,
  Returns extends GenericValidator,
>(
  definition: PlatformMeta & {
    args: Args;
    returns: Returns;
    handler: (ctx: Ctx, args: ObjectType<Args>) => Promise<Infer<Returns>> | Infer<Returns>;
  },
) => Kind extends "query"
  ? RegisteredQuery<"internal", ObjectType<Args>, Promise<Infer<Returns>>>
  : Kind extends "mutation"
    ? RegisteredMutation<"internal", ObjectType<Args>, Promise<Infer<Returns>>>
    : RegisteredAction<"internal", ObjectType<Args>, Promise<Infer<Returns>>>;

export function createExposedBuilders<
  Q extends (...args: any[]) => any,
  M extends (...args: any[]) => any,
  A extends (...args: any[]) => any,
>(builders: { internalQuery: Q; internalMutation: M; internalAction: A }): {
  internalQuery: ExposedBuilder<"query", BuilderCtx<Q>>;
  internalMutation: ExposedBuilder<"mutation", BuilderCtx<M>>;
  internalAction: ExposedBuilder<"action", BuilderCtx<A>>;
} {
  return {
    internalQuery: expose(builders.internalQuery as (def: any) => object, "query") as unknown as ExposedBuilder<
      "query",
      BuilderCtx<Q>
    >,
    internalMutation: expose(builders.internalMutation as (def: any) => object, "mutation") as unknown as ExposedBuilder<
      "mutation",
      BuilderCtx<M>
    >,
    internalAction: expose(builders.internalAction as (def: any) => object, "action") as unknown as ExposedBuilder<
      "action",
      BuilderCtx<A>
    >,
  };
}

export const internalQuery = expose(query, "query");
export const internalMutation = expose(mutation, "mutation");
export const internalAction = expose(action, "action");
