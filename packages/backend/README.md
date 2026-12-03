# Convex + TypeScript + ESLint

This template provides a minimal setup to get Convex working, with TypeScript
and ESLint.

See Convex docs at https://docs.convex.dev/home

## Provider connections

The status operations report the signed-in user's connected GitHub owner and Convex team. The connect operations return a provider authorization URL. Open it, complete the provider flow, then read status again. Disconnect removes the saved connection.

- GitHub uses the same GitHub App as app provisioning. Configure `GITHUB_APP_SLUG`, `GITHUB_OAUTH_CLIENT_ID`, and `GITHUB_OAUTH_CLIENT_SECRET`. Register `<CONVEX_SITE_URL>/dashboard/connections/callback/github` as a callback URL. Enable Administration and Secrets write permissions and organization Members read permission.
- Convex uses `CONVEX_OAUTH_CLIENT_ID` and `CONVEX_OAUTH_CLIENT_SECRET`. Register `<CONVEX_SITE_URL>/dashboard/connections/callback/convex` as a redirect URI. Set `CONNECTIONS_ENCRYPTION_KEY` to a base64-encoded 32-byte key to protect saved credentials.

## Deployment status

The generated GitHub Actions workflow reports each platform as building, done, or error. A push to `main` updates `apps.prod`. A pull request from the same repository updates its `pr-<number>` preview. `apps.live` is reserved for store delivery.

Reporting verifies GitHub's OIDC token against the registered repository ID. The last successful URL stays available during a rebuild, after a failure, and after an OTA-only update.

## Setting up

```
npm create convex@latest -t bare
```

## Sending messages to the coding agent

Point the CLI at the Disposabl service to send and read messages.

```sh
export DISPOSABL_API_ORIGIN=https://www.disposabl.dev
bunx disposabl login
bunx disposabl agent sendMessage --prompt "Create a habit tracker"
bunx disposabl agent getMessages --threadId '<threadId>' --paginationOpts '{"numItems":20,"cursor":null}'
bunx disposabl agent sendMessage --threadId '<threadId>' --prompt "Continue setup"
bunx disposabl agent abortMessage --threadId '<threadId>' --messageId '<messageId>'
```

Use `--appSlug` or `--appId` to address an existing app's conversation. Otherwise the first message starts a regular conversation and returns its thread ID. App clients can subscribe to `getMessages` with the Agent component's streaming options. An app created from the conversation inherits its thread.

The generator prints the GitHub connection link first and the Convex link next. The assistant includes the current link in its reply. Open the link wherever you're signed into the provider, then continue the same conversation. Connections are saved on your Disposabl account.

Configure `BOAT_API_KEY` and `BOAT_AGENT_ENVIRONMENT` in the service's Convex deployment. Use a Boat environment marked safe for third parties with proxied AI credentials enabled and a Codex profile with Ultrafast access. The Boat key needs access to read that environment and manage its sandboxes, commands, files, and agent prompts. A key scoped to environments must also include `disposabl-snapshot-build` to read the private `disposabl-devices-v2` image created there. New workspaces require that image. The Boat Convex component tracks one `workspace` sandbox per user (or per parallel thread) and resumes it with its existing files. `BOAT_AGENT_MODEL` defaults to `gpt-6.2-sol`. See [Boat AI credentials and proxying](https://docs.boat.dev/ai-credentials).

The snapshot includes the published Exact SDK and web tools, Android 17 with Quick Boot, xtool v2, and a touch-enabled iPhone simulator with an AOT-prepared iOS runtime. The backend starts both devices on create and resume in dedicated user services. The iPhone mounts the compressed AOT cache read-only and fetches 32 MiB runtime parts on demand while Boat restores the rest of the disk. The emulator and simulator write to overlays under `/var/tmp`, which Boat excludes from snapshots. After a cold resume the devices start from their baked state and workspace files and user-installed tools are restored. Store app bundles in the workspace to reinstall them on the devices in later sessions.

- `disposabl-device status` checks Android (`emulator-5558`) and the iPhone simulator (`disposabl-duo`). It distinguishes missing device files in older workspaces from an installed device still starting.
- `disposabl-device android adb ...` drives the Android emulator (e.g. `install -r <apk>`, `shell`, `exec-out screencap -p`).
- `disposabl-device iphone-duo sim ...` runs iPhone simulator commands such as `install`, `launch`, `snapshot`, `screenshot`, and `tap`. Legacy headless snapshots support launch and inspection.

### Refresh the Boat snapshot

**Refresh shared Exact cache** in `disposabl-dev/create-disposabl-app` polls for new Exact revisions. It publishes the GitHub and R2 caches, then qualifies the private Boat snapshot with the matching Exact kit. The workflow records the promoted Exact revision and Boat recipe in R2 so it can retry a failed Boat refresh independently. Select `boat_devices_only` to rebuild from the current published kit. Its `BOAT_DEVICES_API_KEY` is a separate publishing key in the same Boat account as the backend. Scope it to the build and runtime environments with `environment.read`, `sandbox.create`, `sandbox.read`, `sandbox.stop`, `sandbox.resume`, `exec`, `file.write`, `snapshot.read`, `snapshot.write`, and `agent.prompt`. To publish locally, authenticate the Boat CLI to that account and run `BOAT_MOBILE_FIXTURES=/path/to/fixtures bash packages/backend/boat/setup.sh` from a committed checkout.

Update the tool versions and archive checksums in [the setup file](boat/setup.sh) when refreshing dependencies. Boat runs the committed recipe through its setup-file entry point on a fresh builder in the credential-free `disposabl-snapshot-build` environment. The builder records the recipe commit and installed versions in `/opt/disposabl-devices/versions.txt`. The bundled x86Sim touch framework provides input in snapshots labeled `ios-input=touch`.

The publisher boots both devices on a clean clone and saves Boat’s restore playbook. It runs two independent create and cold-resume pairs before promoting a snapshot. Both devices must reach readiness in under 150 seconds from each request. Android must load Quick Boot and answer a package-manager request. The iPhone must reach home, accept touch connections, and answer an app-service request. Qualification checks Exact and its build tools, a changed kernel boot ID after more than ten minutes stopped, and a workspace with staged, unstaged, and untracked files. The publication job checks the configured environment with a Codex prompt.

Run `bash packages/backend/boat/setup.sh bake` to save a private candidate, and `bash packages/backend/boat/setup.sh train <candidate>` to save a new candidate with the restore playbook. Run `bash packages/backend/boat/setup.sh verify <candidate> <environment> <absolute-fixture-directory>` to qualify it. The fixture directory holds x86_64 `paperstack.apk` and `star-catch.apk` plus arm64 simulator bundles archived as `Paperstack.app.tar.gz` and `StarCatch.app.tar.gz`. The check exercises Paperstack’s preview mode and verifies that Star Catch renders, moves, and resets the star on both devices before and after cold resume. To test the native Tennis game, provide `tennis.apk` and `Tennis.app.tar.gz` as the game pair. Use an empty environment argument for a credential-free check.

Set `BOAT_AGENT_ALLOW_UNPROXIED=true` to use a connected subscription directly. The Boat environment must pass agent credentials and withhold GitHub access, secrets, and Boat credentials. The Codex sign-in is available inside each sandbox in this mode.

Disposabl sets the service origin on Boat create and resume. Before each agent turn it rotates a 30-day session in memory and verifies `disposabl login status`. Provider and app operations require an active turn. Git and `gh` obtain a GitHub App token for the linked repository with Contents, Pull requests, and Workflows write access and Actions read access. The agent follows the app-building skill, publishes to `main` by default, and uses a worktree and pull request when asked for a preview.
