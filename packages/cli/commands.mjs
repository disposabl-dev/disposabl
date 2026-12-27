import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { convexRpc, keysRpc, loginBrowser, loginPassword, logout, resolveApiKey, resolveCloudOrigin, resolveOrigin, rotateCliApiKey, sessionToken } from "./auth.mjs";
import { runAuthSetupCommand } from "./auth-setup.mjs";
import { runCanvasCommand } from "./canvas.mjs";
import { runNotificationsCommand } from "./notifications.mjs";
import { runExplicitUpdate } from "./update.mjs";

const output = (result) => console.log(JSON.stringify(result, null, 2));
const toKebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").toLowerCase();
export const WHOAMI_OPERATION_PATHS = ["users/profile", "users/me"];

export function findWhoamiOperation(operations) {
  const list = Array.isArray(operations) ? operations : [];
  for (const path of WHOAMI_OPERATION_PATHS) {
    const match = list.find((op) => op?.path === path);
    if (match) return match;
  }
  return undefined;
}

export function normalizeManifest(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Invalid platforms manifest.");
  const operations = (raw.operations || []).filter((op) => !op.platforms || op.platforms.api !== false);
  if (!("app" in raw) && !("cli" in raw)) return { ...raw, operations };
  const name = raw.cli?.name || raw.app?.name || "App";
  const bin = raw.cli?.bin || raw.app?.scheme || "app";
  const scheme = raw.cli?.scheme || raw.app?.scheme || bin;
  return {
    name,
    bin,
    scheme,
    ...(raw.cli?.defaultOrigin ? { defaultOrigin: raw.cli.defaultOrigin } : {}),
    ...(raw.cli?.defaultCloudOrigin ? { defaultCloudOrigin: raw.cli.defaultCloudOrigin } : {}),
    operations,
  };
}

export function resolveManifestPath(pkgDir) {
  for (const candidate of [
    join(pkgDir, "../backend/platforms.generated.json"),
    join(pkgDir, "platforms.generated.json"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("Missing platforms.generated.json. Run `bun run --cwd packages/backend generate:platforms`.");
}

export function loadManifest(pkgDir) {
  return normalizeManifest(JSON.parse(readFileSync(resolveManifestPath(pkgDir), "utf8")));
}

export function extractGlobalFlags(argv) {
  let origin, noUpdate = false, help = false, version = false;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { rest.push(...argv.slice(i)); break; }
    if (arg === "--origin") {
      if (i + 1 >= argv.length) throw new Error("Option --origin requires a value.");
      origin = argv[++i];
    } else if (arg.startsWith("--origin=")) origin = arg.slice(9);
    else if (arg === "--no-update") noUpdate = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else if ((arg === "--version" || arg === "-v") && rest.length === 0) version = true;
    else rest.push(arg);
  }
  return { origin, noUpdate, help, version, rest };
}

function buildTree(operations) {
  const root = { children: new Map(), aliases: new Map(), op: null };
  for (const op of operations) {
    if (op.platforms && op.platforms.api === false) continue;
    let node = root;
    const rawSegments = op.path.split("/");
    const segments = op.command || rawSegments.map(toKebab);
    const aliases = op.aliases || rawSegments.map((seg, i) => (seg === segments[i] ? "" : seg));
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!node.children.has(seg)) node.children.set(seg, { name: seg, children: new Map(), aliases: new Map(), op: null });
      if (aliases[i] && aliases[i] !== seg) node.aliases.set(aliases[i], seg);
      node = node.children.get(seg);
    }
    node.op = op;
  }
  return root;
}

const isStringUnion = (s) => {
  const branches = Array.isArray(s?.anyOf) ? s.anyOf : Array.isArray(s?.oneOf) ? s.oneOf : null;
  return Boolean(branches?.length && branches.every((b) => b && b.type === "string"));
};

const schemaTypeLabel = (s) =>
  !s || typeof s !== "object" ? "json"
    : s.const !== undefined ? JSON.stringify(s.const)
    : Array.isArray(s.enum) ? s.enum.join("|")
    : isStringUnion(s) ? "string"
    : s.type === "array" ? `${schemaTypeLabel(s.items)}[]`
    : s.type || "json";

const BUILTIN_COMMANDS = new Set(["auth", "canvas", "notifications", "login", "logout", "whoami", "keys", "update", "help"]);

function listChildren(node, pad, exclude = null) {
  return [...node.children.entries()]
    .filter(([name]) => !exclude?.has(name))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, child]) => `  ${name.padEnd(pad)} ${child.op ? child.op.description : [...child.children.keys()].sort().join(", ")}`);
}

function formatRootHelp(manifest, pkg, tree) {
  const appCommands = listChildren(tree, 22, BUILTIN_COMMANDS);
  return [
    `${manifest.name} CLI (${pkg.version})`, "", `Usage: ${manifest.bin} <command> [options]`, "",
    "Built-in commands:",
    "  auth [cmd]             Configure account-level & per-app Sign in with Apple / Google",
    "  canvas [cmd]           Manage Disposabl's 10-device cloud Canvas and drive simulators",
    "  notifications [cmd]    Check status, connect providers, and enable app push notifications",
    "  login                  Sign in via browser or --username <name>",
    "  logout                 Revoke the saved CLI session",
    "  whoami                 Show the currently signed-in account",
    "  keys <action>          Manage personal API keys (create, list, revoke)",
    "  update                 Check for and install the latest CLI version",
    "  help [command...]      Show help for a command",
    ...(appCommands.length ? ["", "App commands:", ...appCommands] : []),
    "", "Global options:",
    "  --origin <url>         Override the API origin URL",
    "  --no-update            Skip automatic update check",
    "  -v, --version          Print CLI version",
    "  -h, --help             Show help",
  ].join("\n");
}

const formatGroupHelp = (manifest, pathParts, node) =>
  [`Usage: ${manifest.bin} ${pathParts.join(" ")} <subcommand> [options]`, "", "Subcommands:", ...listChildren(node, 26)].join("\n");

function formatOperationHelp(manifest, pathParts, op) {
  const props = op.inputSchema?.properties || {};
  const required = new Set(op.inputSchema?.required || []);
  const entries = Object.entries(props);
  return [
    op.description, "", `Usage: ${manifest.bin} ${pathParts.join(" ")} [options]`, `Endpoint: ${op.method} /api/${op.path}`,
    ...(entries.length || op.destructive ? [
      "", "Options:",
      ...entries.map(([k, s]) => `  ${`--${toKebab(k)} <${schemaTypeLabel(s)}>`.padEnd(32)}${required.has(k) ? " (required)" : ""}${s?.description ? ` ${s.description}` : ""}`.trimEnd()),
      ...(op.destructive ? [`  ${"--yes".padEnd(32)} Confirm destructive operation (required)`] : []),
    ] : []),
    "", "Input options:",
    `  ${"--json <object>".padEnd(32)} Pass JSON arguments directly`,
    `  ${"--input <json|->".padEnd(32)} Pass JSON arguments or '-' to read stdin`,
  ].join("\n");
}

function coerceScalar(raw, schema, flag) {
  if (!schema || typeof schema !== "object") { try { return JSON.parse(raw); } catch { return raw; } }
  if (schema.const !== undefined) {
    const v = typeof schema.const === "string" ? raw : JSON.parse(raw);
    if (v !== schema.const) throw new Error(`Invalid value for ${flag}: expected ${JSON.stringify(schema.const)}.`);
    return v;
  }
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(raw)) throw new Error(`Invalid value for ${flag}: choose from ${schema.enum.join(", ")}.`);
    return raw;
  }
  if (schema.type === "string" || isStringUnion(schema)) return raw;
  if (schema.type === "number" || schema.type === "integer") {
    const n = Number(raw);
    if (!Number.isFinite(n) || !raw.trim()) throw new Error(`Invalid number for ${flag}: "${raw}".`);
    if (schema.type === "integer" && !Number.isInteger(n)) throw new Error(`Expected an integer for ${flag}: "${raw}".`);
    return n;
  }
  if (schema.type === "boolean") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    throw new Error(`Invalid boolean for ${flag}: "${raw}". Use true or false.`);
  }
  if (schema.type === "array") {
    const trimmed = raw.trim();
    const item = schema.items;
    const isPrim = item && (["string", "number", "integer"].includes(item.type) || item.const !== undefined || Array.isArray(item.enum));
    if (!trimmed.startsWith("[") && isPrim) return trimmed ? trimmed.split(",").map((v) => coerceScalar(v.trim(), item, flag)) : [];
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { throw new Error(`Invalid JSON array for ${flag}.`); }
    if (!Array.isArray(parsed)) throw new Error(`Expected a JSON array for ${flag}.`);
    return parsed;
  }
  try { return JSON.parse(raw); } catch { throw new Error(`Expected valid JSON for ${flag}.`); }
}

async function parseJsonObject(opt, raw) {
  const src = opt === "--input" && raw === "-" ? await text(process.stdin) : raw;
  let parsed;
  try { parsed = JSON.parse(src); } catch { throw new Error(`Invalid JSON passed to ${opt}.`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`Option ${opt} expects a JSON object.`);
  return parsed;
}

async function parseOperationArgs(op, tokens) {
  const props = op.inputSchema?.properties || {};
  const flagToProp = new Map(Object.keys(props).flatMap((k) => [[`--${toKebab(k)}`, k], [`--${k}`, k]]));
  let baseJson = {}, confirmed = false;
  const flagValues = {};

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--yes") { confirmed = true; continue; }
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    if (name === "--json" || name === "--input") {
      const raw = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (raw === undefined) throw new Error(`Option ${name} requires a value.`);
      baseJson = { ...baseJson, ...(await parseJsonObject(name, raw)) };
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`Unexpected argument "${token}". Use --help to see options.`);
    if (token.startsWith("--no-")) {
      const prop = flagToProp.get(`--${token.slice(5)}`);
      if (prop && props[prop]?.type === "boolean") { flagValues[prop] = false; continue; }
    }
    const prop = flagToProp.get(name);
    if (!prop) throw new Error(`Unknown option "${name}". Use --help to see available options.`);
    const schema = props[prop];
    if (schema?.type === "boolean") {
      flagValues[prop] = eq > 0 ? coerceScalar(token.slice(eq + 1), schema, name)
        : (tokens[i + 1] === "true" || tokens[i + 1] === "false") ? tokens[++i] === "true" : true;
      continue;
    }
    const rawValue = eq > 0 ? token.slice(eq + 1) : tokens[++i];
    if (rawValue === undefined) throw new Error(`Option ${name} requires a value.`);
    const coerced = coerceScalar(rawValue, schema, name);
    flagValues[prop] = schema?.type === "array" && Array.isArray(flagValues[prop]) ? [...flagValues[prop], ...coerced] : coerced;
  }

  const merged = { ...baseJson, ...flagValues };
  for (const key of op.inputSchema?.required || []) {
    if (merged[key] === undefined) throw new Error(`Missing required option --${toKebab(key)}.`);
  }
  if (op.destructive && !confirmed) throw new Error("This operation is destructive. Re-run with --yes to confirm.");
  return merged;
}

async function callOperation(origin, op, args, authOpts, timeoutMs = 60_000) {
  let { apiKey, managed } = await resolveApiKey(origin, authOpts);
  async function send(token) {
    const endpoint = new URL(`/api/${op.path}`, origin);
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method: op.method, headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) };
    if (op.method === "GET") { if (Object.keys(args).length) endpoint.searchParams.set("args", JSON.stringify(args)); }
    else { headers["Content-Type"] = "application/json"; init.body = JSON.stringify(args); }
    const response = await fetch(endpoint, init);
    return { response, body: await response.json().catch(() => undefined) };
  }
  let { response, body } = await send(apiKey);
  if (managed && (response.status === 401 || (response.status === 403 && body?.error === "Insufficient scope"))) {
    try {
      apiKey = await rotateCliApiKey(origin, authOpts);
    } catch (err) {
      if (response.status === 401) throw new Error(`Session is no longer valid. Run \`${authOpts.bin} login\`.`, { cause: err });
      throw err;
    }
    ({ response, body } = await send(apiKey));
  }
  if (response.status === 401 && managed) throw new Error(`Session is no longer valid. Run \`${authOpts.bin} login\`.`);
  if (!response.ok || body === undefined) throw new Error(typeof body?.error === "string" ? body.error : `Request to /api/${op.path} failed (HTTP ${response.status}).`);
  return body;
}

function parseSimpleFlags(tokens, allowed) {
  const result = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], eq = token.indexOf("="), name = eq > 0 ? token.slice(0, eq) : token;
    const spec = allowed[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") result[name] = eq > 0 ? token.slice(eq + 1) !== "false" : true;
    else {
      const val = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (val === undefined) throw new Error(`Option ${name} requires a value.`);
      result[name] = val;
    }
  }
  return result;
}

export async function runCli({ manifest: rawManifest, pkg, pkgDir, entryPath, argv, env = process.env }) {
  const manifest = normalizeManifest(rawManifest);
  const { origin: flagOrigin, help, version, rest } = extractGlobalFlags(argv);
  const tree = buildTree(manifest.operations || []);
  const getOrigin = () => resolveOrigin({ flagOrigin, manifest, pkg, pkgDir, env });
  const getAuthOpts = (origin) => ({
    scheme: manifest.scheme,
    bin: manifest.bin,
    name: manifest.name,
    env,
    cloudOrigin: resolveCloudOrigin({ origin, manifest, pkg, pkgDir, env }),
  });

  if (version) return console.log(pkg.version);
  if (!rest.length || (rest[0] === "help" && rest.length === 1)) return console.log(formatRootHelp(manifest, pkg, tree));

  const tokens = rest[0] === "help" ? rest.slice(1) : rest;
  const showHelp = help || rest[0] === "help";
  const [first, ...tail] = tokens;

  if (first === "auth") {
    const origin = getOrigin(), authOpts = getAuthOpts(origin);
    return runAuthSetupCommand({
      bin: manifest.bin,
      tail,
      showHelp,
      callApi: (path, method, args, timeoutMs = 150_000) => callOperation(origin, { path, method }, args, authOpts, timeoutMs),
      output,
    });
  }
  if (first === "canvas") {
    const origin = getOrigin(), authOpts = getAuthOpts(origin);
    return runCanvasCommand({
      bin: manifest.bin,
      tail,
      showHelp,
      callCanvasApi: (path, args, timeoutMs = 180_000) => callOperation(origin, { path, method: "POST" }, args, authOpts, timeoutMs),
    });
  }
  if (first === "notifications") {
    const origin = getOrigin(), authOpts = getAuthOpts(origin);
    return runNotificationsCommand({
      bin: manifest.bin,
      tail,
      showHelp,
      callApi: (path, method, args, timeoutMs = 150_000) => callOperation(origin, { path, method }, args, authOpts, timeoutMs),
      output,
    });
  }
  if (first === "login") {
    if (showHelp) return console.log(`Usage: ${manifest.bin} login [--email <email>] [--no-browser]\n\nSign in via your browser (default) or with --email and a password.`);
    const opts = parseSimpleFlags(tail, { "--email": "string", "--username": "string", "--no-browser": "boolean" });
    const email = opts["--email"] || opts["--username"];
    const origin = getOrigin(), authOpts = getAuthOpts(origin);
    return output(email ? await loginPassword(origin, email, authOpts) : await loginBrowser(origin, { ...authOpts, openBrowser: !opts["--no-browser"] }));
  }
  if (first === "logout") {
    if (showHelp) return console.log(`Usage: ${manifest.bin} logout\n\nRevoke the saved CLI session and API key.`);
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    const origin = getOrigin();
    return output(await logout(origin, getAuthOpts(origin)));
  }
  if (first === "whoami") {
    if (showHelp) return console.log(`Usage: ${manifest.bin} whoami\n\nDisplay the currently authenticated account.`);
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    const origin = getOrigin(), authOpts = getAuthOpts(origin);
    const usersMe = findWhoamiOperation(manifest.operations);
    return output(usersMe ? await callOperation(origin, usersMe, {}, authOpts) : await convexRpc(origin, "query", "auth:account", {}, await sessionToken(origin, authOpts), authOpts.cloudOrigin));
  }
  if (first === "keys") {
    if (showHelp || !tail.length) {
      return console.log(`Usage: ${manifest.bin} keys <create|list|revoke> [options]\n\nSubcommands:\n  create --name <name> [--scopes <csv>]   Create a personal API key\n  list                                    List personal API keys\n  revoke --id <id>                        Revoke a personal API key`);
    }
    const [sub, ...subArgs] = tail, origin = getOrigin(), authOpts = getAuthOpts(origin);
    if (sub === "create") {
      const opts = parseSimpleFlags(subArgs, { "--name": "string", "--scopes": "string" });
      if (!opts["--name"]) throw new Error("Missing required option --name.");
      const args = { name: opts["--name"], ...(opts["--scopes"] && { scopes: opts["--scopes"].split(",").map((s) => s.trim()).filter(Boolean) }) };
      return output(await keysRpc(origin, "action", "createApiKey", args, authOpts));
    }
    if (sub === "list") {
      if (subArgs.length) throw new Error(`Unexpected argument "${subArgs[0]}".`);
      return output((await keysRpc(origin, "query", "listConnections", {}, authOpts)).filter((g) => g.kind === "apiKey"));
    }
    if (sub === "revoke") {
      const opts = parseSimpleFlags(subArgs, { "--id": "string" });
      if (!opts["--id"]) throw new Error("Missing required option --id.");
      return output(await keysRpc(origin, "mutation", "revokeConnection", { id: opts["--id"] }, authOpts));
    }
    throw new Error(`Unknown keys subcommand "${sub}". Choose create, list or revoke.`);
  }
  if (first === "update") {
    if (showHelp) return console.log(`Usage: ${manifest.bin} update\n\nCheck for and install the latest CLI version.`);
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    return output(await runExplicitUpdate({ pkg, pkgDir, entryPath, env }));
  }

  let node = tree, index = 0;
  const matchedPath = [];
  while (index < tokens.length && !tokens[index].startsWith("-")) {
    const resolved = node.children.has(tokens[index]) ? tokens[index] : node.aliases.get(tokens[index]);
    if (!resolved) break;
    node = node.children.get(resolved);
    matchedPath.push(resolved);
    index++;
  }
  if (!matchedPath.length) throw new Error(`Unknown command "${first}". Run \`${manifest.bin} --help\` for available commands.`);

  const remaining = tokens.slice(index);
  if (showHelp) return console.log(node.op ? formatOperationHelp(manifest, matchedPath, node.op) : formatGroupHelp(manifest, matchedPath, node));
  if (!node.op) {
    if (remaining.length && !remaining[0].startsWith("-")) throw new Error(`Unknown subcommand "${remaining[0]}" for "${matchedPath.join(" ")}". Run \`${manifest.bin} ${matchedPath.join(" ")} --help\`.`);
    return console.log(formatGroupHelp(manifest, matchedPath, node));
  }
  const origin = getOrigin();
  output(await callOperation(origin, node.op, await parseOperationArgs(node.op, remaining), getAuthOpts(origin)));
}
