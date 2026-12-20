import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formatOpenApiMarkdown, formatTagLabel } from "../client/openapi/helpers";
import type {
  OpenApiHttpMethod,
  OpenApiJsonSchema,
  OpenApiOperationObject,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiSpec,
} from "../client/openapi/types";

export interface OpenApiSourceOperation {
  path: string;
  name: string;
  kind: "query" | "mutation" | "action";
  method: "GET" | "POST" | "DELETE";
  destructive: boolean;
  description?: string;
  platforms?: { api?: boolean; mcp?: boolean };
  inputSchema: OpenApiJsonSchema;
  outputSchema: OpenApiJsonSchema;
}

export interface BuildOpenApiOptions {
  name: string;
  version?: string;
  description?: string;
  serverUrl?: string;
}

function errorResponseSchema(): OpenApiJsonSchema {
  return {
    type: "object",
    properties: { error: { type: "string" } },
    required: ["error"],
  };
}

function toQueryParameters(inputSchema: OpenApiJsonSchema): OpenApiParameter[] {
  const props = inputSchema.properties ?? {};
  const required = new Set(inputSchema.required ?? []);
  return Object.entries(props).map(([name, schema]) => ({
    name,
    in: "query",
    ...(required.has(name) ? { required: true } : {}),
    ...(schema.description ? { description: schema.description } : {}),
    schema,
  }));
}

export function buildOpenApiSpec(
  operations: readonly OpenApiSourceOperation[],
  options: BuildOpenApiOptions,
): OpenApiSpec {
  const apiOps = operations
    .filter((op) => !op.platforms || op.platforms.api !== false)
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path));

  const tagSet = new Set<string>();
  const paths: Record<string, OpenApiPathItem> = {};

  for (const op of apiOps) {
    const cleanPath = op.path.replace(/^\/+/, "");
    const routePath = `/api/${cleanPath}`;
    const tag = cleanPath.split("/")[0] || "general";
    tagSet.add(tag);

    const method = op.method.toLowerCase() as OpenApiHttpMethod;
    const summary = op.description?.trim() || op.path;
    const hasInputProps = Boolean(
      op.inputSchema.properties && Object.keys(op.inputSchema.properties).length > 0,
    );

    const operationObj: OpenApiOperationObject = {
      operationId: op.name,
      summary,
      description: summary,
      tags: [tag],
      security: [{ bearerAuth: [op.name] }],
      "x-disposabl-kind": op.kind,
      "x-disposabl-scope": op.name,
      ...(op.destructive ? { "x-disposabl-destructive": true } : {}),
      ...(method === "get"
        ? hasInputProps
          ? { parameters: toQueryParameters(op.inputSchema) }
          : {}
        : hasInputProps
          ? {
              requestBody: {
                required: Boolean(op.inputSchema.required && op.inputSchema.required.length > 0),
                content: {
                  "application/json": {
                    schema: op.inputSchema,
                  },
                },
              },
            }
          : {}),
      responses: {
        "200": {
          description: "Successful response",
          content: {
            "application/json": {
              schema: op.outputSchema,
            },
          },
        },
        "400": {
          description: "Invalid arguments or domain error",
          content: { "application/json": { schema: errorResponseSchema() } },
        },
        "401": {
          description: "Missing or invalid Bearer API key",
          content: { "application/json": { schema: errorResponseSchema() } },
        },
        "403": {
          description: "API key does not include required scope",
          content: { "application/json": { schema: errorResponseSchema() } },
        },
      },
    };

    const existing = paths[routePath] ?? {};
    existing[method] = operationObj;
    paths[routePath] = existing;
  }

  const appName = options.name.trim() || "App";
  const tags = [...tagSet]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, description: `${formatTagLabel(name)} endpoints` }));

  return {
    openapi: "3.1.0",
    info: {
      title: `${appName} API`,
      version: options.version?.trim() || "1.0.0",
      description:
        options.description?.trim() ||
        `HTTP API specification for ${appName}. Authenticate requests with a personal Bearer API key.`,
    },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    tags,
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API Key",
          description: "Personal API key (mcp_sk_...) passed via Authorization: Bearer <key>.",
        },
      },
    },
    paths,
  };
}

interface ProjectJson {
  name?: string;
  version?: string;
  platforms?: string[];
}

export function readProjectManifest(rootDir: string): ProjectJson {
  const file = join(rootDir, "disposabl.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ProjectJson;
  } catch {
    return {};
  }
}

export function isApiPlatformEnabled(rootDir: string): boolean {
  const manifest = readProjectManifest(rootDir);
  return Array.isArray(manifest.platforms) && manifest.platforms.includes("api");
}

export function collectOpenApiSpec(rootDir: string): OpenApiSpec {
  const manifest = readProjectManifest(rootDir);
  const appName = manifest.name?.trim() || "App";
  const version = manifest.version?.trim() || "1.0.0";

  const generatedPath = join(rootDir, "packages/backend/openapi.generated.json");
  if (existsSync(generatedPath)) {
    try {
      const parsed = JSON.parse(readFileSync(generatedPath, "utf8")) as OpenApiSpec;
      return {
        ...parsed,
        info: {
          ...parsed.info,
          title: parsed.info?.title || `${appName} API`,
          version: parsed.info?.version || version,
        },
      };
    } catch {
      // Fall back to contract or empty spec below.
    }
  }

  const contractPath = join(rootDir, "packages/backend/platforms.contract.json");
  if (existsSync(contractPath)) {
    try {
      const contract = JSON.parse(readFileSync(contractPath, "utf8")) as {
        operations?: OpenApiSourceOperation[];
      };
      return buildOpenApiSpec(contract.operations ?? [], { name: appName, version });
    } catch {
      // Fall through to empty spec.
    }
  }

  return buildOpenApiSpec([], { name: appName, version });
}

export function writeStaticOpenApi(
  rootDir: string,
  distDir = resolve(rootDir, "apps/app/dist/static"),
): OpenApiSpec | null {
  if (!existsSync(distDir) || !isApiPlatformEnabled(rootDir)) return null;
  const spec = collectOpenApiSpec(rootDir);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, "openapi.json"), JSON.stringify(spec, null, 2) + "\n");
  writeFileSync(join(distDir, "openapi.md"), formatOpenApiMarkdown(spec));
  return spec;
}
