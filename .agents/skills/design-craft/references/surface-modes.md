# Surface Modes & Polish Checklist

## Choosing the Right Mode

| Mode | Typical Surfaces | Visual Direction |
| --- | --- | --- |
| **Operate** | Apps, dashboards, settings, editors, mobile & Mac screens | Calm, high-clarity, low-text, strict native chrome (`<Tabs>`, `<Stack.Header>`, `@disposabl/kit/client/ui`), grouped lists over boxed cards, one primary action per screen. |
| **Read** | Docs, changelog, articles, legal pages | Generous vertical rhythm, 60–75ch line length, clean heading hierarchy (more space above than below), zero competing side chrome. |
| **Persuade** | Landing pages, pricing, feature tours | One unmistakable focal point above the fold, real product previews over generic mockups, crisp single-line CTA, deliberate light/dark craft, zero feature-card grid spam. |
| **Experience** | 3D/2D games, media galleries, live canvases | Full-bleed viewport (`Screen scroll={false}`), minimal translucent floating HUD (<=15% screen area), icon-only controls during active play. |

## Copy & Micro-Interaction Craft

- **Buttons name the action**: Prefer `Save changes`, `Create project`, `Delete domain` over vague `Submit`, `OK`, or `Click here`.
- **Errors explain recovery**: State what happened and what to do next in one short sentence (`Couldn't reach the server. Check your connection and try again.`).
- **Empty states earn action**: One quiet icon + 3–5 word title + 1 short line + single primary `<Button>` (`EmptyState`). Never show a blank white box or a wall of onboarding tips.
- **Destructive actions confirm natively**: Always use `<AlertDialog destructive />` with a verb-specific `confirmLabel` (`Delete project`, not `Yes`).

## Final Pre-Ship Polish Pass

Before committing UI work, verify every screen in **both light and dark mode** at `390px` (mobile) and `1440px` (desktop):
1. **Hierarchy**: Does your eye land on the single primary focus in <1 second?
2. **Alignment & rhythm**: Every margin, gap, and padding sits on the 4px grid; nested radii obey `inner = outer - padding`.
3. **No clipping or wrapping bugs**: Zero horizontal overflow, zero truncated titles, zero 2-line wrapped pill badges, zero cramped inputs (`minWidth: 0` on flex children).
4. **Native fidelity**: Mobile uses real `<Tabs>` + `<Stack.Header>` + `one/ios` / `one/android` / `@disposabl/kit/client/ui`; macOS uses `one/macos` + `UI.Glass` + `_desktop.ts` / `_commands.ts`.
5. **Motion & frame budget**: Keep scroll containers smooth (60fps, 0% slow frames in `one verify --fps`); avoid main-thread CSS transitions on `background-color`, `width`, `height`, or `box-shadow`.
