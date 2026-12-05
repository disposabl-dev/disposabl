# Prompt attachment preview verification

[PR #33](https://github.com/disposabl-dev/disposabl/pull/33) · [Deployed preview](https://disposabl--pr-33.disposabl.xyz/)

The native binaries contain the feature source at `156a792`. Android and iOS were driven on linked devices. The Mac scenario ran in E2E's native desktop engine.

| Target | Observed result | Evidence |
| --- | --- | --- |
| Android 15 emulator | E2E launched the APK and found the attachment control. Agent-device selected the fixture in Documents, showed its filename next to the prompt, and removed it. | [Android screenshot](android-file-selected.png) |
| iOS 27.2 simulator | E2E launched the simulator app and found the attachment control. Agent-device selected the fixture from Files, showed its filename next to the prompt, and removed it. | [iOS screenshot](ios-file-selected.png) |
| macOS | E2E launched the app, selected a file from the system open panel, confirmed its filename, and removed it. | [Mac screenshot](macos-file-selected.png) |
| Windows and Linux | Runtime verification pending on both target hosts. | |

The web workflow tests desktop and phone widths against the exact PR base checkout and the deployed URL. Open the **Preview verification (web)** check on the current PR for video, screenshots, and the HTML reports.

`bun exact.mjs verify web` ran against the base and candidate locally. All four driven tests passed in both. The candidate removed the composer control overlap. The independent contract check reproduced the same existing sign-in dialog assertion failure on both revisions.

The fixture remains in the prompt draft. The landing prompt leads into onboarding. Native proof here covers installed builds. OTA proof requires a compatible installed binary and a confirmed update release ID.
