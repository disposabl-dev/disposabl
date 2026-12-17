import { toJsonSchema } from "@convex-dev/mcp";
import type { FunctionType } from "convex/server";
import { v, type GenericValidator, type PropertyValidators } from "convex/values";

export type PlatformsFlag = boolean | { api?: boolean; mcp?: boolean };

export type ExposedDefinition = {
  kind: FunctionType;
  platforms?: PlatformsFlag;
  args: PropertyValidators;
  returns: GenericValidator;
  description?: string;
  destructive?: boolean;
};

export type JsonSchema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  format?: string;
  pattern?: string;
  contentEncoding?: string;
  description?: string;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
};

export type PlatformOperationContract = {
  path: string;
  name: string;
  kind: FunctionType;
  method: "GET" | "POST" | "DELETE";
  destructive: boolean;
  platforms: {
    api: boolean;
    mcp: boolean;
  };
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
};

export type PlatformContractSnapshot = {
  version: 1;
  operations: PlatformOperationContract[];
};

export type BreakingChangeCode =
  | "operation-removed"
  | "platform-removed"
  | "method-changed"
  | "kind-changed"
  | "became-destructive"
  | "input-field-removed"
  | "input-field-added-required"
  | "input-field-became-required"
  | "input-type-changed"
  | "input-enum-removed"
  | "input-union-narrowed"
  | "output-field-removed"
  | "output-field-became-optional"
  | "output-type-changed"
  | "output-enum-added"
  | "output-union-widened";

export type BreakingChange = {
  operation: string;
  platforms: string[];
  code: BreakingChangeCode;
  path: string;
  message: string;
};

const ID_DESCRIPTION_PATTERN = /^ID of a document in "(.+)"$/;

export function isBreakingOverrideEnabled(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (argv.includes("--allow-breaking") || argv.includes("--override-breaking")) {
    return true;
  }
  const raw = env.ALLOW_BREAKING_CHANGES ?? env.DISPOSABL_ALLOW_BREAKING_CHANGES;
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function extractPlatformContract(
  modules: Record<string, Record<string, unknown>>,
  exposedMap: WeakMap<object, ExposedDefinition>,
): PlatformContractSnapshot {
  const operations: PlatformOperationContract[] = [];

  for (const [module, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      const definition = exposedMap.get(fn as object);
      if (!definition?.platforms) continue;

      const api = definition.platforms === true || definition.platforms.api === true;
      const mcp = definition.platforms === true || definition.platforms.mcp === true;
      if (!api && !mcp) continue;

      const { userId: _userId, ...args } = definition.args;
      const path = [module.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      const destructive = Boolean(definition.destructive);
      const method = destructive ? "DELETE" : definition.kind === "query" ? "GET" : "POST";

      operations.push({
        path,
        name: path.replaceAll("/", "_"),
        kind: definition.kind,
        method,
        destructive,
        platforms: { api, mcp },
        inputSchema: toJsonSchema(v.object(args as Record<string, GenericValidator>)) as JsonSchema,
        outputSchema: toJsonSchema(definition.returns) as JsonSchema,
      });
    }
  }

  operations.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, operations };
}

function isAnySchema(schema: JsonSchema): boolean {
  return (
    schema.type === undefined &&
    schema.const === undefined &&
    schema.enum === undefined &&
    schema.anyOf === undefined
  );
}

function isObjectSchema(schema: JsonSchema): boolean {
  return schema.type === "object" && schema.properties !== undefined;
}

function isRecordSchema(schema: JsonSchema): schema is JsonSchema & { additionalProperties: JsonSchema } {
  return (
    schema.type === "object" &&
    schema.properties === undefined &&
    typeof schema.additionalProperties === "object" &&
    schema.additionalProperties !== null
  );
}

function getLiteralValues(schema: JsonSchema): unknown[] | null {
  if (schema.const !== undefined) return [schema.const];
  if (Array.isArray(schema.enum)) return schema.enum;
  return null;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function getStringSubtype(schema: JsonSchema): string {
  if (schema.format === "int64") return "int64";
  if (schema.contentEncoding === "base64") return "bytes";
  if (typeof schema.description === "string") {
    const match = ID_DESCRIPTION_PATTERN.exec(schema.description);
    if (match) return `id:${match[1]}`;
  }
  return "string";
}

function isStringSubtypeCompatible(sub: string, sup: string): boolean {
  if (sub === sup) return true;
  if (sub.startsWith("id:") && sup === "string") return true;
  return false;
}

function literalMatchesPrimitive(value: unknown, schema: JsonSchema): boolean {
  if (isAnySchema(schema)) return true;
  if (schema.type === "null") return value === null;
  if (schema.type === "boolean") return typeof value === "boolean";
  if (schema.type === "number") return typeof value === "number";
  if (schema.type === "string") return typeof value === "string" && getStringSubtype(schema) === "string";
  return false;
}

function flattenAnyOf(schema: JsonSchema): JsonSchema[] {
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.flatMap(flattenAnyOf);
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((val) => ({ const: val }));
  }
  return [schema];
}

function describeSchema(schema: JsonSchema): string {
  if (isAnySchema(schema)) return "any";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((val) => JSON.stringify(val)).join(" | ");
  if (Array.isArray(schema.anyOf)) return schema.anyOf.map(describeSchema).join(" | ");
  if (schema.type === "string") {
    const sub = getStringSubtype(schema);
    if (sub.startsWith("id:")) return `id("${sub.slice(3)}")`;
    return sub;
  }
  if (schema.type === "array") {
    return `${describeSchema(schema.items ?? {})}[]`;
  }
  if (isRecordSchema(schema)) {
    return `Record<string, ${describeSchema(schema.additionalProperties)}>`;
  }
  if (isObjectSchema(schema)) {
    const discriminators = getObjectDiscriminators(schema);
    if (discriminators.length > 0) {
      const summary = discriminators.map(([k, val]) => `${k}: ${JSON.stringify(val)}`).join(", ");
      return `{ ${summary}, ... }`;
    }
    const keys = Object.keys(schema.properties ?? {});
    if (keys.length === 0) return "{}";
    return `{ ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ", ..." : ""} }`;
  }
  return schema.type ?? "unknown";
}

function getObjectDiscriminators(schema: JsonSchema): Array<[string, unknown]> {
  if (!isObjectSchema(schema)) return [];
  const result: Array<[string, unknown]> = [];
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (prop && prop.const !== undefined) {
      result.push([key, prop.const]);
    }
  }
  return result;
}

function formatDiscriminatorLabel(schema: JsonSchema): string | null {
  const discriminators = getObjectDiscriminators(schema);
  if (discriminators.length === 0) return null;
  return discriminators.map(([k, val]) => `${k}=${JSON.stringify(val)}`).join(",");
}

function findMatchingObjectVariant(
  target: JsonSchema,
  candidates: readonly JsonSchema[],
): { schema: JsonSchema; label: string | null } | null {
  if (!isObjectSchema(target)) return null;
  const objectCandidates = candidates.filter(isObjectSchema);
  if (objectCandidates.length === 0) return null;

  const targetDiscs = getObjectDiscriminators(target);
  if (targetDiscs.length > 0) {
    for (const candidate of objectCandidates) {
      const candDiscs = new Map(getObjectDiscriminators(candidate));
      let matched = false;
      let conflicted = false;
      for (const [key, val] of targetDiscs) {
        if (!candDiscs.has(key)) continue;
        if (valuesEqual(candDiscs.get(key), val)) {
          matched = true;
        } else {
          conflicted = true;
          break;
        }
      }
      if (matched && !conflicted) {
        return { schema: candidate, label: formatDiscriminatorLabel(target) };
      }
    }
  }

  if (objectCandidates.length === 1) {
    return { schema: objectCandidates[0]!, label: formatDiscriminatorLabel(target) };
  }

  const targetKeys = new Set(Object.keys(target.properties ?? {}));
  let best: JsonSchema | null = null;
  let bestScore = 0;
  let tied = false;
  for (const candidate of objectCandidates) {
    const candKeys = Object.keys(candidate.properties ?? {});
    const overlap = candKeys.filter((k) => targetKeys.has(k)).length;
    const unionSize = new Set([...targetKeys, ...candKeys]).size;
    const score = unionSize > 0 ? overlap / unionSize : 0;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
      tied = false;
    } else if (score === bestScore && score > 0) {
      tied = true;
    }
  }
  if (best && !tied && bestScore >= 0.5) {
    return { schema: best, label: formatDiscriminatorLabel(target) };
  }

  return null;
}

type DiffEntry = {
  code: BreakingChangeCode;
  path: string;
  message: string;
};

function joinFieldPath(base: string, field: string): string {
  return base ? `${base}.${field}` : field;
}

function joinVariantPath(base: string, label: string | null): string {
  return label ? `${base}[${label}]` : base;
}

/**
 * Contravariant input compatibility check: every input accepted by `oldSchema`
 * must still be accepted by `newSchema`.
 */
function diffInputSchema(oldSchema: JsonSchema, newSchema: JsonSchema, path: string): DiffEntry[] {
  if (isAnySchema(newSchema)) return [];
  if (isAnySchema(oldSchema)) {
    return [
      {
        code: "input-type-changed",
        path,
        message: `narrowed argument type from any to ${describeSchema(newSchema)}`,
      },
    ];
  }

  if (Array.isArray(oldSchema.anyOf)) {
    const oldMembers = flattenAnyOf(oldSchema);
    const newMembers = flattenAnyOf(newSchema);
    const diffs: DiffEntry[] = [];
    for (const member of oldMembers) {
      if (newMembers.some((cand) => diffInputSchema(member, cand, path).length === 0)) continue;
      if (Array.isArray(newSchema.anyOf)) {
        const matched = findMatchingObjectVariant(member, newMembers);
        if (matched) {
          diffs.push(...diffInputSchema(member, matched.schema, joinVariantPath(path, matched.label)));
          continue;
        }
      } else if (isObjectSchema(member) && isObjectSchema(newSchema)) {
        diffs.push(...diffInputSchema(member, newSchema, joinVariantPath(path, formatDiscriminatorLabel(member))));
        continue;
      }
      diffs.push(
        member.const !== undefined
          ? {
              code: "input-enum-removed",
              path,
              message: `removed allowed value ${JSON.stringify(member.const)}`,
            }
          : {
              code: "input-union-narrowed",
              path,
              message: `removed accepted union variant ${describeSchema(member)}`,
            },
      );
    }
    return diffs;
  }

  if (Array.isArray(newSchema.anyOf)) {
    const newMembers = flattenAnyOf(newSchema);
    const oldLiterals = getLiteralValues(oldSchema);
    if (oldLiterals) {
      const diffs: DiffEntry[] = [];
      for (const value of oldLiterals) {
        const single: JsonSchema = { const: value };
        if (!newMembers.some((cand) => diffInputSchema(single, cand, path).length === 0)) {
          diffs.push({
            code: "input-enum-removed",
            path,
            message: `removed allowed value ${JSON.stringify(value)}`,
          });
        }
      }
      return diffs;
    }

    if (newMembers.some((cand) => diffInputSchema(oldSchema, cand, path).length === 0)) {
      return [];
    }
    const matched = findMatchingObjectVariant(oldSchema, newMembers);
    if (matched) {
      return diffInputSchema(oldSchema, matched.schema, joinVariantPath(path, matched.label));
    }
    return [
      {
        code: "input-type-changed",
        path,
        message: `changed argument type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  const oldLiterals = getLiteralValues(oldSchema);
  const newLiterals = getLiteralValues(newSchema);
  if (oldLiterals && newLiterals) {
    const diffs: DiffEntry[] = [];
    for (const val of oldLiterals) {
      if (!newLiterals.some((cand) => valuesEqual(val, cand))) {
        diffs.push({
          code: "input-enum-removed",
          path,
          message: `removed allowed value ${JSON.stringify(val)}`,
        });
      }
    }
    return diffs;
  }
  if (oldLiterals) {
    if (oldLiterals.every((val) => literalMatchesPrimitive(val, newSchema))) return [];
    return [
      {
        code: "input-type-changed",
        path,
        message: `changed argument type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }
  if (newLiterals) {
    return [
      {
        code: "input-type-changed",
        path,
        message: `narrowed argument type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  if (oldSchema.type === "string" && newSchema.type === "string") {
    const oldSub = getStringSubtype(oldSchema);
    const newSub = getStringSubtype(newSchema);
    if (isStringSubtypeCompatible(oldSub, newSub)) return [];
    return [
      {
        code: "input-type-changed",
        path,
        message: `changed argument type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  if (oldSchema.type === "array" && newSchema.type === "array") {
    return diffInputSchema(oldSchema.items ?? {}, newSchema.items ?? {}, `${path}[]`);
  }

  if (isObjectSchema(oldSchema) && isObjectSchema(newSchema)) {
    const oldProps = oldSchema.properties ?? {};
    const newProps = newSchema.properties ?? {};
    const oldReq = new Set(oldSchema.required ?? []);
    const newReq = new Set(newSchema.required ?? []);
    const diffs: DiffEntry[] = [];

    for (const [key, oldProp] of Object.entries(oldProps)) {
      const fieldPath = joinFieldPath(path, key);
      if (!Object.hasOwn(newProps, key)) {
        diffs.push({
          code: "input-field-removed",
          path: fieldPath,
          message: `removed argument "${key}" (callers passing it will fail validation)`,
        });
        continue;
      }
      if (!oldReq.has(key) && newReq.has(key)) {
        diffs.push({
          code: "input-field-became-required",
          path: fieldPath,
          message: `argument "${key}" changed from optional to required`,
        });
      }
      diffs.push(...diffInputSchema(oldProp, newProps[key]!, fieldPath));
    }

    for (const key of Object.keys(newProps)) {
      if (!Object.hasOwn(oldProps, key) && newReq.has(key)) {
        diffs.push({
          code: "input-field-added-required",
          path: joinFieldPath(path, key),
          message: `added required argument "${key}" (existing callers do not send it)`,
        });
      }
    }

    return diffs;
  }

  if (isRecordSchema(oldSchema) && isRecordSchema(newSchema)) {
    return diffInputSchema(oldSchema.additionalProperties, newSchema.additionalProperties, `${path}[*]`);
  }

  if (isObjectSchema(oldSchema) && isRecordSchema(newSchema)) {
    const diffs: DiffEntry[] = [];
    for (const [key, oldProp] of Object.entries(oldSchema.properties ?? {})) {
      diffs.push(...diffInputSchema(oldProp, newSchema.additionalProperties, joinFieldPath(path, key)));
    }
    return diffs;
  }

  if (oldSchema.type === newSchema.type && oldSchema.type !== undefined && oldSchema.type !== "object") {
    return [];
  }

  return [
    {
      code: "input-type-changed",
      path,
      message: `changed argument type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
    },
  ];
}

/**
 * Covariant output compatibility check: every value produced by `newSchema`
 * must satisfy callers written for `oldSchema`, and existing object fields
 * (required or optional) must not be removed.
 */
function diffOutputSchema(oldSchema: JsonSchema, newSchema: JsonSchema, path: string): DiffEntry[] {
  if (isAnySchema(oldSchema)) return [];
  if (isAnySchema(newSchema)) {
    return [
      {
        code: "output-type-changed",
        path,
        message: `widened return type from ${describeSchema(oldSchema)} to any`,
      },
    ];
  }

  if (Array.isArray(newSchema.anyOf)) {
    const oldMembers = flattenAnyOf(oldSchema);
    const newMembers = flattenAnyOf(newSchema);
    const diffs: DiffEntry[] = [];
    for (const member of newMembers) {
      if (oldMembers.some((cand) => diffOutputSchema(cand, member, path).length === 0)) continue;
      if (Array.isArray(oldSchema.anyOf)) {
        const matched = findMatchingObjectVariant(member, oldMembers);
        if (matched) {
          diffs.push(...diffOutputSchema(matched.schema, member, joinVariantPath(path, matched.label)));
          continue;
        }
      } else if (isObjectSchema(oldSchema) && isObjectSchema(member)) {
        diffs.push(...diffOutputSchema(oldSchema, member, joinVariantPath(path, formatDiscriminatorLabel(member))));
        continue;
      }
      diffs.push(
        member.const !== undefined
          ? {
              code: "output-enum-added",
              path,
              message: `added return enum value ${JSON.stringify(member.const)}`,
            }
          : {
              code: "output-union-widened",
              path,
              message: `added return union variant ${describeSchema(member)}`,
            },
      );
    }
    return diffs;
  }

  if (Array.isArray(oldSchema.anyOf)) {
    const oldMembers = flattenAnyOf(oldSchema);
    const newLiterals = getLiteralValues(newSchema);
    if (newLiterals) {
      const diffs: DiffEntry[] = [];
      for (const value of newLiterals) {
        const single: JsonSchema = { const: value };
        if (!oldMembers.some((cand) => diffOutputSchema(cand, single, path).length === 0)) {
          diffs.push({
            code: "output-enum-added",
            path,
            message: `added return enum value ${JSON.stringify(value)}`,
          });
        }
      }
      return diffs;
    }

    if (oldMembers.some((cand) => diffOutputSchema(cand, newSchema, path).length === 0)) {
      return [];
    }
    const matched = findMatchingObjectVariant(newSchema, oldMembers);
    if (matched) {
      return diffOutputSchema(matched.schema, newSchema, joinVariantPath(path, matched.label));
    }
    return [
      {
        code: "output-type-changed",
        path,
        message: `changed return type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  const oldLiterals = getLiteralValues(oldSchema);
  const newLiterals = getLiteralValues(newSchema);
  if (oldLiterals && newLiterals) {
    const diffs: DiffEntry[] = [];
    for (const val of newLiterals) {
      if (!oldLiterals.some((cand) => valuesEqual(val, cand))) {
        diffs.push({
          code: "output-enum-added",
          path,
          message: `added return enum value ${JSON.stringify(val)}`,
        });
      }
    }
    return diffs;
  }
  if (newLiterals) {
    if (newLiterals.every((val) => literalMatchesPrimitive(val, oldSchema))) return [];
    return [
      {
        code: "output-type-changed",
        path,
        message: `changed return type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }
  if (oldLiterals) {
    return [
      {
        code: "output-type-changed",
        path,
        message: `widened return type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  if (oldSchema.type === "string" && newSchema.type === "string") {
    const oldSub = getStringSubtype(oldSchema);
    const newSub = getStringSubtype(newSchema);
    if (isStringSubtypeCompatible(newSub, oldSub)) return [];
    return [
      {
        code: "output-type-changed",
        path,
        message: `changed return type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
      },
    ];
  }

  if (oldSchema.type === "array" && newSchema.type === "array") {
    return diffOutputSchema(oldSchema.items ?? {}, newSchema.items ?? {}, `${path}[]`);
  }

  if (isObjectSchema(oldSchema) && isObjectSchema(newSchema)) {
    const oldProps = oldSchema.properties ?? {};
    const newProps = newSchema.properties ?? {};
    const oldReq = new Set(oldSchema.required ?? []);
    const newReq = new Set(newSchema.required ?? []);
    const diffs: DiffEntry[] = [];

    for (const [key, oldProp] of Object.entries(oldProps)) {
      const fieldPath = joinFieldPath(path, key);
      if (!Object.hasOwn(newProps, key)) {
        diffs.push({
          code: "output-field-removed",
          path: fieldPath,
          message: `removed return field "${key}"`,
        });
        continue;
      }
      if (oldReq.has(key) && !newReq.has(key)) {
        diffs.push({
          code: "output-field-became-optional",
          path: fieldPath,
          message: `return field "${key}" changed from required to optional`,
        });
      }
      diffs.push(...diffOutputSchema(oldProp, newProps[key]!, fieldPath));
    }

    return diffs;
  }

  if (isRecordSchema(oldSchema) && isRecordSchema(newSchema)) {
    return diffOutputSchema(oldSchema.additionalProperties, newSchema.additionalProperties, `${path}[*]`);
  }

  if (isRecordSchema(oldSchema) && isObjectSchema(newSchema)) {
    const diffs: DiffEntry[] = [];
    for (const [key, newProp] of Object.entries(newSchema.properties ?? {})) {
      diffs.push(...diffOutputSchema(oldSchema.additionalProperties, newProp, joinFieldPath(path, key)));
    }
    return diffs;
  }

  if (oldSchema.type === newSchema.type && oldSchema.type !== undefined && oldSchema.type !== "object") {
    return [];
  }

  return [
    {
      code: "output-type-changed",
      path,
      message: `changed return type from ${describeSchema(oldSchema)} to ${describeSchema(newSchema)}`,
    },
  ];
}

function platformLabels(op: PlatformOperationContract, hasCli: boolean): string[] {
  const labels: string[] = [];
  if (op.platforms.api) labels.push("api");
  if (op.platforms.mcp) labels.push("mcp");
  if (op.platforms.api && hasCli) labels.push("cli");
  return labels;
}

export function detectBreakingChanges(
  baseline: PlatformContractSnapshot,
  next: PlatformContractSnapshot,
  options: { hasCli?: boolean } = {},
): BreakingChange[] {
  const hasCli = Boolean(options.hasCli);
  const nextByPath = new Map(next.operations.map((op) => [op.path, op]));
  const changes: BreakingChange[] = [];

  for (const prev of baseline.operations) {
    const labels = platformLabels(prev, hasCli);
    const curr = nextByPath.get(prev.path);

    if (!curr) {
      changes.push({
        operation: prev.path,
        platforms: labels,
        code: "operation-removed",
        path: "",
        message: `operation removed or unexposed (was exposed on ${labels.join(", ")})`,
      });
      continue;
    }

    if (prev.platforms.api && !curr.platforms.api) {
      changes.push({
        operation: prev.path,
        platforms: hasCli ? ["api", "cli"] : ["api"],
        code: "platform-removed",
        path: "",
        message: hasCli
          ? "removed from HTTP API and CLI (`platforms.api` disabled)"
          : "removed from HTTP API (`platforms.api` disabled)",
      });
    }

    if (prev.platforms.mcp && !curr.platforms.mcp) {
      changes.push({
        operation: prev.path,
        platforms: ["mcp"],
        code: "platform-removed",
        path: "",
        message: "removed from MCP (`platforms.mcp` disabled)",
      });
    }

    if (prev.platforms.api && curr.platforms.api && prev.method !== curr.method) {
      changes.push({
        operation: prev.path,
        platforms: hasCli ? ["api", "cli"] : ["api"],
        code: "method-changed",
        path: "",
        message: `HTTP method changed from ${prev.method} to ${curr.method}`,
      });
    }

    if (!prev.destructive && curr.destructive) {
      changes.push({
        operation: prev.path,
        platforms: labels,
        code: "became-destructive",
        path: "",
        message: hasCli
          ? "marked destructive (now requires `--yes` in CLI and changes destructive hint)"
          : "marked destructive (changes destructive hint and HTTP method)",
      });
    }

    const prevReadOnly = prev.kind === "query";
    const currReadOnly = curr.kind === "query";
    if (prevReadOnly !== currReadOnly) {
      changes.push({
        operation: prev.path,
        platforms: labels,
        code: "kind-changed",
        path: "",
        message: `operation kind changed from ${prev.kind} to ${curr.kind}`,
      });
    }

    for (const diff of diffInputSchema(prev.inputSchema, curr.inputSchema, "input")) {
      changes.push({
        operation: prev.path,
        platforms: labels,
        code: diff.code,
        path: diff.path,
        message: diff.message,
      });
    }

    for (const diff of diffOutputSchema(prev.outputSchema, curr.outputSchema, "output")) {
      changes.push({
        operation: prev.path,
        platforms: labels,
        code: diff.code,
        path: diff.path,
        message: diff.message,
      });
    }
  }

  return changes;
}

function groupByOperation(changes: readonly BreakingChange[]): Map<string, BreakingChange[]> {
  const grouped = new Map<string, BreakingChange[]>();
  for (const change of changes) {
    const list = grouped.get(change.operation);
    if (list) list.push(change);
    else grouped.set(change.operation, [change]);
  }
  return grouped;
}

export function formatBreakingChangesError(
  changes: readonly BreakingChange[],
  options: { contractFile?: string } = {},
): string {
  const contractFile = options.contractFile ?? "packages/backend/platforms.contract.json";
  const grouped = groupByOperation(changes);
  const lines: string[] = [
    "",
    `✖ Breaking changes detected in exposed platform operations (${changes.length} issue${changes.length === 1 ? "" : "s"}):`,
    "",
  ];

  for (const [operation, items] of grouped) {
    const platforms = [...new Set(items.flatMap((i) => i.platforms))];
    lines.push(`  • ${operation} [${platforms.join(", ")}]`);
    for (const item of items) {
      const prefix = item.path ? `${item.path}: ` : "";
      lines.push(`    - ${prefix}${item.message}`);
    }
    lines.push("");
  }

  lines.push(
    "Action required:",
    "  1. Prefer a backwards-compatible change (keep existing fields/arguments, add new arguments as optional, avoid removing exposed operations).",
    "  2. If you are an agent: STOP and evaluate the impact or ask the user to confirm before overriding.",
    `  3. To intentionally override and update ${contractFile}, re-run with:`,
    "     bun run --cwd packages/backend generate:platforms --allow-breaking",
    "     (or ALLOW_BREAKING_CHANGES=1 bun run --cwd packages/backend generate:platforms)",
    "",
  );

  return lines.join("\n");
}

export function formatBreakingChangesOverrideWarning(
  changes: readonly BreakingChange[],
  options: { contractFile?: string } = {},
): string {
  const contractFile = options.contractFile ?? "packages/backend/platforms.contract.json";
  const grouped = groupByOperation(changes);
  const lines: string[] = [
    `⚠ Overriding ${changes.length} breaking change${changes.length === 1 ? "" : "s"} in exposed platform operations (updating ${contractFile}):`,
  ];
  for (const [operation, items] of grouped) {
    for (const item of items) {
      const prefix = item.path ? `${item.path}: ` : "";
      lines.push(`  • ${operation}: ${prefix}${item.message}`);
    }
  }
  return lines.join("\n");
}
