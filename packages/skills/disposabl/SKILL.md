---
name: disposabl
description: Build and verify a One app with Convex, provision a managed Disposabl project, follow automatic branch previews, or run a Disposabl agent.
---

# Work on a Disposabl app

Read `disposabl.json`, `package.json`, and `one.config.ts` before changing a project. Check the actual platforms and features. Use the installed One docs in `.one/docs/` and the Convex docs in `node_modules/convex/docs/`. Write shared screens with React, HTML and CSS. Put browser-only functionality in a web-specific file.

## Start locally

Run `npx create-disposabl-app@latest` for a new directory. In the generated project, install dependencies with `bun install`, then run `bun run dev`. Keep deployment keys and provider credentials out of client code and Git. If checkout is enabled, configure Autumn in test mode on the target Convex deployment. Confirm entitlement on the server before enabling paid functionality.

Run `one check` and `one export`. Exercise the changed behavior on each selected target. Check signed-out and signed-in behavior for authenticated routes. Verify a real test checkout before reporting that billing works.

## Provision a managed repository

Use the Disposabl CLI with a saved login or a scoped API key. Check `disposabl connections get`. For setup, an organization admin must install the Disposabl GitHub App and provide a GitHub token and Convex team token through the CLI environment. Keep tokens out of arguments, logs and screenshots.

```sh
disposabl login --username "$USERNAME"
disposabl connections save --github-owner "$ORG" --convex-team-id "$TEAM_ID"
disposabl apps create --name "Garden notes" --platforms web,ios --features authentication
disposabl apps get --app-id "$APP_ID"
```

App creation starts a separate managed repository and Convex project. Wait for provisioning to reach `ready`. For a failed setup, fix the reported connection or provider issue and use `disposabl apps retry-provisioning --app-id "$APP_ID"`. Keep the original app ID. Deleting a managed app also removes its repository and project.

## Verify a deployment

Push a branch to the managed GitHub repository. GitHub Actions reports the deployment using OIDC. Disposabl links the branch or pull request to a preview automatically. A push or merge to `main` deploys production without a preview.

```sh
disposabl previews list --app-id "$APP_ID"
disposabl deployments list --app-id "$APP_ID"
```

Compare the recorded commit, environment, platform and preview ID with the workflow. Open the returned URL and check the actual change. If a report is missing, inspect the deploy and report jobs, repository linkage, and receiver URL. Never copy an OIDC token into a log or create a manual preview to mask a failed report.

## Run an agent

Use `disposabl agent send --prompt "…"` and save the returned agent ID and order. Continue with `--agent-id`, read results with `disposabl agent messages --agent-id "$AGENT_ID"`, or stop a stream with `disposabl agent stop --agent-id "$AGENT_ID" --order "$ORDER"`. Ember runs through the Convex AI Gateway. Bash executes in an isolated Boat sandbox. Files persist between replies, while each command starts in a fresh shell. Verify repository access before assuming the sandbox contains the app.
