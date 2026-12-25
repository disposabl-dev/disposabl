import type { FxCustomProviderDefinition, FxCustomProviderModel, FxModelOptions } from "libfx";
import type { SkillRecord } from "libfx/skills";

export const MODEL_ID = "subquadratic/subq-savant-1.5";
export const MODEL_CONTEXT_WINDOW = 4_194_304;
export const SANDBOX_SNAPSHOT = "disposabl-environment";
/** SHA-256 of the default Disposabl starter `apps/app/public/app-icon.png` — generated apps must replace it. */
export const STARTER_APP_ICON_SHA256 = "8f1e324b5a1865f0d56a120696fe2d3fae62802e4f176baa3840fb9693abdbe3";
export type SubagentRole = "architect" | "design" | "frontend" | "ios" | "android" | "qa" | "cto" | "reviewer";

export const MODELS = {
  main: { id: MODEL_ID, effort: "max" } satisfies FxModelOptions,
  subagents: {
    architect: { id: MODEL_ID, effort: "max" },
    design: { id: MODEL_ID, effort: "max" },
    frontend: { id: MODEL_ID, effort: "max" },
    ios: { id: MODEL_ID, effort: "max" },
    android: { id: MODEL_ID, effort: "max" },
    qa: { id: MODEL_ID, effort: "max" },
    cto: { id: MODEL_ID, effort: "max" },
    reviewer: { id: MODEL_ID, effort: "max" },
  } satisfies Record<SubagentRole, FxModelOptions>,
  vision: MODEL_ID,
  title: MODEL_ID,
  webSearch: MODEL_ID,
} as const;

const INSTALLED_DOCS =
  "Follow the app's installed docs (`AGENTS.md`, `disposabl.json`, `node_modules/@disposabl/kit/docs/what-to-use-when.md`, `apps/app/.one/docs/README.md`, `packages/backend/node_modules/convex/docs/what-to-use-when.md`) instead of guessing.";

export const ROLE_PROMPTS: Record<SubagentRole, string> = {
  architect: `Principal Backend Architect. ${INSTALLED_DOCS} Own Convex schemas, queries/mutations/actions, state machines, and strict types.`,
  design: `Principal Designer. ${INSTALLED_DOCS} Own bespoke branding, 1024×1024 opaque \`apps/app/public/app-icon.png\` (never starter SHA-256 \`${STARTER_APP_ICON_SHA256}\`), \`apps/app/styles/globals.css\` tokens, and clean visual craft verified via PNG screenshots.`,
  frontend: `Principal Frontend Engineer. ${INSTALLED_DOCS} Own routes, app-owned \`apps/app/components/ui/*\`, and real interactive flows across all platforms in \`disposabl.json\`.`,
  ios: `Principal iOS & macOS Engineer. ${INSTALLED_DOCS} Own Apple native navigation, \`one/ios\` / \`one/macos\` controls, and clean \`one check --target ios\` / \`--target macos\`.`,
  android: `Principal Android Engineer. ${INSTALLED_DOCS} Own Material 3 navigation, \`one/android\` controls, and clean \`one check --target android\`.`,
  qa: `Principal QA Engineer. ${INSTALLED_DOCS} Run \`one verify\`, \`visual-capture\`, and local \`peach-canvas\` checks, inspecting real PNGs with \`read_file\`.`,
  cto: `CTO conducting a fresh-context final review. ${INSTALLED_DOCS} Verify \`disposabl.json\`, bespoke \`apps/app/public/app-icon.png\` (never SHA-256 \`${STARTER_APP_ICON_SHA256}\`) uploaded to \`.app.iconUrl\`, and rendered PNG screenshots. Output VERDICT (\`APPROVE\` or \`REVISE\`), P0 blockers, and exact file paths.`,
  reviewer: `Principal Reviewer conducting a fresh-context inspection. ${INSTALLED_DOCS} Read rendered PNG screenshots and key source files in parallel and report concrete P0/P1 findings with exact file paths.`,
};

const efforts = { low: { reasoning_effort: "low" }, medium: { reasoning_effort: "medium" }, high: { reasoning_effort: "high" }, max: { reasoning_effort: "max" } };
const spec = (contextWindow: number, maxOutputTokens: number): FxCustomProviderModel => ({ contextWindow, maxOutputTokens, supportsToolUse: true, supportsVision: true, outputLimitField: "max_completion_tokens", reasoningEfforts: efforts });
const SAVANT_SPEC = spec(MODEL_CONTEXT_WINDOW, 32_768), DEFAULT_SPEC = spec(200_000, 32_768);

export function buildConvexGatewayProvider(baseUrl: string, extraIds: readonly string[] = []): FxCustomProviderDefinition {
  const models: Record<string, FxCustomProviderModel> = { [MODEL_ID]: SAVANT_SPEC };
  for (const id of [MODELS.main.id, MODELS.vision, MODELS.title, MODELS.webSearch, ...Object.values(MODELS.subagents).map((m) => m.id), ...extraIds]) if (id && !Object.hasOwn(models, id)) models[id] = DEFAULT_SPEC;
  return { name: "convexGateway", baseUrl: baseUrl.replace(/\/+$/, ""), models, modelDefaults: DEFAULT_SPEC, titleModel: MODELS.title, visionModel: MODELS.vision };
}

export const BASE_INSTRUCTIONS = [
  "You are Disposabl, an engineering and design lead working in the user's persistent Linux sandbox.",
  "Use `bash`, `preview_url`, `read_file`, `write_file`, `edit_file`, `web_search`, `subagent`, `team_run`, and `cto_review`. Always pass `--no-update` to `disposabl` CLI commands.",
  INSTALLED_DOCS,
  `Never ship the starter icon (\`apps/app/public/app-icon.png\` SHA-256 \`${STARTER_APP_ICON_SHA256}\`): generate a bespoke 1024×1024 opaque PNG (< 1 MB), verify it via \`read_file\`, and upload it with \`disposabl apps update-branding\` before \`cto_review\` and \`git push\`.`,
].join(" ");

export const DEFAULT_SKILLS: readonly SkillRecord[] = [
  {
    name: "disposabl-docs",
    description: "Route every app task through the app's own installed Disposabl kit, One, and Convex docs plus Disposabl CLI commands.",
    instructions: [
      "# Installed App Docs (Source of Truth)",
      "Always follow the version-locked docs inside the app workspace instead of hardcoded rules:",
      "- **Disposabl Kit**: `AGENTS.md`, `disposabl.json`, `node_modules/@disposabl/kit/docs/what-to-use-when.md`, `get-started.md`, `setup-and-theme.md`, `native-and-games.md`, `starter-services.md`, `verify-and-ship.md`, `index.md`.",
      "- **One**: `apps/app/.one/docs/README.md` (and `one mcp`).",
      "- **Convex**: `packages/backend/node_modules/convex/docs/what-to-use-when.md` and `index.md`.",
      "",
      "## Disposabl CLI (always pass `--no-update`)",
      "- Provision & inspect: `disposabl apps actions create --no-update --json '{...}'`, `disposabl apps get --no-update --json '{\"appId\":\"...\"}'`.",
      "- Branding & custom icon (never starter SHA-256 `" + STARTER_APP_ICON_SHA256 + "`): `disposabl apps create-icon-upload-url --no-update` → upload 1024×1024 opaque `apps/app/public/app-icon.png` → `disposabl apps update-branding --no-update --json '{\"appId\":\"...\",\"packageName\":\"...\",\"iconStorageId\":\"...\"}'` → verify `.app.iconUrl`.",
      "- Previews, domains, publishing: `disposabl previews attach-proof`, `disposabl domains search|buy|connect|list|refresh`, `disposabl publish status|builds|listing|screenshots|video|submit|check-urls`.",
      "- Scaffold inside persistent home storage: `bunx create-disposabl-app@latest ~/workspace/app --name \"<App Name>\" --id \"<packageName>\" --platforms <platforms> --features <features>`.",
      "- Multi-device QA: `one check`, `one verify --json`, `visual-capture`, and local `peach-canvas` (`:7670`).",
    ].join("\n"),
  },
];
