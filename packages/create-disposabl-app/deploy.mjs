export const reportWorkflow = "disposabl-dev/disposabl/.github/workflows/report-deployment.yml@4c13b63f2e18a64bfa73be8651ce5aec8820a447";

/** @param {string} defaultBranch @param {string} [receiver] */
export function deployWorkflow(defaultBranch, receiver) {
  if (defaultBranch !== "main") throw new Error("Deployments require main as the production branch.");
  if (receiver !== undefined && !/^https:\/\/[a-z0-9-]+\.convex\.site$/.test(receiver)) {
    throw new Error("Invalid Disposabl deployment receiver.");
  }
  return `name: Deploy web
on:
  push:
    branches: ['**']
  pull_request:
    types: [opened, reopened]
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: deploy-\${{ github.head_ref || github.ref_name }}
  cancel-in-progress: false
jobs:
  deploy:
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository) ||
      (startsWith(github.ref, 'refs/heads/') && !github.event.deleted)
    runs-on: ubuntu-latest
    timeout-minutes: 15
    outputs:
      site_url: \${{ steps.deploy.outputs.site_url }}
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          persist-credentials: false
      - uses: oven-sh/setup-bun@v2.2.0
        with:
          bun-version: '1.4.5'
      - name: Install One
        env:
          ONE_VERSION: '3.2.5'
          ONE_NO_MODIFY_PATH: '1'
        run: |
          set -o pipefail
          curl -fsSL https://onestack.dev/install.sh | sh
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"
      - run: bun install
      - run: one check
      - id: target
        run: |
          if [[ "$GITHUB_REF" == refs/heads/main ]]; then
            echo "key=CONVEX_DEPLOY_KEY" >> "$GITHUB_OUTPUT"
          else
            echo "key=CONVEX_DEPLOY_KEY_PREVIEW" >> "$GITHUB_OUTPUT"
          fi
      - name: Deploy web
        id: deploy
        env:
          CONVEX_DEPLOY_KEY: \${{ secrets[steps.target.outputs.key] }}
          CONVEX_PREVIEW_NAME: \${{ github.head_ref || github.ref_name }}
        run: bash scripts/deploy.sh
  report:
    needs: deploy${receiver ? "" : "\n    if: vars.DISPOSABL_RECEIVER_URL != ''"}
    permissions:
      id-token: write
    uses: ${reportWorkflow}
    with:
      deployment_url: \${{ needs.deploy.outputs.site_url }}
      receiver_url: ${receiver ?? "${{ vars.DISPOSABL_RECEIVER_URL }}"}
`;
}

export const deployScript = `#!/usr/bin/env bash
set -euo pipefail
if [[ "$GITHUB_REF" == refs/heads/main ]]; then
  [[ "$CONVEX_DEPLOY_KEY" == prod:* ]] || { echo "Missing production key" >&2; exit 1; }
  selector=(--prod)
else
  [[ "$CONVEX_DEPLOY_KEY" == preview:* ]] || { echo "Missing preview key" >&2; exit 1; }
  selector=(--preview-name "\${CONVEX_PREVIEW_NAME:?Preview name is required}")
fi
bunx static-hosting deploy --dist dist/static --build-command "one export"
site_url=$(bunx convex run "\${selector[@]}" --component staticHosting lib:getUrls '{}' | jq -er .siteUrl)
curl -fsS --retry 3 --max-time 20 "$site_url" > /dev/null
curl -fsS --retry 3 --max-time 20 "$site_url/api/health" | jq -e '.ok == true' > /dev/null
echo "site_url=$site_url" >> "$GITHUB_OUTPUT"
echo "Web deployment: $site_url" >> "$GITHUB_STEP_SUMMARY"
`;
