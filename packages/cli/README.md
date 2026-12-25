# Disposabl App CLI

Zero-dependency command-line client generated automatically from your Convex functions marked with `platforms: true` (or `platforms: { api: true }`).

## Install

When published, install the CLI using the `/install.sh` route on your app's site:

```sh
curl -fsSL https://<your-site>/install.sh | sh
```

## Local development

Run `bun run dev` from the repository root. Convex watches `packages/backend/convex/` and regenerates `packages/backend/platforms.generated.json`, while `packages/cli` links the local binary automatically.

```sh
bun run dev
```

## Authentication

Sign in via your browser (works with Google, Apple, and email/password accounts) or with an email and password:

```sh
disposabl login
disposabl login --email you@example.com
disposabl whoami
disposabl logout
```

Or pass a personal API key via `DISPOSABL_API_KEY` (or `<BIN>_API_KEY`). Override the target origin with `--origin <url>` or `DISPOSABL_API_ORIGIN`.

## Automatic updates

Published CLIs check npm for a newer version when run and self-update automatically. Pass `--no-update` or set `DISPOSABL_NO_AUTO_UPDATE=1` to skip the check, or run `update` manually.
