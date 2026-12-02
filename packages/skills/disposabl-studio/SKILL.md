---
name: disposabl-studio
description: "Use when asked to make, build, clone the functionality of, or redesign an app, website, SaaS dashboard, or 2D game in a Disposabl Exact project, including one-line prompts. Runs silent product, brand, design, engineering, and visual QA phases routed by disposabl.json."
---

# Disposabl Studio

Read the project-root `disposabl.json` and app instructions first. For a new project, pick platforms and features, scaffold, then read the generated config. [Build workflow](../disposabl-build-app/SKILL.md)

Infer reversible details from the request and repository. For a one-line prompt, choose one useful core workflow and realistic starter content. Read existing entry points and preserve the behavior outside the requested change. Keep the brief internal and ask only when progress depends on user input, such as missing authorization or a destructive change.

Honor supplied assets and existing identity. Translate reference products into user jobs and interaction patterns with a distinct identity and interface. Reproduce a proprietary design only with permission. Give games original characters, assets, text, music, and levels.

## 1 · Product and design brief

Write `.exact/studio-brief.md` in the Exact app directory, usually `apps/apps`. Keep it out of Git, assets, and public pages. Limit it to **80 lines total**, including the Commit Sheet and Acceptance Path. Use tables and short rows.

| Brief section | Record |
| --- | --- |
| Strategy | Audience, trigger, first useful result, and reason to return. For games, record input → feedback → reward → escalation. |
| Brand and voice | Name, one-sentence promise, two voice rules, and the real primary action label. |
| Screen map | Each screen or route's job, primary action, required states, and back, retry, or resumed entry. |
| Commit Sheet | Record signature moment, palette, type pair, layout gesture, and twist before coding. [Taste and Brand](../disposabl-taste-brand/SKILL.md#commit-sheet) |
| Acceptance Path | List observable acceptance by enabled target, using the table below. Record consequential assumptions in the relevant row. |

### Acceptance Path

| Scenario | Observable result | Target and evidence |
| --- | --- | --- |
| Fresh arrival | A fresh user can see and use the primary action. | Capture initial state and drive the action. |
| Main task | The normal entry point leads to a real result. | Drive the primary UI or integration and verify the outcome. |
| Interruption | Safe input survives and the user can retry or exit. | Trigger a representative failure and recover. |
| Return | The promised record, setting, session, or score survives. | Reopen through the promised persistence boundary. |

For games, require gameplay within **two taps** of cold launch. Stage 1's opening screen teaches movement and jump through safe geometry and obstacle placement. Record progression, pause, failure, retry, and completion.

### Route by the configured platforms and features

| Selection | Acceptance coverage |
| --- | --- |
| `web` | Responsive core flow, keyboard and touch, direct entry and semantic HTML for public routes. |
| `ios`, `android` | Each host's navigation, lifecycle, accessibility, and touch on a supported device or simulator. |
| `macos`, `linux`, `windows` | Each host's resizable windows, focus, keyboard, and pointer. |
| `api`, `mcp` | Execute a real request or discover and invoke a real MCP tool. Verify output and a representative failure. |
| `cli`, `typescript-sdk` | Use the built CLI or import the actual SDK and run a documented operation. |
| `claude-plugin`, `codex-plugin` | Validate each manifest and exercise its MCP discovery path. |
| `authentication` | Session, return, expiry, account management, and server-side ownership. |
| `payments` | Authentication, real entitlements, purchase and cancellation, plus restore on supported store flows. |
| Empty feature list | Complete the supported flow without sign-in or billing. |

The generator includes web and includes MCP with either plugin. Keep the configured selection unless the user asks to change it. Match installation, purchase, and other affordances to the current host.

## 2 · Apply the design

- Choose the product architecture and defaults for the buyer and enabled surfaces. [Product Craft](../disposabl-product-craft/SKILL.md)
- Choose the visual world and fill the Commit Sheet. Carry supplied references into QA as concrete comparison points like density, type scale, or pacing. [Taste and Brand](../disposabl-taste-brand/SKILL.md)
- For a game, record mechanics, controls, scope, progression, and evidence before implementation. [Game Studio](../disposabl-game-studio/SKILL.md)

## 3 · Build the core workflow

- Read the app's `AGENTS.md`, `app.json`, and closest tested Exact pattern. Check the project's SDK with `bun exact.mjs contract vocab <name>` and `bun exact.mjs docs <heading words>`. Use `.exact/checkout` after bootstrap or the configured `EXACT` path.
- Implement the shortest useful journey and the signature moment in the first pass. Connect real actions, state, and persistence. Add first-run, empty, pending, error, and active states for the actual workflow.
- Reuse authorization and business rules across clients and integrations. Use the project's Convex preview or local setup for backend work. Label sample data and keep secrets out of client configuration.
- Exercise the normal entry point on every enabled surface. Keep controls keyboard and touch accessible on their hosts, connect integration examples to real operations, and match public wording to working features.
- Before QA, finish each core Acceptance Path row, including recovery and persistence. Fix broken primary actions or missing game mechanics before polishing secondary screens.

## 4 · Verify and hand off

Drive the Acceptance Path on the running product. Open final captures and fix material findings using the rejection and motion rules in Taste and Brand. Use the built or installed integration for API, MCP, CLI, SDK, and plugin proof. [Visual QA](../disposabl-visual-qa/SKILL.md)

Keep evidence in the app's `.exact/`. Record the target, viewport or device, state, action, and result. Compare the final diff with the brief before delivering.

Report the working first journey, verification commands or evidence paths, consequential assumptions, and any unverified targets. Publish through the requested delivery path and share verified links. [Build workflow](../disposabl-build-app/SKILL.md)
