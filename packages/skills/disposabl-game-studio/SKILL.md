---
name: disposabl-game-studio
description: "Build playable 2D games in Disposabl Exact with multi-stage scrolling levels, generated WAV audio + sequencer music, 5-plane parallax SVG art, tuned physics, and dual touch/keyboard controls."
---

# Disposabl Game Studio

Read `disposabl.json` and the Studio brief. Inventory mechanics, controls, goals, failure, and progression before coding. Give each core mechanic an authored encounter and an acceptance check. Build one playable encounter first, then finish the full progression.

For a reference title, deliver reference-class feel and structure through an original hero, enemies, power-ups, block designs, world names, music, and levels. Use original symbols, silhouettes, and environment shapes throughout. Keep trademarked names, likenesses, signature block glyphs, iconic pipe shapes, and recognizable power-up designs out of the game. In handoff, describe the original world, characters, and art positively.

## Scrolling platformer release gates

- **Parity pack.** Include hit-from-below collectible blocks, blocks that break when powered up, a growth pickup that shrinks the player on hit instead of killing them, a ranged pickup, and a timed invincibility pickup. Ship stompable walkers, a kickable shelled enemy, a flying or jumping enemy, pits, moving platforms, and a goal with a height bonus. Add a stage timer, lives, an extra life every 100 collectibles, and at least one hidden bonus area per stage.
- **Level scale.** Author ASCII tilemap rows in a typed data file with the legend at the top. Ship at least four themed stages, including three distinct worlds and a finale or boss, plus a stage-select or world map. Each stage spans at least 180 tiles, about ten or more screens. Give each stage teach → test → twist → payoff, a midpoint checkpoint, a distinct enemy mix, and a secret. Stage 1's opening geometry teaches movement and jump safely. Reach play within two taps of cold launch.
- **Camera.** Cull tile columns and visible entities to the camera bounds plus two columns on each side. Keep the camera within level bounds with a dead zone or look-ahead. Keep camera effects out of collision and input coordinates.

### Physics starting values for a 16-unit tile

| Parameter | Baseline |
| --- | --- |
| Walk / run | 5.5 / 9 tiles/s. Ground acceleration to target in 0.35 s, skid deceleration ×2, air control 65%. |
| Jump | Apex 4.5 tiles held / 1.5 tapped. Release cuts upward `vy` to `vy * 0.45`. Run jump adds 0.75 tile. |
| Gravity | ×1 rising, ×1.8 falling or after release, terminal 18 tiles/s. Apex gravity ×0.5 while `abs(vy) < 1.5` tiles/s and Jump is held. |
| Forgiveness | 90 ms coyote time, 120 ms jump buffer, corner correction up to 4 world units. |
| Contact | Stomp bounce at 60% of jump launch speed with 40 ms hit-stop. Damage gives 1.2 s of invulnerability. |

Tune against play on the target device. Try short and long presses, reversal, ledge timing, corner overlap, and simultaneous hits. Resolve contacts in logical world units and score each pickup or stomp once.

## Simulation and art

- Use one simulation owner in the standard `app.contract` and `app.ts` path. Gate `every(frame, step)` to active foreground play and suspend it on pause or focus loss. Sample `performanceNow()` in milliseconds, accumulate elapsed time, and consume fixed `1000 / 60` ms physics steps with bounded catch-up. Reset the frame stamp and backlog on resume. Update the HUD only when a displayed value changes.
- Render culled SVG art at 60 fps on the busiest encounter. Bound particles and score popups. Keep stable view keys and use an aspect-preserving camera. Measure frame pacing on the target.
- Use at least five parallax depth planes. Build sky gradient and sun/moon (0.0), far silhouettes (0.15), rim-lit hills or architecture (0.4), near flora or lamps (0.75), the gameplay plane (1.0), and sparse non-occluding foreground tufts (1.25). Desaturate and lighten distant planes. Give gameplay the strongest saturation and readable silhouettes.
- Draw original sprites in two or three tones with a 1.5-unit dark outline and an eye readable at 24 px. Key at least four run frames plus idle, jump, fall, skid, hurt, and celebrate. Squash to 1.15×0.85 on landing and stretch to 0.9×1.1 at takeoff. Texture tiles with a top highlight, bottom shade, and motif. Use paths and shapes that read at play scale.
- Apply the motion and art criteria in [Taste and Brand](../disposabl-taste-brand/SKILL.md#visual-rejection-rules).

## Touch and keyboard

Default to landscape. Letterbox the world in portrait and reserve a full control band underneath it. Keep the bottom 20% of the **world** clear of control overlays in both orientations. Respect safe areas. Anchor the direction pads to bottom left and the action cluster to bottom right, with Run/Action above and left of Jump. Use 72 pt direction and action targets and an 88 pt Jump target, 35% rest / 70% pressed opacity, and 0.94 pressed scale under standard motion. Give pads accessible names and SVG glyphs.

This layout example keeps a stable root, renders a world above the pads, and tracks a hold by **(control, pointerId)**. Connect its held actions and jump timestamp to the simulation's input owner.

```contract
shape GameViewport
  pointer: string
  prefersReducedMotion: bool

shape Contact
  control: string
  id: number

style Pad
  display="flex" align-items="center" justify-content="center" border-radius=36 background-color="light-dark(#101820, #111923)" touch-action="none" flex-shrink=0

component TouchControls
  resource viewport = exactViewport() as shape GameViewport
  state contacts: Contact[] = []
  state jumpRequestedAt = -1
  derive held = contacts.map(c => c.control)
  action hold(control: string, e: PointerEvent)
    if e.button == 0 and contacts.filter(c => c.control == control and c.id == e.pointerId).length == 0
      contacts = contacts.concat([Contact(control=control, id=e.pointerId)])
      if control == "jump"
        jumpRequestedAt = performanceNow()
  action release(control: string, e: PointerEvent)
    contacts = contacts.filter(c => c.control != control or c.id != e.pointerId)
  view
    column width="100%" height="100%" background-color="light-dark(#253847, #1b2b36)"
      box flex=1 min-height=0 overflow="hidden"
        svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid meet" width="100%" height="100%" aria-label="Playfield"
          path d="M0 144 Q70 94 140 136 T320 128 V180 H0 Z" fill="#698780"
      if viewport.pointer == "coarse"
        row width="100%" height=104 flex-shrink=0 align-items="flex-end" justify-content="space-between"
          row gap=8
            box class=Pad width=72 height=72 role="button" aria-label="Move left" testId="left" opacity=(held.includes("left") ? 0.7 : 0.35) scale=(held.includes("left") and not viewport.prefersReducedMotion ? 0.94 : 1) pointerdown=hold("left") pointerup=release("left")
              svg viewBox="0 0 32 32" width=32 height=32 aria-hidden=true
                path d="M21 6 L11 16 L21 26" fill="none" stroke="#ffffff" stroke-width=4
            box class=Pad width=72 height=72 role="button" aria-label="Move right" testId="right" opacity=(held.includes("right") ? 0.7 : 0.35) scale=(held.includes("right") and not viewport.prefersReducedMotion ? 0.94 : 1) pointerdown=hold("right") pointerup=release("right")
              svg viewBox="0 0 32 32" width=32 height=32 aria-hidden=true
                path d="M11 6 L21 16 L11 26" fill="none" stroke="#ffffff" stroke-width=4
          row height=104 gap=8 align-items="flex-end"
            box class=Pad width=72 height=72 align-self="flex-start" role="button" aria-label="Run or use power" testId="run" opacity=(held.includes("run") ? 0.7 : 0.35) scale=(held.includes("run") and not viewport.prefersReducedMotion ? 0.94 : 1) pointerdown=hold("run") pointerup=release("run")
              svg viewBox="0 0 32 32" width=32 height=32 aria-hidden=true
                path d="M18 2 L6 18 H15 L13 30 L26 13 H17 Z" fill="#ffffff"
            box class=Pad width=88 height=88 role="button" aria-label="Jump" testId="jump" opacity=(held.includes("jump") ? 0.7 : 0.35) scale=(held.includes("jump") and not viewport.prefersReducedMotion ? 0.94 : 1) pointerdown=hold("jump") pointerup=release("jump")
              svg viewBox="0 0 32 32" width=36 height=36 aria-hidden=true
                path d="M6 16 L16 6 L26 16 M16 6 V26" fill="none" stroke="#ffffff" stroke-width=4
```

- iOS can assign the same pointer ID on different nodes. Supply the control to both bindings. Exact delivers `pointerup` for lift and cancellation, including outside the original pad. Use `pointermove` for slide behavior. Use only Exact's supported bindings and omit `pointercancel`.
- **Android painted canvas.** Ordinary sibling Contract views lose the first contact on a second finger. A single coordinate-bucketed `box` with `pointerdown`, `pointermove`, and `pointerup` is a candidate only if the actual Android build proves it receives both contacts. Bucket by coordinates on a unified touch overlay that demonstrably retains each pointer, or use the documented Exact game surface when the painted path drops contacts. Check the running APK by holding movement and repeatedly tapping Jump/Action, releasing in both orders, dragging outside, and interrupting the app. Use the same chord on iOS and mobile web.
- Bind `key=keyDown` and `keyup=keyUp` to `(k: string, e: KeyboardEvent)` on a focusable gameplay surface. Test arrows, Space, a run/action key, Pause, and Retry. Use `e.code` for physical mappings, ignore repeats for one-shot actions, and prevent defaults only for handled game keys while focused. Merge touch and keyboard holds independently. Clear both and reset buffered edges on scene change, pause, focus loss, background, and round end. Offer keyboard and accessible activation paths.

## Required sound and music

Ship jump, land, coin, stomp, bump, hurt, powerup, clear, and gameover effects plus looping three-track chiptune on audio hosts. A player mute toggle is optional. Use this starting `apps/apps/scripts/gen-sfx.ts`. Run `bun scripts/gen-sfx.ts` from `apps/apps`, commit the generator and the WAVs it writes to `apps/apps/assets/`, and keep the existing `scripts/locales.mjs` build hook. Extend the existing hook with an orchestrating script only if generation must run at build time.

```ts
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const rate = 22050;
const directory = join(import.meta.dir, "../assets");
await mkdir(directory, { recursive: true });
const cues: Record<string, [startHz: number, endHz: number, seconds: number]> = {
  jump: [260, 660, .15], land: [145, 58, .09], coin: [880, 1320, .13],
  stomp: [190, 75, .12], bump: [220, 130, .08], hurt: [410, 140, .22],
  powerup: [330, 990, .32], clear: [440, 880, .45], gameover: [330, 82, .55],
  "lead-root": [523.25, 523.25, .18], "lead-major": [659.25, 659.25, .18],
  "lead-minor": [622.25, 622.25, .18], bass: [130.81, 130.81, .22], tick: [2200, 260, .05],
};
for (const [name, [startHz, endHz, seconds]] of Object.entries(cues)) {
  const frames = Math.round(seconds * rate);
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // Mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / rate;
    const cycles = startHz * time + (endHz - startHz) * time ** 2 / (2 * seconds);
    const square = cycles % 1 < .5 ? 1 : -1;
    const envelope = Math.min(1, time / .005) * (1 - time / seconds) ** 2;
    wav.writeInt16LE(Math.round(11000 * square * envelope), 44 + frame * 2);
  }
  await Bun.write(join(directory, `${name}.wav`), wav);
}
```

Declare each shipped asset with a top-level `sound "assets/…"`. Call `playSound("assets/jump.wav", gain=0.55)` at the accepted jump edge. Give other cues their own event edges. Start playback on a tap or key in web, gate the sequence to active play, and key it by stage music variant. Keep the positional field order in the SDK's sequencer recipe.

```contract
sound "assets/jump.wav"
sound "assets/lead-root.wav"
sound "assets/lead-major.wav"
sound "assets/lead-minor.wav"
sound "assets/bass.wav"
sound "assets/tick.wav"

shape Step
  beat: number
  src: string
  gain: number
  group: string
  note: number
  velocity: number
  channel: number
  duration: number
  haptic: string

shape Track
  beats: number
  loops: number
  offset: number
  output: string
  steps: Step[]

fn cue(beat: number, src: string, gain: number): Step = Step(beat=beat, src=src, gain=gain, group="", note=-1, velocity=100, channel=0, duration=0.25, haptic="")
fn lane(steps: Step[]): Track = Track(beats=4, loops=0, offset=0, output="", steps=steps)

component StageAudio
  state playing = false
  state underground = false
  derive third = underground ? "assets/lead-minor.wav" : "assets/lead-major.wav"
  derive melody = lane([cue(0, "assets/lead-root.wav", 0.24), cue(0.5, third, 0.2), cue(1.5, third, 0.22), cue(3, "assets/lead-root.wav", 0.2)])
  derive bass = lane([cue(0, "assets/bass.wav", 0.24), cue(2, "assets/bass.wav", 0.24)])
  derive rhythm = lane([cue(0.5, "assets/tick.wav", 0.12), cue(1.5, "assets/tick.wav", 0.12), cue(2.5, "assets/tick.wav", 0.12), cue(3.5, "assets/tick.wav", 0.12)])
  sequence music when playing key=(underground ? "underground" : "overworld")
    play([melody, bass, rhythm], bpm=120)
  action start(minor: bool)
    underground = minor
    playing = true
  action jump
    playSound("assets/jump.wav", gain=0.55)
  view
    row
      button "Overworld" press=start(false) testId="overworld"
      button "Underground" press=start(true) testId="underground"
      button "Test jump cue" press=jump testId="jump-cue"
```

Listen and check dispatch on actual audio hosts. On Linux and Windows targets that record events without playback, verify dispatch and visual feedback. Use supported haptics for impact or success and verify any mute preference across restart.

## Complete and verify the loop

Show live objective, score, timer, lives, and pause. Freeze progression on pause and offer Resume and Restart or Exit. Stage clear shows the earned result and next stage. Game over gives the cause, best score, and one-tap retry. Persist the best score and reset per-run input, timers, entities, score, and collision flags. Play through completion, lose and retry, then relaunch and verify the saved record and progression. [Visual QA](../disposabl-visual-qa/SKILL.md)
