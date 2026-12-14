---
date: 2026-12-14
title: Built-in daily changelog by platform
---

### web
- Added `/changelog` with per-day timelines, compact previews with expandable **Show more** controls, instant search, and platform filter pills with icons.
- Added static `/changelog/<YYYY-MM-DD>` day pages with `#<platform>` section anchors and one-click Markdown export.

### api
- Exposed automated `/changelog.md`, `/changelog.json`, `/changelog/<YYYY-MM-DD>.md`, and `Accept` header content negotiation directly from `.changelog/*.md` fragments.
