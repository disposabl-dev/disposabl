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
bunx disposabl agent getMessages --threadId '<threadId>'
bunx disposabl agent sendMessage --threadId '<threadId>' --prompt "Continue setup"
bunx disposabl agent abortMessage --threadId '<threadId>' --messageId '<messageId>'
```

Use `--appSlug` or `--appId` to address an existing app's conversation. Otherwise the first message starts a regular conversation and returns its thread ID. App clients can subscribe to `getMessages` with the Agent component's streaming options. An app created from the conversation inherits its thread.

Agent messages default to the latest 5 messages. Apps and previews default to the first 20 items. Pass `--paginationOpts` with `numItems` and the returned `continueCursor` as `cursor` to request another page.

The generator prints the GitHub connection link first and the Convex link next. The assistant includes the current link in its reply. Open the link wherever you're signed into the provider, then continue the same conversation. Connections are saved on your Disposabl account.

Configure `BOAT_API_KEY` and `BOAT_AGENT_ENVIRONMENT` in the service's Convex deployment. Use a Boat environment marked safe for third parties with proxied AI credentials enabled and a Codex profile with Ultrafast access. The Boat key needs access to read that environment and manage its sandboxes, commands, files, and agent prompts. The Boat Convex component tracks one `workspace` sandbox per user (or per parallel thread). `BOAT_AGENT_SNAPSHOT` defaults to `disposabl-devices` (set `BOAT_AGENT_SNAPSHOT=none` to opt out); `BOAT_AGENT_MODEL` defaults to `gpt-6.2-sol`. See [Boat AI credentials and proxying](https://docs.boat.dev/ai-credentials).

The private `disposabl-devices` Boat snapshot pre-installs a clean Android API 36 x86_64 Quick Boot emulator and an AOT pre-translated iPhone Duo (`agent-sim` + `x86sim`) under `/opt/disposabl-devices`, keeping `/home/user` lean for user files only. Exact SDK and web tools are restored fresh from R2 into `~/.cache/exact-r2-kit` while `~/.boatignore` excludes project build outputs and dependency caches from user snapshots. Both devices auto-start in the background via Boat's `setupScript` on create and `installWorkspace` on resume:

- `disposabl-device status` checks Android (`emulator-5558`) and iPhone Duo (`disposabl-duo`) readiness.
- `disposabl-device android adb ...` drives the Android emulator (e.g. `install -r <apk>`, `shell`, `exec-out screencap -p`).
- `disposabl-device iphone-duo sim ...` drives iPhone Duo (e.g. `install <app.ipa>`, `launch <bundle-id>`, `snapshot`, `screenshot`, `tap`, `type`, `scroll`).

To provision a fresh Android-only test worker, package the direct setup recipe
from this directory and pass it to Boat. It downloads the pinned emulator, ADB,
and system image from Google and boots a Pixel 10 Pro configuration with Quick Boot disabled.

```sh
bash boat/setup.sh pack-android-direct-setup /tmp/disposabl-android-setup.sh
boat new --type large --no-env --no-snapshots --setup-file /tmp/disposabl-android-setup.sh
boat exec <sandbox-id> -- disposabl-device android status
```

For the private Boat pilot, create a fresh 8-vCPU worker from
`disposabl-dev-environment-devices` with Boat snapshots disabled. The pilot setup
starts both devices in parallel, boots Android without Quick Boot, and starts
the iPhone without restoring translated code or prefetching the boot cache.
Check readiness per device before sending an install or test. These checks
also work if Boat loses the setup-script launch acknowledgement.

```sh
bash boat/setup.sh pack-devices-pilot-setup /tmp/disposabl-device-pilot.sh
boat new --from disposabl-dev-environment-devices --type large --no-env --no-snapshots --setup-file /tmp/disposabl-device-pilot.sh
boat exec <sandbox-id> -- disposabl-device android status
boat exec <sandbox-id> -- disposabl-device iphone-duo ready
```

Set `BOAT_AGENT_ALLOW_UNPROXIED=true` to use a connected subscription directly. The Boat environment must pass agent credentials and withhold GitHub access, secrets, and Boat credentials. The Codex sign-in is available inside each sandbox in this mode.

Disposabl sets the service origin on Boat create and resume. Before each agent turn it rotates a 30-day session in memory and verifies `disposabl login status`. Provider and app operations require an active turn. Git and `gh` obtain a GitHub App token for the linked repository with Contents, Pull requests, and Workflows write access and Actions read access. The agent follows the app-building skill, publishes to `main` by default, and uses a worktree and pull request when asked for a preview.

### Run-ready device image qualification

The separate device-worker provisioning action can use a versioned image from a
private R2 bucket. It creates a blank 8-vCPU worker with Boat snapshots disabled.
The bootstrap verifies the range manifest and every image range, mounts the
SquashFS read-only, and starts both devices under one supervised service.
Android cold-boots, and the iPhone uses the bundled QEMU checkpoint and a fresh
writable overlay.

1. Start a fresh 8-vCPU builder with `--no-env --no-snapshots` from the clean
   device seed. Verify Boat reports `holdsCreatorLogins=false` and that the seed
   was built without tenant files or credentials. Run `bash boat/runReady/build.sh
   /var/tmp/release` on the builder.
2. From the builder, run `bash boat/runReady/publish-candidate.sh /var/tmp/release
   <version>` with the dedicated device bucket and the corresponding R2
   credentials. The publisher checks that public domains are disabled and
   uploads the candidate under an immutable path. Keep this bucket separate
   from the public Exact cache.
3. With read-only R2 access in `BOAT_RUN_READY_R2`, render the candidate setup
   using `bun boat/runReady/render-canary.ts <version> <image-sha256>
   <ranges.json> <new-setup-path>`. Use that setup with
   `boat new --type large --no-env --no-snapshots --setup-file <new-setup-path>`.
   Start the clock at the create request. On that worker, first confirm both
   control endpoints work, then send fresh test apps from a 4-vCPU workspace,
   install them, and verify a visible tap on each device. Record the app tap
   times and the CPU model. With the complete image, include all download time
   in those numbers.
4. Set `BOAT_RUN_READY_RELEASE` only after qualification. The JSON contains
   `version`, `imageSha256`, `manifestSha256`, and `runs`. Each run contains
   the unique `sandboxId`, `cpuModel`, `androidTapMs`, `iosTapMs`,
   `freshWorker: true`, `snapshotsDisabled: true`, `appSourceVcpus: 4`, and
   `transport: "private-r2"`. The action requires at least three passing
   runs across two CPU models and at most 66 seconds to each verified tap.
   The R2 settings contain `accountId`, `bucket`, `accessKeyId`, and
   `secretAccessKey`. A worker receives expiring read URLs for two objects.

For the existing Exact R2 connection, the isolated CI pilot can mint a
per-object read grant using the credentials that already live in GitHub Actions.
The image uses individually authenticated encrypted frames and one range index.
For this layout the release receipt also carries `sealedImage` with `key`,
`bytes`, `plainBytes`, `indexOffset`, `indexLength`, and `indexSha256`.
Set `manifestSha256` to `indexSha256`. The runtime setting accepts
`imageUrl`, `decryptionCertificate`, and `decryptionIdentity` for this layout.
Use a scoped read grant for that exact image with at least eight minutes left.
The image remains encrypted in R2, and the bootstrap authenticates and decrypts
each byte range before writing it to the worker's local SquashFS.

When both `BOAT_RUN_READY_RELEASE` and `BOAT_RUN_READY_R2` are configured, new
coding turns use a fresh 4-vCPU workspace and start the 8-vCPU device worker on
the first use of `disposabl-device`. The workspace authorizes the relay with its
turn session. Private Boat file grants carry app uploads and screenshots. The
release still requires three verified paired runs covering two recorded CPU
models. `BOAT_RUN_READY_TARGET_MS` can record an approved rollout ceiling while
the default remains 66 seconds.

Keep the R2 signer limited to Object Read on the image bucket and let Convex mint
a short-lived URL for each new worker. An optional
`BOAT_PAIRED_WORKSPACE_SNAPSHOT` selects a saved Exact snapshot available to the
production Boat key. With no saved snapshot configured, the fresh workspace
hydrates its Exact tooling from R2. Commit changes to the app repository before
ending a turn to retain them. Normal completion, cancellation, and expiry all
schedule stop for the two sandboxes. The worker lease is specific to the
turn, so cleanup can retry without affecting other sessions. Set
`BOAT_RUN_READY_SUBQ_ONLY=true` when the Boat Codex proxy is off. Users explicitly
select SubQ Savant and workspaces receive none of the Boat account's credentials.
