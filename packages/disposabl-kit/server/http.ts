import { getAuthUserId } from "@convex-dev/auth/server";
import { checkValue, McpServer, tool, type ToolCtx } from "@convex-dev/mcp";
import { makeFunctionReference, type FunctionType, type HttpRouter } from "convex/server";
import { ConvexError, convexToJson, v, type Value } from "convex/values";
import { components } from "../../backend/convex/_generated/api";
import { httpAction } from "../../backend/convex/_generated/server";
import modules from "../../backend/platforms.generated";
import { exposed } from "./functions";
import { platforms } from "./platforms";

const operations = Object.entries(modules).flatMap(([module, exports]) =>
  Object.entries(exports).flatMap(([name, fn]) => {
    const definition = exposed.get(fn);
    if (!definition?.platforms) return [];
    const { userId, ...args } = definition.args;
    if (userId?.kind !== "id" || userId.tableName !== "users" || userId.isOptional !== "required") {
      throw new Error(`${module}:${name} requires userId: v.id("users")`);
    }
    const path = `${module.replace(/(^|\/)internal$/, "")}/${name}`;
    return [{ ...definition, args, path, id: `${module}:${name}`, name: path.replaceAll("/", "_") }];
  }),
);

type Operation = (typeof operations)[number];

function invoke(ctx: Pick<ToolCtx, "runQuery" | "runMutation" | "runAction">, op: Operation, args: Record<string, Value>, userId: string) {
  const input = { ...args, userId };
  const ref = <T extends FunctionType>() => makeFunctionReference<T, typeof input, Value>(op.id);
  switch (op.kind) {
    case "query": return ctx.runQuery(ref<"query">(), input);
    case "mutation": return ctx.runMutation(ref<"mutation">(), input);
    case "action": return ctx.runAction(ref<"action">(), input);
  }
}

const enabled = (op: Operation, platform: "api" | "mcp") =>
  platforms[platform] && (op.platforms === true || op.platforms?.[platform] === true);

const mcp = new McpServer(components.mcp, {
  name: "disposabl-one",
  version: "0.1.0",
  path: "/api/mcp",
  consentUrl: "/",
  tools: Object.fromEntries(operations.filter(op => enabled(op, "mcp")).map(op => [op.name, tool({
    args: op.args,
    returns: op.returns,
    description: op.description ?? op.path,
    annotations: { readOnlyHint: op.kind === "query", destructiveHint: op.destructive ?? false },
    handler: (ctx, args, user) => invoke(ctx, op, args as Record<string, Value>, user.userId),
  })])),
});

export const platformKeys = mcp.api({
  getUserId: async (ctx) => (platforms.api || platforms.mcp) && "runQuery" in ctx
    ? getAuthUserId(ctx as Parameters<typeof getAuthUserId>[0])
    : null,
});

export function registerPlatforms(http: HttpRouter) {
  if (platforms.mcp) {
    http.route({ path: "/mcp", method: "POST", handler: httpAction(async (ctx, req) => {
      const response = await mcp.handleMcp(ctx, req);
      return response.status === 401
        ? Response.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } })
        : response;
    }) });
    const unsupported = httpAction(async () => new Response(null, { status: 405, headers: { Allow: "POST" } }));
    http.route({ path: "/mcp", method: "GET", handler: unsupported });
    http.route({ path: "/mcp", method: "DELETE", handler: unsupported });
  }
  for (const op of operations.filter(op => enabled(op, "api"))) {
    http.route({ path: "/" + op.path, method: "POST", handler: httpAction(async (ctx, req) => {
      const authorization = req.headers.get("Authorization") ?? "";
      const userId = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(authorization)
        ? await getAuthUserId(ctx as unknown as Parameters<typeof getAuthUserId>[0]).catch(() => null)
        : (await mcp.authenticate(ctx, req))?.userId;
      if (!userId) return Response.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      const body: unknown = await req.json().catch(() => undefined);
      const input = checkValue(v.object(op.args), body);
      if (!input.ok) return Response.json({ error: input.error }, { status: 400 });
      try {
        return Response.json(convexToJson(await invoke(ctx, op, input.value as Record<string, Value>, userId)), {
          headers: { "Cache-Control": "no-store" },
        });
      } catch (error) {
        if (error instanceof ConvexError && typeof error.data === "string") {
          return Response.json({ error: error.data }, { status: 400 });
        }
        throw error;
      }
    }) });
  }
}
