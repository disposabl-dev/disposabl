# Disposabl App CLI

Zero-dependency command-line client generated automatically from your Convex functions marked with `platforms: true` (or `platforms: { api: true }`).

## Install

When published, install the CLI using the `/install.sh` route on your app's site:

```sh
curl -fsSL https://<your-site>/install.sh | sh
```

## Local development

Run `bun run dev` from the repository root in an interactive terminal (or start it asynchronously from scripts/agents with `nohup bun run dev </dev/null >/tmp/disposabl-dev.log 2>&1 &`). Convex watches `packages/backend/convex/` and regenerates `packages/backend/platforms.generated.json`, while `packages/cli` links the local binary automatically.

```sh
bun run dev
```

## Authentication

Sign in via your browser (works with Google, Apple, and email/password accounts) or with an email and password:

```sh
disposabl login
disposabl login status
disposabl login --email you@example.com
disposabl whoami
disposabl logout
```

Or pass a personal API key via `DISPOSABL_API_KEY` (or `<BIN>_API_KEY`). Override the target origin with `--origin <url>` or `DISPOSABL_API_ORIGIN`.

## Disposabl Canvas

Inside any Disposabl app worktree, `disposabl canvas` controls the worktree-scoped Disposabl Canvas studio (Web Desktop, Mobile Web, and connected cloud iPhone, iPhone Duo, and Android simulators):

```sh
# Launch (or reuse) the local Canvas board asynchronously without blocking or opening a tab
disposabl canvas open --no-open --detach

# Scope capture to only changed routes, platforms, and themes (returns framePath & nodesPath)
disposabl canvas sync --route /,/pricing --target web-desktop,web-mobile --theme light,dark --fresh --json

# Inspect local board status, screens, frame paths, and open comments
disposabl canvas status --local --json

# Focus/control the live Canvas board view (switches target, theme, route, and live iframe)
disposabl canvas view --route /pricing --target web-mobile --theme dark --live

# Drive & test interactions on a changed screen (clicks, fills, assertions, overflowX, errors)
disposabl canvas interact --route /pricing --target web-mobile --theme dark \
  --steps '[{"action":"click","role":"tab","name":"Annual"},{"action":"assert","text":"Save 20%"}]' --json

# Pin, prompt, and resolve Canvas comments (user & subagent parity)
disposabl canvas comments add --route /pricing --target web-mobile --theme dark \
  --selector "button.upgrade" --source "apps/app/components/PaymentsPanel.tsx:84" \
  --state "Plan menu open" --x 0.5 --y 0.78 --author agent --body "Fix CTA wrapping at 390px."
disposabl canvas comments --open --prompt
disposabl canvas comments resolve <id> --note "Verified fixed on fresh 390x844 dark capture."

# Stop the local Canvas board before removing the worktree
disposabl canvas stop --local
```

Manage your cloud mobile simulator sandbox directly with:

```sh
disposabl canvas start [--ttl <sec>] [--open] [--json]
disposabl canvas status [--json]
disposabl canvas heartbeat [--ttl <sec>] [--json]
disposabl canvas stop [--port <port>] [--force] [--json]
disposabl canvas url [--open]
```

## Reporting bugs, features & RFCs

Submit bug reports, feature requests, or structured `[RFC]` proposals with `disposabl feedback report`:

```sh
# Bug report
disposabl feedback report \
  --kind bug \
  --platform ios \
  --context '{"route":"/apps","version":"1.2.0"}' \
  --fingerprint a1b2c3d4e5f60718 \
  --message "App detail sheet clips footer on small screens

Steps to reproduce:
1. Open /apps on iPhone SE
2. Tap any app row"

# Feature or [RFC] proposal (use real multiline quoted strings, not literal \n escapes)
disposabl feedback report \
  --kind feedback \
  --title "[RFC] Signed build webhooks" \
  --platform api \
  --context '{"area":"deployments"}' \
  --message "## Problem
External CI pipelines cannot subscribe to Disposabl build completions.

## Proposal
Add per-app webhook endpoints signed with HMAC-SHA256."
```

Key options for `disposabl feedback report`:

- `--kind <bug|feedback>` *(required)* — `bug` for defects, `feedback` for improvements and `[RFC]` proposals.
- `--message <string>` *(required)* — Markdown body; pass real newlines inside quotes rather than escaped `\n`.
- `--title <string>` — Optional explicit title (defaults to the first non-empty line of `--message`).
- `--platform <string>` — Affected surface (`web`, `ios`, `android`, `macos`, `cli`, `api`, `mcp`, etc.).
- `--context <string>` — Optional JSON or plain-text diagnostics (automatically formatted and secret-scrubbed).
- `--fingerprint <string>` — Optional 8–64 character hex string to deduplicate recurring reports.
- `--attachments <object[]>` — Optional array of uploaded attachment objects (`storageId`, `filename`, `contentType`).

To attach screenshots, recordings, or logs (up to 5 files, 10 MB each), request a one-time upload URL first:

```sh
UPLOAD_URL=$(disposabl feedback create-upload-url-for-agent | jq -r .uploadUrl)
STORAGE_ID=$(curl -fsS -X POST "$UPLOAD_URL" -H "Content-Type: image/png" --data-binary @screenshot.png | jq -r .storageId)

disposabl feedback report \
  --kind bug \
  --platform web \
  --message "Layout overlap on /apps" \
  --attachments "[{\"storageId\":\"$STORAGE_ID\",\"filename\":\"screenshot.png\",\"contentType\":\"image/png\"}]"
```

## Automatic updates

Published CLIs check npm for newer versions in the background and apply updates automatically on the next run without slowing down commands. Run `disposabl update` to update immediately, or pass `--no-update` / set `DISPOSABL_NO_AUTO_UPDATE=1` if you want to disable automatic updates.
