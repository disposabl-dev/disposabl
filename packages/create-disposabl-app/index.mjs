#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { choices, defaults } from "./options.mjs";
import { createStarter } from "./starter.mjs";
import { deployScript, deployWorkflow } from "./deploy.mjs";
import assets from "./assets.json" with { type: "json" };

const help = `Usage: create-disposabl-app [app-name] [options]

Create a local One and Convex app. Web is always included.
API, MCP and payments require authentication and enable it automatically.

  --platforms <list>   ${choices.platforms.join(", ")} (default web)
  --features <list>    ${choices.features.join(", ")} (default authentication, none to disable)
  -y, --yes            Accept defaults for unspecified options
  --no-install         Write files without running bun install
  --skip-setup         Alias for --no-install
  -V, --version        Print the generator version
  -h, --help           Show this help`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "V" },
      yes: { type: "boolean", short: "y" }, "no-install": { type: "boolean" },
      "skip-setup": { type: "boolean" }, platforms: { type: "string" }, features: { type: "string" },
    },
  });
  if (values.help) return console.log(help);
  if (values.version) return console.log(JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version);
  if (positionals.length > 1) throw new Error(help);

  const prompt = !values.yes && process.stdin.isTTY && process.stdout.isTTY
    ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const options = {};
  let name;
  try {
    name = positionals[0] ?? (await prompt?.question("App name: "))?.trim();
    if (!name || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      throw new Error("Use an app name of up to 64 lowercase letters, digits and hyphens.");
    }
    for (const kind of ["platforms", "features"]) {
      let raw = values[kind];
      if (raw === undefined && prompt) {
        const list = choices[kind].join(", ");
        raw = (await prompt.question(`Choose ${kind} (${list} or none) [${defaults[kind]}]: `)).trim() || undefined;
      }
      if (raw !== undefined) options[kind] = ["", "none"].includes(raw.trim()) ? [] : raw.split(",").map(v => v.trim());
    }
  } finally {
    prompt?.close();
  }

  const files = {
    ...createStarter({ name, slug: name, ...options }), ...assets,
    ".github/workflows/deploy.yml": deployWorkflow("main"),
    "scripts/deploy.sh": deployScript,
  };
  mkdirSync(name);
  for (const [path, text] of Object.entries(files)) {
    const file = join(name, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { flag: "wx" });
  }

  const install = !values["no-install"] && !values["skip-setup"];
  if (install && spawnSync("bun", ["install"], { cwd: name, stdio: "inherit" }).status !== 0) {
    throw new Error(`Files saved. Install Bun and retry with cd ${name} && bun install.`);
  }
  const { platforms, features } = JSON.parse(files["disposabl.json"]);
  console.log(`Created ${name} with ${platforms.join(", ")} and ${features.join(", ") || "no optional features"}.`);
  console.log(`  cd ${name}\n${install ? "" : "  bun install\n"}  bun run dev`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
