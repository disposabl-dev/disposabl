import type { SkillRecord } from "libfx/skills";

export const DEFAULT_SKILLS: readonly SkillRecord[] = [
  {
    name: "disposabl-workflow",
    description: "Create, preview, test, and deploy cross-platform One + Convex apps with the Disposabl CLI.",
    instructions: [
      "# Disposabl App Workflow",
      "- Check existing repos and workspaces first with `bash` (`ls`, `git status`).",
      "- Use `disposabl` CLI (already authenticated via `DISPOSABL_API_KEY` and `DISPOSABL_API_ORIGIN`) to create apps, link previews, and check deployments.",
      "- Use `one` for cross-platform web/iOS/Android/macOS builds and `convex` (authenticated via `CONVEX_ACCESS_TOKEN` when connected) for backend codegen and deployment.",
      "- Always run typecheck, lint, and tests before reporting completion.",
    ].join("\n"),
  },
  {
    name: "android-emulator-qa",
    description: "Verify Android builds on the sandbox's dual Android 17 emulators and inspect screenshots visually.",
    instructions: [
      "# Android Emulator QA",
      "- Two headless Android 17 emulators (`emulator-5554`, `emulator-5556`) auto-start in the sandbox.",
      "- Run `wait-for-emulators` before invoking `adb`.",
      "- Install and launch the APK via `adb -s emulator-5554 install -r <apk>` and `adb -s emulator-5554 shell monkey -p <pkg> 1`.",
      "- Capture screenshots with `adb -s emulator-5554 exec-out screencap -p > /tmp/screen.png`, then call `read_file` on `/tmp/screen.png` to visually inspect layout, typography, spacing, and contrast.",
    ].join("\n"),
  },
  {
    name: "ui-design-craft",
    description: "Mobile and web UI design craft: focused hierarchy, minimal copy, native patterns, and visual verification.",
    instructions: [
      "# UI Design Craft",
      "- Keep screens calm and focused: short labels, clear hierarchy, generous breathing room, and no walls of instructional text.",
      "- Design full end-to-end flows so every button, tab, modal, empty state, and back action works seamlessly.",
      "- Ensure touch targets are at least 44x44 pt on mobile and responsive across narrow phones, foldables, and desktop.",
      "- Always capture and visually inspect screenshots with `read_file` before declaring UI work done.",
    ].join("\n"),
  },
];
