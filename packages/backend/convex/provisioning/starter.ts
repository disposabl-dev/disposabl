"use node";

import { createHash } from "node:crypto";
import { ConvexError } from "convex/values";

const patchPath = "patches/@convex-dev+static-hosting+0.2.2.patch";
const patchCommit = "aab90aa85778a2a1e8383d12f40504936b2d7799";
const patchDigest = "526cab12d8a9843f41108bb70a95faaed350038524f6e1e2dcace3a0489a4eb1";

function deployWorkflow(defaultBranch: string, receiver?: string) {
  return [
    "name: Deploy web",
    "on:",
    "  push:",
    "    branches: [" + JSON.stringify(defaultBranch) + "]",
    "  pull_request:",
    "  workflow_dispatch:",
    "permissions:",
    "  contents: read",
    "concurrency:",
    "  group: ${{ github.workflow }}-${{ github.ref }}",
    "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
    "jobs:",
    "  deploy:",
    "    name: Check and deploy web",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 15",
    "    outputs:",
    "      site_url: ${{ steps.preview.outputs.site_url || steps.production.outputs.site_url }}",
    "    steps:",
    "      - uses: actions/checkout@v7.0.1",
    "        with:",
    "          persist-credentials: false",
    "      - uses: oven-sh/setup-bun@v2.2.0",
    "        with:",
    "          bun-version: '1.4.5'",
    "      - name: Install One",
    "        env:",
    "          ONE_VERSION: '3.2.3'",
    "          ONE_NO_MODIFY_PATH: '1'",
    "        run: |",
    "          set -o pipefail",
    "          curl -fsSL https://onestack.dev/install.sh | sh",
    '          echo "$HOME/.local/bin" >> "$GITHUB_PATH"',
    "      - run: bun install",
    "      - run: one check && one test",
    "      - name: Deploy PR preview",
    "        id: preview",
    "        if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository",
    "        env:",
    "          CONVEX_DEPLOY_KEY: ${{ secrets.CONVEX_DEPLOY_KEY_PREVIEW }}",
    "          CONVEX_PREVIEW_NAME: pr-${{ github.event.pull_request.number }}",
    "        run: bash scripts/deploy.sh preview",
    "      - name: Deploy production",
    "        id: production",
    "        if: github.event_name != 'pull_request' && github.ref_name == github.event.repository.default_branch",
    "        env:",
    "          CONVEX_DEPLOY_KEY: ${{ secrets.CONVEX_DEPLOY_KEY }}",
    "        run: bash scripts/deploy.sh production",
    ...(receiver && /^https:\/\/[a-z0-9-]+\.convex\.site$/.test(receiver) ? [
      "  report:",
      "    needs: deploy",
      "    if: needs.deploy.outputs.site_url != ''",
      "    permissions:",
      "      id-token: write",
      "    uses: disposabl-dev/disposabl-one/.github/workflows/report-deployment.yml@f73770014bccbbeb0ea0b01d9c24c93679f4e5a7",
      "    with:",
      "      deployment_url: ${{ needs.deploy.outputs.site_url }}",
      "      receiver_url: " + JSON.stringify(receiver),
    ] : []),
    "",
  ].join("\n");
}

const deployScript = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'test -n "${CONVEX_DEPLOY_KEY:-}" || { echo "Convex deployment secret is missing" >&2; exit 1; }',
  "selector=(--prod)",
  'if [[ "$1" == preview ]]; then',
  '  [[ "$CONVEX_DEPLOY_KEY" == preview:* ]]',
  '  selector=(--preview-name "${CONVEX_PREVIEW_NAME:?PR preview name is required}")',
  "else",
  '  [[ "$CONVEX_DEPLOY_KEY" == prod:* ]]',
  "fi",
  'bunx convex-static-hosting deploy --dist dist/static --build-command "one export"',
  "site_url=$(bunx convex run \"${selector[@]}\" --component staticHosting lib:getUrls '{}' | jq -er .siteUrl)",
  'curl -fsS --retry 3 --max-time 20 "$site_url" > /dev/null',
  'curl -fsS --retry 3 --max-time 20 "${site_url%/}/api/health" | jq -e \'.ok == true\' > /dev/null',
  'if [[ -n "${GITHUB_OUTPUT:-}" ]]; then printf "site_url=%s\\n" "$site_url" >> "$GITHUB_OUTPUT"; fi',
  'printf "### Web deployment\\n%s\\n" "$site_url" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"',
  "",
].join("\n");

export async function starterFiles(appName: string, defaultBranch: string, appSlug: string, receiver?: string) {
  // Pin the same preview selector fix the Disposabl web workflow uses.
  const patchUrl = "https://raw.githubusercontent.com/disposabl-dev/disposabl-one/" +
    patchCommit + "/packages/backend/" + patchPath;
  const response = await fetch(patchUrl, { signal: AbortSignal.timeout(15_000), redirect: "error" });
  if (!response.ok) throw new ConvexError("The One starter could not be loaded. Retry app setup.");
  const patch = await response.text();
  if (createHash("sha256").update(patch).digest("hex") !== patchDigest) {
    throw new ConvexError("The One starter patch failed verification.");
  }
  return {
    ".disposabl-app": appSlug + "\n",
    ".gitignore": "node_modules/\ndist/\n.one/\n.env*\nconvex/_generated/\n",
    ".github/workflows/deploy.yml": deployWorkflow(defaultBranch, receiver),
    "README.md": "# " + appName.replaceAll(/\s+/g, " ") + "\n\nRun `one dev` to develop the web app. Open a pull request from a branch in this repository for its Convex web preview.\n",
    "package.json": JSON.stringify({
      name: appSlug, private: true, type: "module",
      scripts: { postinstall: "patch-package" },
      dependencies: { convex: "1.51.2", "@convex-dev/static-hosting": "0.2.2" },
      devDependencies: { "patch-package": "8.0.1", typescript: "6.0.2" },
    }, null, 2) + "\n",
    "one.config.ts": [
      'import type { OneProjectOptions } from "one";',
      'export default { web: { defaultRenderMode: "spa" }, app: { name: ' +
        JSON.stringify(appName) + " } } satisfies OneProjectOptions;",
      "",
    ].join("\n"),
    "routes/index.tsx": [
      "export default function Home() {",
      "  return <main><h1>{" + JSON.stringify(appName) + "}</h1></main>;",
      "}",
      "",
    ].join("\n"),
    "tests/home.one.test.ts": [
      'import { expect, open, test } from "one/test";',
      'test("home renders the app name", async () => {',
      '  const page = await open("/");',
      '  await expect(page.getByRole("heading", { name: ' + JSON.stringify(appName) + ' })).toExist();',
      '});',
      "",
    ].join("\n"),
    "convex/convex.config.ts": [
      'import { defineApp } from "convex/server";',
      'import staticHosting from "@convex-dev/static-hosting/convex.config";',
      'const app = defineApp({ httpPrefix: "/api" });',
      'app.use(staticHosting, { httpPrefix: "/" });',
      "export default app;",
      "",
    ].join("\n"),
    "convex/http.ts": [
      'import { httpRouter, httpActionGeneric } from "convex/server";',
      "const http = httpRouter();",
      'http.route({ path: "/health", method: "GET", handler: httpActionGeneric(async () => Response.json({ok: true})) });',
      "export default http;",
      "",
    ].join("\n"),
    "scripts/deploy.sh": deployScript,
    [patchPath]: patch,
  };
}
