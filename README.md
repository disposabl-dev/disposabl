# Mode toggle preview verification

[PR #29](https://github.com/disposabl-dev/disposabl/pull/29) · [Deployed preview](https://disposabl--pr-29.disposabl.xyz/) · [Deploy run](https://github.com/disposabl-dev/disposabl/actions/runs/47540410435)

The current production build at `20c05d2` is the baseline. The PR head is `74821a2` and GitHub deployed its merge commit `c2f54b5`. Captures come from an actual browser with an isolated preview account for signed-in checks.

| Scenario | Result | Evidence |
| --- | --- | --- |
| Desktop landing at 1280 × 800 | PASS. System, Light, and Dark update the page and selected button. The control sits left of Download. The baseline has an Appearance dropdown at the same width. | [Baseline, Dark](before-desktop-dark.png) · [Preview, Dark](after-desktop-dark.png) · [Preview, Light](after-desktop-light.png) |
| Phone-width landing at 390 × 844 | PASS. Appearance is to the left of the three-option dropdown. All choices respond and the page fits the viewport. | [Phone preview](after-phone-dark.png) |
| Downloads and reload | PASS. Dark stays selected and the page stays dark after opening Downloads and reloading. | [Observed state](results.json) |
| Signed-in desktop sidebar | PASS. The segmented control sits 16 CSS pixels from the bottom. Selecting Dark updates the page. | [Screenshot](after-desktop-sidebar.png) · [Interaction recording](desktop-sidebar-switching.mp4) |
| Signed-in phone menu | PASS. The dropdown is at the bottom and changing it to Light updates the page. | [Screenshot](after-phone-menu.png) |
| Native builds | UNVERIFIED. The PR deploy provides web, API, and MCP. | [Deploy run](https://github.com/disposabl-dev/disposabl/actions/runs/47540410435) |

Eight Exact web contract tests also passed. Browser assertions are in [results.json](results.json).
