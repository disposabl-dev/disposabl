import { text } from "node:stream/consumers";
import {
  convexRpc,
  keysRpc,
  loginBrowser,
  loginPassword,
  logout,
  resolveApiKey,
  resolveCloudOrigin,
  resolveOrigin,
  rotateCliApiKey,
  sessionToken,
} from "./auth.mjs";
import { runDevicesCommand } from "./devices.mjs";
import { runExplicitUpdate } from "./update.mjs";

const output = (result) => console.log(JSON.stringify(result, null, 2));

function toKebab(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
}

export function extractGlobalFlags(argv) {
  let origin;
  let noUpdate = false;
  let help = false;
  let version = false;
  const rest = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === "--origin") {
      if (i + 1 >= argv.length) throw new Error("Option --origin requires a value.");
      origin = argv[++i];
      continue;
    }
    if (arg.startsWith("--origin=")) {
      origin = arg.slice("--origin=".length);
      continue;
    }
    if (arg === "--no-update") {
      noUpdate = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      version = true;
      continue;
    }
    rest.push(arg);
  }
  return { origin, noUpdate, help, version, rest };
}

function buildTree(operations) {
  const root = { children: new Map(), aliases: new Map(), op: null };
  for (const op of operations) {
    let node = root;
    const segments = op.command || op.path.split("/").map(toKebab);
    const aliases = op.aliases || [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!node.children.has(seg)) {
        node.children.set(seg, { name: seg, children: new Map(), aliases: new Map(), op: null });
      }
      const next = node.children.get(seg);
      if (aliases[i] && aliases[i] !== seg) {
        node.aliases.set(aliases[i], seg);
      }
      node = next;
    }
    node.op = op;
  }
  return root;
}

function schemaTypeLabel(schema) {
  if (!schema || typeof schema !== "object") return "json";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.join("|");
  if (schema.type === "array") {
    const itemLabel = schemaTypeLabel(schema.items);
    return `${itemLabel}[]`;
  }
  if (schema.type) return schema.type;
  if (Array.isArray(schema.anyOf)) return "json";
  return "json";
}

function formatRootHelp(manifest, pkg, tree) {
  const bin = manifest.bin;
  const lines = [
    `${manifest.name} CLI (${pkg.version})`,
    "",
    `Usage: ${bin} <command> [options]`,
    "",
    "Built-in commands:",
    "  devices [cmd]          Stream local dev server to Disposabl's 10-device Boat Canvas",
    "  login                  Sign in via browser or --username <name>",
    "  logout                 Revoke the saved CLI session",
    "  whoami                 Show the currently signed-in account",
    "  keys <action>          Manage personal API keys (create, list, revoke)",
    "  update                 Check for and install the latest CLI version",
    "  help [command...]      Show help for a command",
  ];

  if (tree.children.size > 0) {
    lines.push("", "App commands:");
    for (const [name, child] of [...tree.children.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const desc = child.op
        ? child.op.description
        : [...child.children.keys()].sort().join(", ");
      lines.push(`  ${name.padEnd(22)} ${desc}`);
    }
  }

  lines.push(
    "",
    "Global options:",
    "  --origin <url>         Override the API origin URL",
    "  --no-update            Skip automatic update check",
    "  -v, --version          Print CLI version",
    "  -h, --help             Show help",
  );
  return lines.join("\n");
}

function formatGroupHelp(manifest, pathParts, node) {
  const lines = [
    `Usage: ${manifest.bin} ${pathParts.join(" ")} <subcommand> [options]`,
    "",
    "Subcommands:",
  ];
  for (const [name, child] of [...node.children.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const desc = child.op ? child.op.description : [...child.children.keys()].sort().join(", ");
    lines.push(`  ${name.padEnd(26)} ${desc}`);
  }
  return lines.join("\n");
}

function formatOperationHelp(manifest, pathParts, op) {
  const props = op.inputSchema?.properties || {};
  const required = new Set(op.inputSchema?.required || []);
  const lines = [
    `${op.description}`,
    "",
    `Usage: ${manifest.bin} ${pathParts.join(" ")} [options]`,
    `Endpoint: ${op.method} /api/${op.path}`,
  ];

  const entries = Object.entries(props);
  if (entries.length > 0 || op.destructive) {
    lines.push("", "Options:");
    for (const [key, schema] of entries) {
      const flag = `--${toKebab(key)}`;
      const type = schemaTypeLabel(schema);
      const req = required.has(key) ? " (required)" : "";
      const desc = schema?.description ? ` ${schema.description}` : "";
      lines.push(`  ${`${flag} <${type}>`.padEnd(32)}${req}${desc}`.trimEnd());
    }
    if (op.destructive) {
      lines.push(`  ${"--yes".padEnd(32)} Confirm destructive operation (required)`);
    }
  }
  lines.push(
    "",
    "Input options:",
    `  ${"--json <object>".padEnd(32)} Pass JSON arguments directly`,
    `  ${"--input <json|->".padEnd(32)} Pass JSON arguments or '-' to read stdin`,
  );
  return lines.join("\n");
}

function coerceScalar(raw, schema, flagName) {
  if (!schema || typeof schema !== "object") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (schema.const !== undefined) {
    const parsed = typeof schema.const === "string" ? raw : JSON.parse(raw);
    if (parsed !== schema.const) {
      throw new Error(`Invalid value for ${flagName}: expected ${JSON.stringify(schema.const)}.`);
    }
    return parsed;
  }
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(raw)) {
      throw new Error(`Invalid value for ${flagName}: choose from ${schema.enum.join(", ")}.`);
    }
    return raw;
  }
  if (schema.type === "string") return raw;
  if (schema.type === "number" || schema.type === "integer") {
    const num = Number(raw);
    if (!Number.isFinite(num) || raw.trim() === "") {
      throw new Error(`Invalid number for ${flagName}: "${raw}".`);
    }
    if (schema.type === "integer" && !Number.isInteger(num)) {
      throw new Error(`Expected an integer for ${flagName}: "${raw}".`);
    }
    return num;
  }
  if (schema.type === "boolean") {
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    throw new Error(`Invalid boolean for ${flagName}: "${raw}". Use true or false.`);
  }
  if (schema.type === "array") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error(`Invalid JSON array for ${flagName}.`);
      }
      if (!Array.isArray(parsed)) throw new Error(`Expected a JSON array for ${flagName}.`);
      return parsed;
    }
    const itemSchema = schema.items;
    const isPrimitiveItem =
      itemSchema &&
      (itemSchema.type === "string" ||
        itemSchema.type === "number" ||
        itemSchema.type === "integer" ||
        itemSchema.const !== undefined ||
        Array.isArray(itemSchema.enum));
    if (isPrimitiveItem) {
      if (!trimmed) return [];
      return trimmed.split(",").map((item) => coerceScalar(item.trim(), itemSchema, flagName));
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`Expected JSON array for ${flagName}.`);
    }
    if (!Array.isArray(parsed)) throw new Error(`Expected a JSON array for ${flagName}.`);
    return parsed;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Expected valid JSON for ${flagName}.`);
  }
}

async function parseOperationArgs(op, tokens) {
  const props = op.inputSchema?.properties || {};
  const required = op.inputSchema?.required || [];
  const flagToProp = new Map();
  for (const key of Object.keys(props)) {
    flagToProp.set(`--${toKebab(key)}`, key);
    flagToProp.set(`--${key}`, key);
  }

  let baseJson = {};
  const flagValues = {};
  let confirmed = false;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--yes") {
      confirmed = true;
      continue;
    }
    if (token === "--json" || token === "--input") {
      if (i + 1 >= tokens.length) throw new Error(`Option ${token} requires a value.`);
      const raw = tokens[++i];
      const textValue = token === "--input" && raw === "-" ? await text(process.stdin) : raw;
      let parsed;
      try {
        parsed = JSON.parse(textValue);
      } catch {
        throw new Error(`Invalid JSON passed to ${token}.`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Option ${token} expects a JSON object.`);
      }
      baseJson = { ...baseJson, ...parsed };
      continue;
    }
    if (token.startsWith("--json=") || token.startsWith("--input=")) {
      const [opt, ...rest] = token.split("=");
      const raw = rest.join("=");
      const textValue = opt === "--input" && raw === "-" ? await text(process.stdin) : raw;
      let parsed;
      try {
        parsed = JSON.parse(textValue);
      } catch {
        throw new Error(`Invalid JSON passed to ${opt}.`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Option ${opt} expects a JSON object.`);
      }
      baseJson = { ...baseJson, ...parsed };
      continue;
    }

    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument "${token}". Use --help to see options.`);
    }

    if (token.startsWith("--no-")) {
      const positive = `--${token.slice("--no-".length)}`;
      const prop = flagToProp.get(positive);
      if (prop && props[prop]?.type === "boolean") {
        flagValues[prop] = false;
        continue;
      }
    }

    const eq = token.indexOf("=");
    const flagName = eq > 0 ? token.slice(0, eq) : token;
    const prop = flagToProp.get(flagName);
    if (!prop) {
      throw new Error(`Unknown option "${flagName}". Use --help to see available options.`);
    }
    const schema = props[prop];
    if (schema?.type === "boolean") {
      if (eq > 0) {
        flagValues[prop] = coerceScalar(token.slice(eq + 1), schema, flagName);
      } else if (i + 1 < tokens.length && (tokens[i + 1] === "true" || tokens[i + 1] === "false")) {
        flagValues[prop] = tokens[++i] === "true";
      } else {
        flagValues[prop] = true;
      }
      continue;
    }

    let rawValue;
    if (eq > 0) {
      rawValue = token.slice(eq + 1);
    } else {
      if (i + 1 >= tokens.length) throw new Error(`Option ${flagName} requires a value.`);
      rawValue = tokens[++i];
    }

    const coerced = coerceScalar(rawValue, schema, flagName);
    if (schema?.type === "array" && Array.isArray(flagValues[prop])) {
      flagValues[prop] = [...flagValues[prop], ...coerced];
    } else {
      flagValues[prop] = coerced;
    }
  }

  const merged = { ...baseJson, ...flagValues };
  for (const key of required) {
    if (merged[key] === undefined) {
      throw new Error(`Missing required option --${toKebab(key)}.`);
    }
  }
  if (op.destructive && !confirmed) {
    throw new Error(`This operation is destructive. Re-run with --yes to confirm.`);
  }
  return merged;
}

async function callOperation(origin, op, args, authOpts, timeoutMs = 60_000) {
  let { apiKey, managed } = await resolveApiKey(origin, authOpts);

  async function send(token) {
    const endpoint = new URL(`/api/${op.path}`, origin);
    const headers = { Authorization: `Bearer ${token}` };
    const init = {
      method: op.method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (op.method === "GET") {
      if (Object.keys(args).length > 0) {
        endpoint.searchParams.set("args", JSON.stringify(args));
      }
    } else {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(args);
    }
    const response = await fetch(endpoint, init);
    const body = await response.json().catch(() => undefined);
    return { response, body };
  }

  let { response, body } = await send(apiKey);
  if (response.status === 403 && body?.error === "Insufficient scope" && managed) {
    apiKey = await rotateCliApiKey(origin, authOpts);
    ({ response, body } = await send(apiKey));
  }
  if (response.status === 401 && managed) {
    throw new Error(`Session is no longer valid. Run \`${authOpts.bin} login\`.`);
  }
  if (!response.ok || body === undefined) {
    const message =
      typeof body?.error === "string"
        ? body.error
        : `Request to /api/${op.path} failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return body;
}

function parseSimpleFlags(tokens, allowed) {
  const result = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    const spec = allowed[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") {
      result[name] = eq > 0 ? token.slice(eq + 1) !== "false" : true;
    } else {
      if (eq > 0) {
        result[name] = token.slice(eq + 1);
      } else {
        if (i + 1 >= tokens.length) throw new Error(`Option ${name} requires a value.`);
        result[name] = tokens[++i];
      }
    }
  }
  return result;
}

export async function runCli({ manifest, pkg, pkgDir, entryPath, argv, env = process.env }) {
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

  if (version) {
    console.log(pkg.version);
    return;
  }

  if (!rest.length || (rest[0] === "help" && rest.length === 1)) {
    console.log(formatRootHelp(manifest, pkg, tree));
    return;
  }

  const tokens = rest[0] === "help" ? rest.slice(1) : rest;
  const showHelp = help || rest[0] === "help";
  const [first, ...tail] = tokens;

  if (first === "devices") {
    const origin = getOrigin();
    const authOpts = getAuthOpts(origin);
    await runDevicesCommand({
      bin: manifest.bin,
      tail,
      showHelp,
      apiOrigin: origin,
      callDevicesApi: (path, args, timeoutMs = 180_000) =>
        callOperation(origin, { path, method: "POST" }, args, authOpts, timeoutMs),
    });
    return;
  }

  if (first === "login") {
    if (showHelp) {
      console.log(
        [
          `Usage: ${manifest.bin} login [--username <name>] [--no-browser]`,
          "",
          "Sign in via your browser (default) or with --username and a password.",
        ].join("\n"),
      );
      return;
    }
    const opts = parseSimpleFlags(tail, {
      "--username": "string",
      "--no-browser": "boolean",
    });
    const origin = getOrigin();
    const authOpts = getAuthOpts(origin);
    if (opts["--username"]) {
      output(await loginPassword(origin, opts["--username"], authOpts));
    } else {
      output(await loginBrowser(origin, { ...authOpts, openBrowser: !opts["--no-browser"] }));
    }
    return;
  }

  if (first === "logout") {
    if (showHelp) {
      console.log(`Usage: ${manifest.bin} logout\n\nRevoke the saved CLI session and API key.`);
      return;
    }
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    const origin = getOrigin();
    output(await logout(origin, getAuthOpts(origin)));
    return;
  }

  if (first === "whoami") {
    if (showHelp) {
      console.log(`Usage: ${manifest.bin} whoami\n\nDisplay the currently authenticated account.`);
      return;
    }
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    const origin = getOrigin();
    const authOpts = getAuthOpts(origin);
    const usersMe = (manifest.operations || []).find((op) => op.path === "users/me");
    if (usersMe) {
      output(await callOperation(origin, usersMe, {}, authOpts));
    } else {
      const token = await sessionToken(origin, authOpts);
      output(await convexRpc(origin, "query", "auth:account", {}, token, authOpts.cloudOrigin));
    }
    return;
  }

  if (first === "keys") {
    if (showHelp || !tail.length) {
      console.log(
        [
          `Usage: ${manifest.bin} keys <create|list|revoke> [options]`,
          "",
          "Subcommands:",
          "  create --name <name> [--scopes <csv>]   Create a personal API key",
          "  list                                    List personal API keys",
          "  revoke --id <id>                        Revoke a personal API key",
        ].join("\n"),
      );
      return;
    }
    const [sub, ...subArgs] = tail;
    const origin = getOrigin();
    const authOpts = getAuthOpts(origin);
    if (sub === "create") {
      const opts = parseSimpleFlags(subArgs, { "--name": "string", "--scopes": "string" });
      if (!opts["--name"]) throw new Error("Missing required option --name.");
      const args = { name: opts["--name"] };
      if (opts["--scopes"]) {
        args.scopes = opts["--scopes"]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
      output(await keysRpc(origin, "action", "createApiKey", args, authOpts));
      return;
    }
    if (sub === "list") {
      if (subArgs.length) throw new Error(`Unexpected argument "${subArgs[0]}".`);
      const grants = await keysRpc(origin, "query", "listConnections", {}, authOpts);
      output(grants.filter((grant) => grant.kind === "apiKey"));
      return;
    }
    if (sub === "revoke") {
      const opts = parseSimpleFlags(subArgs, { "--id": "string" });
      if (!opts["--id"]) throw new Error("Missing required option --id.");
      output(await keysRpc(origin, "mutation", "revokeConnection", { id: opts["--id"] }, authOpts));
      return;
    }
    throw new Error(`Unknown keys subcommand "${sub}". Choose create, list or revoke.`);
  }

  if (first === "update") {
    if (showHelp) {
      console.log(`Usage: ${manifest.bin} update\n\nCheck for and install the latest CLI version.`);
      return;
    }
    if (tail.length) throw new Error(`Unexpected argument "${tail[0]}".`);
    output(await runExplicitUpdate({ pkg, pkgDir, entryPath, env }));
    return;
  }

  let node = tree;
  const matchedPath = [];
  let index = 0;
  while (index < tokens.length && !tokens[index].startsWith("-")) {
    const token = tokens[index];
    const resolved = node.children.has(token) ? token : node.aliases.get(token);
    if (!resolved) break;
    node = node.children.get(resolved);
    matchedPath.push(resolved);
    index++;
  }

  if (matchedPath.length === 0) {
    throw new Error(`Unknown command "${first}". Run \`${manifest.bin} --help\` for available commands.`);
  }

  const remaining = tokens.slice(index);

  if (showHelp) {
    if (node.op) {
      console.log(formatOperationHelp(manifest, matchedPath, node.op));
    } else {
      console.log(formatGroupHelp(manifest, matchedPath, node));
    }
    return;
  }

  if (!node.op) {
    if (remaining.length > 0 && !remaining[0].startsWith("-")) {
      throw new Error(
        `Unknown subcommand "${remaining[0]}" for "${matchedPath.join(" ")}". Run \`${manifest.bin} ${matchedPath.join(" ")} --help\`.`,
      );
    }
    console.log(formatGroupHelp(manifest, matchedPath, node));
    return;
  }

  const args = await parseOperationArgs(node.op, remaining);
  const origin = getOrigin();
  output(await callOperation(origin, node.op, args, getAuthOpts(origin)));
}
