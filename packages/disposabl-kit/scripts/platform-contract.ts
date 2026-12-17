import { toJsonSchema } from "@convex-dev/mcp";
import type { FunctionType } from "convex/server";
import { v, type GenericValidator, type PropertyValidators } from "convex/values";

export type ExposedDefinition = {
  kind: FunctionType;
  platforms?: boolean | { api?: boolean; mcp?: boolean };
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

export type PlatformOperation = {
  path: string;
  name: string;
  kind: FunctionType;
  method: "GET" | "POST" | "DELETE";
  destructive: boolean;
  platforms: { api: boolean; mcp: boolean };
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
};

export type PlatformContract = { version: 1; operations: PlatformOperation[] };
export type BreakingChange = { operation: string; platforms: string[]; path: string; message: string };

const ID_DESC = /^ID of a document in "(.+)"$/;

export function isBreakingOverrideEnabled(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (argv.includes("--allow-breaking") || argv.includes("--override-breaking")) return true;
  const raw = (env.ALLOW_BREAKING_CHANGES ?? env.DISPOSABL_ALLOW_BREAKING_CHANGES)?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function extractExposedOperations(
  modules: Record<string, Record<string, unknown>>,
  exposedMap: WeakMap<object, ExposedDefinition>,
): Array<PlatformOperation & { description: string }> {
  const ops: Array<PlatformOperation & { description: string }> = [];
  for (const [module, exports] of Object.entries(modules)) {
    for (const [exportName, fn] of Object.entries(exports)) {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      const def = exposedMap.get(fn as object);
      if (!def?.platforms) continue;
      const api = def.platforms === true || def.platforms.api === true;
      const mcp = def.platforms === true || def.platforms.mcp === true;
      if (!api && !mcp) continue;

      const { userId: _userId, ...args } = def.args;
      const path = [module.replace(/(^|\/)internal$/, ""), exportName].filter(Boolean).join("/");
      const destructive = Boolean(def.destructive);
      ops.push({
        path,
        name: path.replaceAll("/", "_"),
        kind: def.kind,
        method: destructive ? "DELETE" : def.kind === "query" ? "GET" : "POST",
        destructive,
        description: def.description?.trim() || path,
        platforms: { api, mcp },
        inputSchema: toJsonSchema(v.object(args as Record<string, GenericValidator>)) as JsonSchema,
        outputSchema: toJsonSchema(def.returns) as JsonSchema,
      });
    }
  }
  return ops.sort((a, b) => a.path.localeCompare(b.path));
}

export function toPlatformContract(ops: readonly PlatformOperation[]): PlatformContract {
  return {
    version: 1,
    operations: ops.map(({ path, name, kind, method, destructive, platforms, inputSchema, outputSchema }) => ({
      path,
      name,
      kind,
      method,
      destructive,
      platforms,
      inputSchema,
      outputSchema,
    })),
  };
}

const isAny = (s: JsonSchema) =>
  s.type === undefined && s.const === undefined && s.enum === undefined && s.anyOf === undefined;
const isObj = (s: JsonSchema) => s.type === "object" && s.properties !== undefined;
const isRec = (s: JsonSchema): s is JsonSchema & { additionalProperties: JsonSchema } =>
  s.type === "object" && !s.properties && typeof s.additionalProperties === "object" && s.additionalProperties !== null;
const literals = (s: JsonSchema) => (s.const !== undefined ? [s.const] : Array.isArray(s.enum) ? s.enum : null);
const eq = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
const flatten = (s: JsonSchema): JsonSchema[] =>
  Array.isArray(s.anyOf) ? s.anyOf.flatMap(flatten) : Array.isArray(s.enum) ? s.enum.map((c) => ({ const: c })) : [s];

function strKind(s: JsonSchema): string {
  if (s.format === "int64") return "int64";
  if (s.contentEncoding === "base64") return "bytes";
  const m = typeof s.description === "string" ? ID_DESC.exec(s.description) : null;
  return m ? `id:${m[1]}` : "string";
}

function matchesPrimitive(val: unknown, s: JsonSchema): boolean {
  if (isAny(s)) return true;
  if (s.type === "null") return val === null;
  if (s.type === "boolean") return typeof val === "boolean";
  if (s.type === "number") return typeof val === "number";
  return s.type === "string" && typeof val === "string" && strKind(s) === "string";
}

function discriminators(s: JsonSchema): Array<[string, unknown]> {
  return isObj(s)
    ? Object.entries(s.properties ?? {})
        .filter(([, prop]) => prop.const !== undefined)
        .map(([k, prop]) => [k, prop.const])
    : [];
}

function fmt(s: JsonSchema): string {
  if (isAny(s)) return "any";
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((x) => JSON.stringify(x)).join(" | ");
  if (Array.isArray(s.anyOf)) return s.anyOf.map(fmt).join(" | ");
  if (s.type === "string") {
    const k = strKind(s);
    return k.startsWith("id:") ? `id("${k.slice(3)}")` : k;
  }
  if (s.type === "array") return `${fmt(s.items ?? {})}[]`;
  if (isRec(s)) return `Record<string, ${fmt(s.additionalProperties)}>`;
  if (isObj(s)) {
    const discs = discriminators(s);
    if (discs.length) return `{ ${discs.map(([k, val]) => `${k}: ${JSON.stringify(val)}`).join(", ")}, ... }`;
    const keys = Object.keys(s.properties ?? {});
    return keys.length ? `{ ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ", ..." : ""} }` : "{}";
  }
  return s.type ?? "unknown";
}

function matchObjectVariant(target: JsonSchema, candidates: readonly JsonSchema[]): { schema: JsonSchema; pathSuffix: string } | null {
  if (!isObj(target)) return null;
  const objs = candidates.filter(isObj);
  if (!objs.length) return null;
  const discs = discriminators(target);
  const pathSuffix = discs.length ? `[${discs.map(([k, val]) => `${k}=${JSON.stringify(val)}`).join(",")}]` : "";
  if (discs.length) {
    for (const cand of objs) {
      const cMap = new Map(discriminators(cand));
      const shared = discs.filter(([k]) => cMap.has(k));
      if (shared.length && shared.every(([k, val]) => eq(cMap.get(k), val))) return { schema: cand, pathSuffix };
    }
  }
  return objs.length === 1 ? { schema: objs[0]!, pathSuffix } : null;
}

type Diff = { path: string; message: string };

function diffSchema(prev: JsonSchema, next: JsonSchema, dir: "in" | "out", path: string): Diff[] {
  const [sub, sup] = dir === "in" ? [prev, next] : [next, prev];
  const label = dir === "in" ? "argument" : "return";
  const order = (a: JsonSchema, b: JsonSchema): [JsonSchema, JsonSchema] => (dir === "in" ? [a, b] : [b, a]);
  const typeDiff = (verb = "changed"): Diff[] => [
    { path, message: `${verb} ${label} type from ${fmt(prev)} to ${fmt(next)}` },
  ];
  const litMsg = (val: unknown) =>
    dir === "in" ? `removed allowed value ${JSON.stringify(val)}` : `added return enum value ${JSON.stringify(val)}`;

  if (isAny(sup)) return [];
  if (isAny(sub)) return typeDiff(dir === "in" ? "narrowed" : "widened");

  if (Array.isArray(sub.anyOf) || (Array.isArray(sup.anyOf) && Array.isArray(sub.enum))) {
    const supMembers = flatten(sup);
    const diffs: Diff[] = [];
    for (const m of flatten(sub)) {
      if (supMembers.some((c) => diffSchema(...order(m, c), dir, path).length === 0)) continue;
      const matched = matchObjectVariant(m, supMembers);
      if (matched) {
        diffs.push(...diffSchema(...order(m, matched.schema), dir, `${path}${matched.pathSuffix}`));
        continue;
      }
      diffs.push({
        path,
        message:
          m.const !== undefined
            ? litMsg(m.const)
            : dir === "in"
              ? `removed union variant ${fmt(m)}`
              : `added return union variant ${fmt(m)}`,
      });
    }
    return diffs;
  }

  if (Array.isArray(sup.anyOf)) {
    const supMembers = flatten(sup);
    if (supMembers.some((c) => diffSchema(...order(sub, c), dir, path).length === 0)) return [];
    const matched = matchObjectVariant(sub, supMembers);
    return matched ? diffSchema(...order(sub, matched.schema), dir, `${path}${matched.pathSuffix}`) : typeDiff();
  }

  const subLits = literals(sub);
  const supLits = literals(sup);
  if (subLits && supLits) {
    return subLits.filter((val) => !supLits.some((c) => eq(val, c))).map((val) => ({ path, message: litMsg(val) }));
  }
  if (subLits) return subLits.every((val) => matchesPrimitive(val, sup)) ? [] : typeDiff();
  if (supLits) return typeDiff(dir === "in" ? "narrowed" : "widened");

  if (prev.type === "string" && next.type === "string") {
    const [a, b] = [strKind(sub), strKind(sup)];
    return a === b || (a.startsWith("id:") && b === "string") ? [] : typeDiff();
  }

  if (prev.type === "array" && next.type === "array") {
    return diffSchema(prev.items ?? {}, next.items ?? {}, dir, `${path}[]`);
  }

  if (isObj(prev) && isObj(next)) {
    const prevProps = prev.properties ?? {};
    const nextProps = next.properties ?? {};
    const prevReq = new Set(prev.required ?? []);
    const nextReq = new Set(next.required ?? []);
    const diffs: Diff[] = [];

    for (const [k, prevProp] of Object.entries(prevProps)) {
      const fp = `${path}.${k}`;
      if (!Object.hasOwn(nextProps, k)) {
        diffs.push({ path: fp, message: `removed ${dir === "in" ? "argument" : "return field"} "${k}"` });
        continue;
      }
      if (dir === "in" && !prevReq.has(k) && nextReq.has(k)) {
        diffs.push({ path: fp, message: `argument "${k}" changed from optional to required` });
      }
      if (dir === "out" && prevReq.has(k) && !nextReq.has(k)) {
        diffs.push({ path: fp, message: `return field "${k}" changed from required to optional` });
      }
      diffs.push(...diffSchema(prevProp, nextProps[k]!, dir, fp));
    }

    if (dir === "in") {
      for (const k of Object.keys(nextProps)) {
        if (!Object.hasOwn(prevProps, k) && nextReq.has(k)) {
          diffs.push({ path: `${path}.${k}`, message: `added required argument "${k}"` });
        }
      }
    }
    return diffs;
  }

  if (isRec(prev) && isRec(next)) {
    return diffSchema(prev.additionalProperties, next.additionalProperties, dir, `${path}[*]`);
  }
  if (isObj(sub) && isRec(sup)) {
    return Object.entries(sub.properties ?? {}).flatMap(([k, prop]) =>
      diffSchema(...order(prop, sup.additionalProperties), dir, `${path}.${k}`),
    );
  }

  return prev.type && prev.type === next.type && prev.type !== "object" ? [] : typeDiff();
}

export function detectBreakingChanges(
  baseline: PlatformContract,
  next: PlatformContract,
  hasCli = false,
): BreakingChange[] {
  const nextByPath = new Map(next.operations.map((op) => [op.path, op]));
  const changes: BreakingChange[] = [];

  for (const prev of baseline.operations) {
    const platforms = [
      ...(prev.platforms.api ? ["api"] : []),
      ...(prev.platforms.mcp ? ["mcp"] : []),
      ...(prev.platforms.api && hasCli ? ["cli"] : []),
    ];
    const add = (path: string, message: string, target = platforms) =>
      changes.push({ operation: prev.path, platforms: target, path, message });

    const curr = nextByPath.get(prev.path);
    if (!curr) {
      add("", `operation removed or unexposed (was on ${platforms.join(", ")})`);
      continue;
    }
    if (prev.platforms.api && !curr.platforms.api) {
      add("", hasCli ? "removed from HTTP API and CLI" : "removed from HTTP API", hasCli ? ["api", "cli"] : ["api"]);
    }
    if (prev.platforms.mcp && !curr.platforms.mcp) {
      add("", "removed from MCP", ["mcp"]);
    }
    if (prev.platforms.api && curr.platforms.api && prev.method !== curr.method) {
      add("", `HTTP method changed from ${prev.method} to ${curr.method}`, hasCli ? ["api", "cli"] : ["api"]);
    }
    if (!prev.destructive && curr.destructive) {
      add("", hasCli ? "marked destructive (now requires `--yes` in CLI)" : "marked destructive");
    }
    if ((prev.kind === "query") !== (curr.kind === "query")) {
      add("", `operation kind changed from ${prev.kind} to ${curr.kind}`);
    }
    for (const d of diffSchema(prev.inputSchema, curr.inputSchema, "in", "input")) add(d.path, d.message);
    for (const d of diffSchema(prev.outputSchema, curr.outputSchema, "out", "output")) add(d.path, d.message);
  }
  return changes;
}

export function formatBreakingReport(changes: readonly BreakingChange[], override: boolean): string {
  const grouped = new Map<string, BreakingChange[]>();
  for (const c of changes) grouped.set(c.operation, [...(grouped.get(c.operation) ?? []), c]);
  const count = `${changes.length} issue${changes.length === 1 ? "" : "s"}`;

  if (override) {
    return [
      `⚠ Overriding ${count} in exposed platform operations (updating packages/backend/platforms.contract.json):`,
      ...changes.map((c) => `  • ${c.operation}: ${c.path ? `${c.path}: ` : ""}${c.message}`),
    ].join("\n");
  }

  const lines = ["", `✖ Breaking changes detected in exposed platform operations (${count}):`, ""];
  for (const [op, items] of grouped) {
    const plats = [...new Set(items.flatMap((i) => i.platforms))].join(", ");
    lines.push(`  • ${op} [${plats}]`);
    for (const i of items) lines.push(`    - ${i.path ? `${i.path}: ` : ""}${i.message}`);
    lines.push("");
  }
  lines.push(
    "Action required:",
    "  1. Prefer a backwards-compatible change (keep existing fields/arguments, add new arguments as optional).",
    "  2. If you are an agent: STOP and evaluate impact or ask the user before overriding.",
    "  3. To override and update packages/backend/platforms.contract.json, re-run with:",
    "     bun run --cwd packages/backend generate:platforms --allow-breaking",
    "     (or ALLOW_BREAKING_CHANGES=1 bun run --cwd packages/backend generate:platforms)",
    "",
  );
  return lines.join("\n");
}
