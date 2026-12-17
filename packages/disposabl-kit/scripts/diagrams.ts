import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  drawLinkedDiagram,
  drawStateDiagram,
  explainTransitions,
  listMissingDescriptions,
  type Manifest,
} from "@convex-dev/state-machines";

const backend = process.cwd();
const check = process.argv.includes("--check");
const machinesPath = join(backend, "convex", "machines.ts");
const outputPath = join(backend, "docs", "diagrams.md");

const mod = (await import(pathToFileURL(machinesPath).href)) as {
  machines?: { manifests?: Manifest[] };
};
const manifests = mod.machines?.manifests;
if (!Array.isArray(manifests)) {
  throw new Error(`Expected ${machinesPath} to export \`machines\` from defineMachines().`);
}

const missing = listMissingDescriptions(manifests);
if (missing.length > 0) {
  console.error("Missing state machine descriptions:");
  for (const item of missing) console.error(`  - ${item}`);
  process.exit(1);
}

const sections: string[] = [
  "# State Machine Diagrams",
  "",
  "Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.",
  "",
];

if (manifests.length > 1) {
  sections.push("## Overview", "", "```mermaid", drawLinkedDiagram(manifests).trimEnd(), "```", "");
}

for (const manifest of manifests) {
  sections.push(`## ${manifest.name}`, "");
  if (manifest.description) sections.push(manifest.description, "");
  sections.push(
    "```mermaid",
    drawStateDiagram(manifest, manifests).trimEnd(),
    "```",
    "",
    explainTransitions(manifest).trimEnd(),
    "",
  );
}

const rendered = sections.join("\n").trimEnd() + "\n";

if (check) {
  let current = "";
  try {
    current = readFileSync(outputPath, "utf8");
  } catch {
    console.error(`Missing ${outputPath}. Run \`bun run diagrams\` in packages/backend.`);
    process.exit(1);
  }
  if (current !== rendered) {
    console.error(`${outputPath} is out of date. Run \`bun run diagrams\` in packages/backend.`);
    process.exit(1);
  }
  console.log(`State machine diagrams up to date (${manifests.length} machine${manifests.length === 1 ? "" : "s"}).`);
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, rendered);
  console.log(`Wrote ${outputPath} (${manifests.length} machine${manifests.length === 1 ? "" : "s"}).`);
}
