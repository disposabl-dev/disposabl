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

export type McpUiCsp = {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
};

export type McpUiMeta = {
  /**
   * Component path under `apps/app/` (e.g. `"components/apps/AppsListView"` or `"apps/AppsListView"`).
   * `@disposabl/kit` automatically transforms this React component into a self-contained MCP App HTML bundle.
   */
  component?: string;
  /** Backwards-compatible alias for `component` (also supports custom `apps/app/mcp-apps/<resource>.web.tsx` entries). */
  resource?: string;
  /** Optional named export to render (defaults to `default` export or the export matching the filename). */
  export?: string;
  /** Human-readable title advertised in `resources/list`. */
  title?: string;
  /** Description advertised in `resources/list`. */
  description?: string;
  /** Tool visibility in MCP Apps hosts (defaults to `["model", "app"]`). */
  visibility?: Array<"model" | "app">;
  /** Optional Content Security Policy domain allowlists for the widget iframe. */
  csp?: McpUiCsp;
  /** Whether the host should draw a border around the widget container. */
  prefersBorder?: boolean;
};

type PlatformMeta = {
  platforms?: Platforms;
  description?: string;
  destructive?: boolean;
  /** Bind a React component (e.g. `"components/apps/AppsListView"`) to render as an MCP App for this tool. */
  ui?: string | McpUiMeta;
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
    const { platforms, args, returns, description, destructive, ui } = definition;
    if (platforms === true || (platforms && (platforms.api || platforms.mcp))) {
      exposed.set(fn, { kind, platforms, args, returns, description, destructive, ui });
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
