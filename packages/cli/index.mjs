#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, runCli } from "./commands.mjs";
import { maybeSelfUpdate } from "./update.mjs";

const entryPath = fileURLToPath(import.meta.url);
const pkgDir = dirname(entryPath);
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(pkgDir, "commands.generated.json"), "utf8"));

const argv = process.argv.slice(2);

try {
  const flags = extractGlobalFlags(argv);
  const isMetaOnly =
    flags.version ||
    flags.help ||
    flags.rest[0] === "update" ||
    flags.rest[0] === "help";

  if (!isMetaOnly) {
    const update = await maybeSelfUpdate({
      pkg,
      pkgDir,
      entryPath,
      bin: manifest.bin,
      argv,
      flags,
    });
    if (update.updated) {
      process.exit(update.exitCode ?? 0);
    }
  }

  await runCli({ manifest, pkg, pkgDir, entryPath, argv });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
