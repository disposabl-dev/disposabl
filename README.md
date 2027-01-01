# Disposabl

Disposabl is a cross-platform studio and platform for building, previewing, and shipping apps, 3D games, and AI agents across Web, iOS, Android, macOS, and iPhone Duo — powered by [One](https://onestack.dev) and [Convex](https://convex.dev).

> **Using a coding agent (Claude Code, Codex, Cursor, Antigravity, Gemini CLI)?**
> Paste `Follow https://disposabl.dev/start` (or fetch raw [`/start.md`](https://www.disposabl.dev/start.md)) to scaffold, sign in, provision, and ship a new app end to end.

Looking to scaffold a new app from the starter template instead? Use [`create-disposabl-app`](https://github.com/disposabl-dev/create-disposabl-app):

```sh
bun create disposabl-app my-app
```

## Architecture

| Path | Role |
| --- | --- |
| [`apps/app`](apps/app) | Unified One app targeting Web, iOS, Android, macOS, and iPhone Duo (Tailwind v4, `@disposabl/kit/client/ui`, Apple StoreKit 2 + Google Play Billing + Autumn Stripe payments, static docs/blog/changelog export, and MCP Apps). |
| [`packages/backend`](packages/backend) | Convex backend (`@convex-dev/auth`, `@convex-dev/state-machines`, `@convex-dev/agent`, `@convex-dev/workflow`, `@disposabl/kit`) powering accounts, GitHub/Convex/Apple/Google connections, app provisioning, sandbox agent turns, domains, notifications, billing, and feedback triage. |
| [`packages/cli`](packages/cli) | `@disposabl/cli` (`disposabl`) — zero-dependency CLI generated from `packages/backend/platforms.generated.json` with built-in `auth`, `canvas`, `notifications`, `keys`, and session commands. |
| [`docs`](docs) | Public documentation site (`docs/agent` symlinks directly to version-locked `node_modules/@disposabl/kit/docs`). |
| [`blog`](blog), [`store`](store), [`e2e`](e2e) | Release posts, App Store / Google Play listing metadata & assets, and end-to-end tests. |

## Development

Requires [Bun](https://bun.com) (`1.5.0+`). `bun install` installs workspace dependencies and provisions the `one` CLI into `~/.local/bin` via `disposabl-kit install-one` (ensure `~/.local/bin` is on your `PATH` on fresh setups).

```sh
bun install
export PATH="$HOME/.local/bin:$PATH"
cp .env.example .env.local # set CONVEX_DEPLOYMENT and VITE_CONVEX_URL
```

Common commands from the repository root:

```sh
# Run the full workspace (app + Disposabl Canvas studio + Convex platform watcher + CLI link)
bun run dev

# Run only the web app
bun run dev:web

# Type-check & lint across Web, iOS, Android, and macOS in One
(cd apps/app && one check && one check --target ios && one check --target android && one check --target macos)

# Workspace checks (One check, platform manifest, state-machine diagrams, TS, unit tests, CLI check)
bun run check

# Workspace lint (One lint + Convex ESLint + API breaking-change guard)
bun run lint

# Production static build (platforms manifest, One web export, changelog, docs, MCP Apps)
bun run build

# End-to-end test suite
bun run test:e2e
```

## CLI & Feedback / RFCs

Install the CLI via `/install.sh` or Bun, then authenticate:

```sh
curl -fsSL https://www.disposabl.dev/install.sh | sh
disposabl login
```

Report bugs, product improvements, or `[RFC]` proposals straight from your terminal or agent with `disposabl feedback report` (use real multiline quoted strings for `--message`, not literal `\n` escapes):

```sh
# Bug report
disposabl feedback report \
  --kind bug \
  --platform ios \
  --fingerprint a1b2c3d4e5f60718 \
  --context '{"route":"/apps","version":"1.2.0"}' \
  --message "Apps list row flickers on tap

Steps to reproduce:
1. Open /apps on iOS
2. Tap an app row rapidly"

# Feature or [RFC] proposal
disposabl feedback report \
  --kind feedback \
  --title "[RFC] Custom webhook destinations for build events" \
  --platform api \
  --message "## Problem
Teams need deployment events forwarded to internal pipelines.

## Proposal
Allow per-app signed webhook endpoints with retry backoff."
```

To attach screenshots or logs (up to 5 files, 10 MB each), request a one-time upload URL with `disposabl feedback create-upload-url-for-agent`, `POST` the file bytes, and pass the returned `storageId` via `--attachments`. See [`packages/cli/README.md`](packages/cli/README.md#reporting-bugs-features--rfcs) for full CLI flags and examples.

## Documentation

- [Documentation index](docs/index.md) — Versioned guides served at `https://www.disposabl.dev/docs`.
- [Agent task router](https://www.disposabl.dev/docs/agent/what-to-use-when) — Single source of truth for design craft, native/3D, Convex state machines, payments, notifications, verification, workflow, and code review (local copy: `node_modules/@disposabl/kit/docs/what-to-use-when.md`).
- [Backend guide](packages/backend/README.md) — Convex setup, OAuth connections, GitHub Actions deployment tracking, HTTP API, and MCP.
- [CLI reference](packages/cli/README.md) — Installation, authentication, and `disposabl feedback report`.
- [`create-disposabl-app`](https://github.com/disposabl-dev/create-disposabl-app) — Starter template and `@disposabl/kit` source repository.
