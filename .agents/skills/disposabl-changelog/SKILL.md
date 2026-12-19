---
name: disposabl-changelog
description: Maintain the clean, human-readable CHANGELOG.md shown on /changelog while /changelog-full stays deterministically synced from real git commits. Use whenever shipping a user-facing feature or fix, or when updating CHANGELOG.md from recent commits.
---

# Disposabl Changelog — Clean `CHANGELOG.md` + Deterministic `/changelog-full`

Every Disposabl app automatically serves a unified, static changelog with zero database tables, zero `disposabl.json` flags, and zero CI API keys:

1. **`/changelog`** (plus `/changelog.md`, `/changelog.json`) — Clean, non-technical **What’s new** view built deterministically from root **`CHANGELOG.md`**. Includes a **Developer** switch right next to search so anyone who wants developer updates (`API`, `MCP`, `CLI`, `SDK`, plugins) or the full commit log can flip it on anytime.
2. **`/changelog-full`** (plus `/changelog-full.md`, `/changelog-full.json`, `/changelog-full/<YYYY-MM-DD>.md`) — Opens the same page with the **Developer** switch already on, and exposes the deterministic git commit log (`git log`) + `CHANGELOG.md` highlights directly in Markdown/JSON for agents.

## 1. Check Real Changes First

When catching `CHANGELOG.md` up with recent commits or before adding a new entry:

1. Inspect recent real changes via `git log --no-merges --date=short --format='%ad %h %s' -n 30` (or `/changelog-full.md`).
2. Read the top of `CHANGELOG.md` so you never duplicate or contradict recent updates.

## 2. Append to `CHANGELOG.md` (Newest Date at Top)

Add user-facing updates under today's `## YYYY-MM-DD` heading at the top of `CHANGELOG.md` (reuse today's heading if it already exists):

```markdown
# Changelog

## 2026-12-17

### Speak your prompts with voice dictation
Platforms: iOS, Android, Mac, Web

Tap the microphone in chat to speak instead of typing, then review and send your message right away.

- Works across iPhone, Android, Mac, and web.
- Edit your transcript right before sending.
```

- List all affected platforms on one `Platforms: ...` line so the update renders **once** with clean chips instead of repeating the same text across multiple sections.
- Omit `Platforms:` when an update applies everywhere equally.
- Developer-only platform tags (`API`, `MCP`, `CLI`, `SDK`, `Claude Plugin`, `Codex Plugin`) are automatically hidden in the default human view and revealed when the user flips the **Developer** switch on (or visits `/changelog-full`).

## 3. Strict Non-Technical Writing Rules (P0)

Default `/changelog` is for **everyday people**, not engineers:

- **Skip internal work completely:** Never add `CHANGELOG.md` entries for CI changes, framework/dependency upgrades, refactors, tests, lint rules, or build scripts — those already appear automatically on `/changelog-full`. (For internal PRs, prefix the PR title with `chore:`, `ci:`, `refactor:`, `docs:`, or `test:`, or add the `skip-changelog` label.)
- **Lead with user benefit:** Describe what the person can now do or what feels better, never what code changed.
- **Zero technical leaks:** No code identifiers, backticks, file paths, route paths, database names, or framework names in customer-facing entries.
- **Keep it short and calm:** 1 crisp headline + 1 short summary sentence and/or 1–3 scannable bullets.

## 4. Sync Locally

In development (`one dev`), `/changelog` and `/changelog-full` automatically watch `CHANGELOG.md` and `.changelog` via One's `watchFile()` loader and render Markdown on the server with `one/markdown`. On `bun run build`, `packages/disposabl-kit/scripts/changelog.ts` writes static `.md` and `.json` feeds directly into `apps/app/dist/static/`:

```bash
bun packages/disposabl-kit/scripts/changelog.ts
```
