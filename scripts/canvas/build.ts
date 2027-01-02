import { join } from "node:path";

// Existing sandbox images download this exact URL and run it without node_modules.
const output = join(import.meta.dir, "../disposabl-canvas.ts");
const result = await Bun.build({
  entrypoints: [join(import.meta.dir, "daemon.ts")],
  root: join(import.meta.dir, "../.."),
  target: "bun",
  format: "esm",
  throw: true,
});
// Bun's isolated installs include platform- and path-dependent cache keys.
const bundle = (await result.outputs[0]!.text())
  .replace(/^\/\/ .*node_modules\/@disposabl\/kit\//gm, "// @disposabl/kit/")
  .replace(
    /^#!.*\n/,
    "#!/usr/bin/env bun\n// Generated from scripts/canvas/daemon.ts by bun run build:canvas. Do not edit.\n",
  );
if (process.argv.includes("--check")) {
  if (bundle !== (await Bun.file(output).text()))
    throw new Error("Run bun run build:canvas to refresh the sandbox daemon");
} else {
  await Bun.write(output, bundle);
}
