---
name: disposabl-taste-brand
description: Choose and execute a distinct visual identity, brand voice, typography, artwork, motion, and platform-native styling for a Disposabl product or game.
---

# Disposabl Taste and Brand

Read `disposabl.json` and the Studio brief. Start with what the product does, who uses it, and which devices matter. Use the brand assets or references already supplied.

## Choose an aesthetic world

Select one direction. The content and its emotional job decide the world. An existing identity takes precedence.

| Product and desired feeling | Aesthetic world | Composition and materials |
| --- | --- | --- |
| Developer tools, finance, editorial B2B · precise and credible | Swiss Editorial Precision | Strict grid, strong left alignment, spare typography, rules and tables, one high-contrast signal color. |
| Food, craft, home, wellness · human and inviting | Warm Tactile Editorial | Warm paper, generous margins, serif titles, measured color, and close product photography or illustration. |
| Productivity, utility, personal organization · calm and clear | Quiet Architectural Clarity | Clean planes, subtle depth, restrained type, room between tasks, purposeful use of empty space. |
| Audio, analytics, engineering, pro tools · responsive and exact | Hardware-Inspired Instrument | Dedicated readouts, units and ticks, tactile controls, contrast between telemetry and actions, selective status lights. |
| Arcade, casual play, creative exploration · energetic and playful | Kinetic Tactile Toybox | Bold silhouettes, colorful materials, layered scenery, squash and settle on interaction, stable and readable controls. |
| Learning, journaling, travel, narrative · curious and composed | Curated Minimalist Storybook | Chapter pacing, framed artwork, a legible expressive title face, quiet body typography, and a picture-led hierarchy. |

Write one sentence linking the selected world to the user's job.

For example, a build monitor can use a narrow status rail and a wide log pane, tabular durations, and one signal color for intervention. Let the actual build data create the visual interest.

Check the direction against the busiest real screen before committing. Use contrast, spacing, and type to sustain hierarchy with realistic lengths, values, and error messages.

## Commit Sheet

Write these five decisions into `.exact/studio-brief.md` before coding. Build the signature moment in pass 1.

| Decision | Commit to |
| --- | --- |
| Signature moment | One concrete interaction or visual unique to this product. |
| Palette | One ground, one ink, one accent, and at most two semantic colors. Write each as a `light-dark(...)` hex pair. |
| Type pair | Name the display and text faces. Record exact scale steps such as `56/40/28/18/15/13`. |
| Layout gesture | One structural move that repeats across the product. |
| Twist on the world | One deliberate departure from the chosen aesthetic world's cliché. |

### Turn the direction into reusable decisions

- Give data a readable figure style. Ship only the weights or variable families the interface uses.
- Define reading widths and line lengths for long content. Put hard limits on lines only when the whole value remains accessible.
- Pick a spacing rhythm and apply it to the relationships between groups. Tighten an internal pair and widen the boundary between distinct jobs.
- Choose one priority for the accent. Reserve independent colors for semantic statuses or the palette of the authored art.
- Define image crop and treatment for each major asset. Use the reference's intended degree of detail at the actual display size.
- Pick one behavior each for ordinary press, structural transition, and meaningful success. Use the same behaviors for equivalent actions.
- Establish a repeatable focus and selection style. Verify it against both plain and highlighted surfaces.

## Identity and language

- Keep the user's name or established brand. If unnamed, choose a short, pronounceable working name that fits the job. Treat legal availability as unknown unless verified.
- Write a promise with a concrete result. Use two voice rules that affect choices, such as “Use the names people see in their terminal” and “State the next action when a check fails.”
- Design a simple original SVG mark when a mark is needed. Draw for silhouette first. Use a deliberate optical center, consistent stroke weights, and a compact number of recognizable shapes.
- Check the mark at 16, 24, and 48 px on both schemes. Check the platform icon mask at its typical launcher size. Use the mark as source for the manifest's configured icon assets, including any required raster exports.
- Use appropriate in-product symbols and label icon-only actions. Draw original product illustrations or game assets with a shared shape language and palette. Treat stock art as content when it actually conveys something the product needs.
- Develop compact type roles for display, headings, body, labels, and numeric data. Use tabular numerals for money, score, durations, and columns that update. Give numbers clear units and appropriate precision.
- Write action labels as precise verbs and objects. Write errors with the failed operation and a useful next step. Use the project's translation catalog and verify layouts with realistic long strings.
- Remove generic promotional verbs including “Unlock,” “Supercharge,” “Elevate,” and “Seamless.” Use emoji as content only when the product calls for it. Use proper symbols or custom artwork for controls.

## Visual rejection rules

### Banned defaults

- Inter or a bare system font as the display face.
- Indigo or violet accents in the `#6366f1` family.
- Centered hero → three identical icon cards → testimonial → CTA.
- Generic `rounded-2xl` cards on a grey ground, nested cards with repeated borders, or decorative gradient blobs.
- “Get started for free” as the sole hero CTA.
- Buzzwords such as “Unlock,” “Supercharge,” “Elevate,” and “Seamless.”

### Reject at visual QA

- Placeholder art or copy, dummy statistics, decorative headings, unfinished default controls, or inconsistent type, spacing, alignment, or motion.
- Layout overflow, clipped copy or enlarged text, excessive shift, obscured controls, or undersized or overlapping targets.
- Unreadable contrast, invisible focus, confusing keyboard order, inaccessible icon names, color-only essential feedback, or accidental click-through. Give actions clear hover, focus, press, and selection states for their inputs.
- Effects that obscure critical content, collision boundaries, the HUD, or controls. Check contrast over art, glass, and game scenery.
- A candidate that fails the Distinctiveness Pass or the reduced-motion behavior below. [Visual QA](../disposabl-visual-qa/SKILL.md#distinctiveness-pass)

## Depth, motion, and host conventions

- Build a clear depth order. Use one lighting direction for illustrative art and a consistent shadow or material language. Give overlays stronger separation than ordinary content groups.
- Use motion to clarify cause and effect. Give press an immediate response, animate layout when a relationship changes, and use a purposeful entrance for high-value screens or game states.
- Keep frequent actions quick. Reserve longer transitions for deliberate reveals. Make motion interruptible where the user can reverse an action.
- **Reduced motion.** Drop decorative movement, parallax, shake, animated press scaling, and intense flashes. Keep gameplay, feedback, and progress legible through a static state change, text, color paired with another cue, or a restrained fade. Read the live `prefersReducedMotion` field from `exactViewport()` and drive the changed preference in QA.
- Use haptics for a threshold, confirmation, or hit. Make them optional or supplementary when the product repeatedly triggers them.
- **iOS and macOS.** Let platform chrome, bars, lists, sheets, and menus express Apple's interaction conventions. Reserve Liquid Glass for the functional layer on supported hosts and check contrast and fallback behavior. [Apple materials guidance](https://developer.apple.com/design/human-interface-guidelines/materials)
- **Android.** Apply Material 3 Expressive through hierarchy, component shape, tonal surfaces, and purposeful feedback. Use the host's navigation, system back, fields, and focus behavior. Verify what Exact actually renders.
- **Windows and Linux.** Design for mouse, keyboard, window resizing, visible focus, density suited to the actual work, and common menu and selection behavior. Check an actual window.
- **Web.** Use an editorial grid, semantic landmarks, responsive text measure, and authentic product evidence. Check pointer and keyboard interaction, narrow touch widths, and wide layouts.

## Exact translation adapter

Use `bun exact.mjs contract vocab <name>` and the SDK's `recipes/forma.md`, `recipes/theme.md`, `recipes/motion.md`, `recipes/web-look.md`, and `recipes/content-design.md` from the app's checkout. Keep bespoke design in content and tokens while giving ordinary controls the host's behavior.

### Tokens and controls

- Put `app.forma` beside `app.contract`. Use `-exact-secondary-label` and `-exact-secondary-background` for semantic system roles. Name brand colors and reference them directly, such as `background-color="surface.page"`.
- Pair brand colors with `light-dark(...)`. Mark fixed art or brand colors explicitly. Use `pair=` for a named foreground's background and check the pair.

```forma
forma brand

theme
  surface.page = light-dark(#faf8f3, #191815)
  text.primary = light-dark(#242018, #f3eee6) pair=surface.page
  ink.on-brand = #ffffff scheme=fixed
```

Use grouped settings with the host's adaptive appearance. Keep native control styles free of custom backgrounds, borders, and radii that override the host's intent.

```contract
component Settings
  state reminders = true
  state sounds = true
  action setReminders(on: bool)
    reminders = on
  action setSounds(on: bool)
    sounds = on
  view
    list listStyle="inset-grouped" appearance="auto"
      section
        row
          text "Reminders"
          input type="checkbox" switch checked=reminders change=setReminders aria-label="Reminders"
      section
        row
          text "Sounds"
          input type="checkbox" switch checked=sounds change=setSounds aria-label="Sounds"
```

- Use `buttonStyle="bordered-prominent"` for the native primary treatment.
- Use `buttonStyle="glass"` or `buttonStyle="prominent-glass"` on a glass button. Use `backgroundMaterial="glass"` on a custom container. Never put `backgroundMaterial="glass"` and `buttonStyle` on the same node. Check older OS versions and every enabled host for the fallback.
- Use `dialog role="alertdialog"` with an accessible name for a consequential confirmation and `destructive=true` for the destructive button.
- Use `image "symbol:<role>"` with a documented role. For a branded symbol, use an `app.forma` icon token with a cross-host SVG fallback. An Apple-only SF Symbol may render blank on web.
- Use inline `svg` for custom vector scenes and artwork. Use `font-variant-numeric="tabular-nums"` on changing numbers.
- Run `bun exact.mjs forma check .` and inspect both rendered schemes.

### Motion and haptics

- Declare `keyframes` at top level for authored entrances. Use `-exact-spring(stiffness, damping, mass)` as transition timing without a duration, for example `transition="translate -exact-spring(220, 24, 1)"`.
- Use `-exact-layout-transition="320ms ease"` and `-exact-exit-animation="leave 200ms ease-in both"` with a declared `leave` keyframe and an end. Check host support. The JS target requires literal exit and layout bindings.
- Use `-exact-press-haptic="selection"` for host touch-down feedback or `haptic("impact-light")` in an action. Keep the outcome clear on hosts without feedback.

### Keep browser-only patterns out of shared Contract

- Use admitted Exact node attributes and named styles with `class=Style`. Skip Tailwind utility strings, responsive utility prefixes, arbitrary bracket classes, and CSS framework imports.
- Keep JSX, React event handlers, DOM listeners, JS style-object spreads, and React Native camelCase styling out of Contract.
- Keep shared `.contract` portable with admitted CSS values, units, named styles, and documented style parts and selectors.
- For richer web-only marketing, use the documented web extension points. Link a bundled stylesheet through `app.json` → `host.web.head` with `rel="stylesheet"` for browser-only rules. Use the same extension for site-wide allowed links, scripts, and JSON-LD. Set route title, description, share image, and canonical in the route's Contract `head`. See the checked-out SDK's website recipe and head tags guide.

### Judge the rendered system

- Compare landing or title, a dense active state, and a secondary layout at the actual viewing size.
- Read the hierarchy without color. Restore color and check the accent's purpose and semantic cues.
- Check an image crop, mark, icon, and numerals on each supported appearance. Fix any element that relies on a particular background to be legible.
- Drive a repeated interaction and a reversal. Confirm the feedback remains clear while moving quickly and when reduced motion is enabled.
- Inspect the busiest error, selected, and pressed treatments over real content, where embellishment can obscure feedback.
- Compare native chrome, content layout, and keyboard or touch feedback on the enabled hosts before calling the system coherent.

Open the resulting views in [disposabl-visual-qa](../disposabl-visual-qa/SKILL.md) and compare them against the chosen world's composition, type, color, and interaction rules.
