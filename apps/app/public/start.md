# Build an App with Disposabl

> Start-here instructions for coding agents (Claude Code, Codex, Cursor, Antigravity, Gemini CLI) to scaffold, sign in, provision, and ship a user's app across Web, iOS, Android, and macOS with Disposabl.

## 1. Disambiguation

Disposabl is the developer platform, starter kit (`create-disposabl-app`), and CLI (`disposabl`) — **never** name the user's project, directory, package ID, or app `"Disposabl"` or `"disposabl-app"`. Derive every name, slug, and identifier from what the user wants to build.

## 2. Ask What They Want to Build (If Missing)

If the user has not told you what to build yet (for example, they only pasted `Follow https://disposabl.dev/start`), **stop and ask one short question** before running any commands:

> What would you like to build? Let me know the idea and any platforms you care about (iPhone, Android, Mac, web).

Wait for their reply before scaffolding.

## 3. Scaffold and Install

Choose a clean slug `<dir>` and real display name `"<App Name>"` for the user's app. Default `--platforms` to `web,ios,android,macos` for apps (for a web-only game use `web`; for a mobile game use `web,ios,android`). Use `--features authentication` by default, or `--features none` when accounts are not needed (add `payments`, `notifications`, or `analytics` only when requested — `analytics` is pre-wired in every app and can also be enabled later after launch via `disposabl analytics enable --app <slug>`).

**If `bun` is installed (recommended):**

```sh
bunx create-disposabl-app@latest <dir> --name "<App Name>" --platforms web,ios,android,macos --features authentication
cd <dir> && bun install
```

**If `bun` is not installed yet:**

```sh
npx --yes create-disposabl-app@latest <dir> --name "<App Name>" --platforms web,ios,android,macos --features authentication
cd <dir>
```

The starter workspace uses Bun for `bun install`, `postinstall`, and workspace scripts. Install Bun if missing (`curl -fsSL https://bun.sh/install | bash` and add `~/.bun/bin` to `PATH`), then run `bun install`. Whenever `bunx` is unavailable, run Disposabl CLI commands with `npx disposabl ...` inside the installed project (or `npx --yes @disposabl/cli ...` outside).

Once dependencies are installed, bootstrap the local One framework docs:

```sh
export PATH="$HOME/.local/bin:$PATH"
(cd apps/app && one check)
```

## 4. Sign In to Disposabl (Disposabl Canvas or CLI)

Use the project-local CLI (`bunx disposabl`, falling back to `npx disposabl` inside the project, `npx --yes @disposabl/cli` outside, or `curl -fsSL https://www.disposabl.dev/install.sh | sh` if missing).

Check whether you are already signed in:

```sh
bunx disposabl whoami
```

_(Fallback without Bun: `npx disposabl whoami` inside the project, or `npx --yes @disposabl/cli whoami`. `whoami` works across all CLI builds, including ones that also support `login status`.)_

If not signed in, choose whichever option is smoother for the user:

- **Sign in right inside Disposabl Canvas (recommended for local dev):** Running `bun run dev` starts the app and opens **Disposabl Canvas** in the browser, where users can sign in to Disposabl right from the Canvas UI (which saves the shared session and authenticates the CLI too) — and run, interact with, leave pinned comments on, and visually verify their app across Web, iOS, Android, and macOS. _(For coding agents: never run `bun run dev` as a blocking foreground command — either invite the user to run `bun run dev` in their terminal, or start Canvas detached with `bunx disposabl-kit canvas open --no-open --detach` and share its local URL.)_
- **Sign in via the CLI (any device, one-click approval):** Start any-device login **non-blocking** in a private temporary directory so you immediately get the one-click approval URL without hanging the shell:

```sh
LOGIN_DIR="$(mktemp -d)"
nohup bunx disposabl login --no-browser >"$LOGIN_DIR/out" 2>"$LOGIN_DIR/err" </dev/null &
LOGIN_PID=$!
for _ in $(seq 1 30); do
  grep -q 'https://' "$LOGIN_DIR/err" "$LOGIN_DIR/out" 2>/dev/null && break
  kill -0 "$LOGIN_PID" 2>/dev/null || break
  sleep 0.5
done
cat "$LOGIN_DIR/err" "$LOGIN_DIR/out"
```

_(Replace `bunx disposabl` with `npx disposabl` or `npx --yes @disposabl/cli` if `bun` is absent.)_

Share the printed approval link (and confirmation code) with the user — it works on their phone, laptop, or any browser with one click — or let them sign in from Disposabl Canvas. Once they confirm sign-in, re-run `bunx disposabl whoami`. **Do not skip to local-only** unless the user explicitly asks to stay offline or local-only.

## 5. Provision Before Writing Backend or UI Code

First lock the app's real `name`, lowercase reverse-DNS `id` (never `dev.disposabl.starter`), `scheme`, `platforms`, and `features` in `disposabl.json`. Then provision the hosted app, GitHub repo, and Convex deployment immediately — passing both `--platforms` and `--features` matching `disposabl.json` so requested capabilities (such as `authentication`, `payments`, `notifications`, or `analytics`) are provisioned right away:

```sh
bunx disposabl apps create --name "<App Name>" --platforms <platforms> --features <features> --wait
```

_(Use `npx disposabl` or `npx --yes @disposabl/cli` if `bun` is absent. Match `--platforms` and `--features` to `disposabl.json`, e.g. `--platforms web,ios,android,macos --features authentication`; omit `--features` or pass `--features ""` if `features` is empty.)_

If GitHub or Convex is not connected on the user's account yet, start the connection flow(s), share the returned URL(s) with the user to approve in their browser, and then re-run `apps create`:

```sh
bunx disposabl connections start-flow --provider github
bunx disposabl connections start-flow --provider convex
```

## 6. Build and Verify with Disposabl Canvas & Kit Docs

Before designing or writing app code, read the local docs installed inside the scaffolded repo:

- `AGENTS.md`
- `node_modules/@disposabl/kit/docs/what-to-use-when.md`
- `node_modules/@disposabl/kit/docs/get-started.md`
- `apps/app/.one/docs/README.md`

For local development, running `bun run dev` launches your app alongside **Disposabl Canvas**, where you can run, interact with, comment on, and visually verify every screen across Web, iOS, Android, and macOS (and sign in to Disposabl right from the Canvas UI if you haven't already). Follow `get-started.md`, `design-craft.md`, `verify-and-ship.md`, and `workflow.md` to build the full app, verify visually on Disposabl Canvas, and ship.
