import { chmodSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = dirname(fileURLToPath(import.meta.url));
const distDir = join(pkgDir, "dist");
const outPath = join(distDir, "index.mjs");
const semverCliMarker = "if (process.argv[1]";

rmSync(distDir, { recursive: true, force: true });

let interceptedSemver = false;

const result = await Bun.build({
  entrypoints: [join(pkgDir, "index.mjs")],
  outdir: distDir,
  naming: "[name].mjs",
  target: "node",
  format: "esm",
  plugins: [
    {
      name: "strip-kit-semver-cli",
      setup(build) {
        build.onLoad(
          { filter: /[/\\]@disposabl[/\\]kit[/\\]scripts[/\\]semver\.mjs$/ },
          ({ path }) => {
            const src = readFileSync(path, "utf8");
            const cliStart = src.indexOf(semverCliMarker);
            const pure = (cliStart === -1 ? src : src.slice(0, cliStart)).replace(
              /^import\s+\{[^}]*\}\s+from\s+"node:(?:child_process|fs|path|url)";\r?\n/gm,
              "",
            );
            if (/\b(?:process\.argv|readFileSync|writeFileSync|execFileSync|spawnSync)\b/.test(pure)) {
              throw new Error(`Failed to strip CLI side effects from ${path}`);
            }
            if (!/\bexport\s+function\s+parseSemver\b/.test(pure) || !/\bexport\s+function\s+compareSemver\b/.test(pure)) {
              throw new Error(`Expected parseSemver and compareSemver exports in ${path}`);
            }
            interceptedSemver = true;
            return { contents: pure, loader: "js" };
          },
        );
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
if (!interceptedSemver) {
  throw new Error("Expected Bun.build plugin to intercept @disposabl/kit/scripts/semver.mjs");
}
if (result.outputs.length !== 1 || result.outputs[0].path !== outPath) {
  throw new Error(`Unexpected Bun.build outputs: ${result.outputs.map((o) => o.path).join(", ")}`);
}

const bundled = readFileSync(outPath, "utf8");
if (/\breadFileSync\d*\(\s*0\b/.test(bundled) || /\bwriteFileSync\d*\(\s*["']package\.json["']/.test(bundled)) {
  throw new Error("Bundled dist/index.mjs unexpectedly contains semver.mjs CLI side effects");
}
chmodSync(outPath, 0o755);
