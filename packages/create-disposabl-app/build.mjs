import { readFileSync, writeFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const write = (path, data) => writeFileSync(new URL(path, import.meta.url), JSON.stringify(data));

// Only these reviewed files go into npm and the Convex provisioning action.
const skill = read("../skills/disposabl/SKILL.md");
const patch = "patches/@convex-dev+static-hosting+0.2.2.patch";
write("assets.json", {
  [patch]: read("../backend/" + patch),
  ".agents/skills/disposabl/SKILL.md": skill,
  ".claude/skills/disposabl/SKILL.md": skill,
});

const files = [
  "scripts/patch-native.mjs",
  "convex/auth.ts", "convex/auth.config.ts", "convex/users.ts", "convex/schema.ts",
  "convex/billing.ts", "convex/profile/internal.ts", "components/Account.tsx",
  "components/Checkout.tsx", "components/ApiKeys.tsx", "components/Session.tsx",
];
const templates = Object.fromEntries(files.map(path => [path, read("template/" + path)]));
// Reuse the same authenticated registry as Disposabl, relative to a single app.
for (const file of ["functions.ts", "http.ts", "platforms.ts"]) {
  templates["lib/server/" + file] = read("../disposabl-kit/server/" + file)
    .replaceAll("../../backend/", "../../")
    .replace("../../../disposabl.json", "../../disposabl.json")
    .replace("../../platforms.generated", "../../platforms");
}
write("templates.json", templates);
