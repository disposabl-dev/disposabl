import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildFilteredMarkdown,
  filterChangelogDays,
  parseInlineMarkdown,
  sliceDayPreview,
} from "../../disposabl-kit/client/changelog/helpers";
import {
  buildChangelogDocument,
  collectChangelog,
  parseChangelogFragment,
  writeChangelogGenerated,
} from "../../disposabl-kit/scripts/changelog-build";
import { resolveChangelogResponse, selectChangelogFormat } from "../../disposabl-kit/server/lib/changelog";

describe("changelog build, filtering, and HTTP endpoints", () => {
  test("groups same-day fragments by date and platform and omits empty platforms", () => {
    const dir = mkdtempSync(join(tmpdir(), "disposabl-changelog-test-"));
    try {
      mkdirSync(join(dir, ".changelog"), { recursive: true });
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({ name: "Acme", id: "dev.acme.app", scheme: "acme", platforms: ["web", "ios", "android", "macos"] }),
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-14-pr-1.md"),
        "---\ndate: 2026-12-14\nplatforms: [web, ios]\ntitle: Theme switcher\n---\n- Added light and dark mode toggle.\n",
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-14-pr-2.md"),
        "---\ndate: 2026-12-14\n---\n### web\n- Faster initial page load.\n\n### api\n- Added cursor pagination.\n",
      );
      writeFileSync(
        join(dir, ".changelog/2026-12-12-launch.md"),
        "---\ndate: 2026-12-12\nplatforms: [web]\n---\n- Initial web launch.\n",
      );
      writeFileSync(join(dir, ".changelog/README.md"), "# Ignored readme\n");

      const doc = collectChangelog(dir);
      expect(doc.appName).toBe("Acme");
      expect(doc.days.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-12"]);
      expect(doc.days[0].label).toBe("Dec 14, 2026");
      expect(doc.platforms.map((p) => p.platform)).toEqual(["web", "ios", "api"]);
      expect(doc.totalChanges).toBe(5);
      expect(doc.markdown).toContain("## Dec 14, 2026");
      expect(doc.markdown).toContain("### Web (`/changelog/2026-12-14#web`)");

      const genPath = join(dir, "packages/disposabl-kit/changelog.generated.ts");
      writeChangelogGenerated(dir, { outputPath: genPath });
      expect(readFileSync(genPath, "utf8")).toContain('"appName": "Acme"');
      // Idempotent second write preserves generated output cleanly.
      writeChangelogGenerated(dir, { outputPath: genPath });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("parses platform aliases, multiline YAML lists, and filename date fallback", () => {
    const entries = parseChangelogFragment(
      "---\nplatforms:\n  - mac\n  - sdk\n  - rest\n---\n- Unified token refresh.\n",
      { filename: "2026-12-04-tokens.md", fallbackDate: "2026-12-01" },
    );
    expect(entries.map((e) => [e.date, e.platform])).toEqual([
      ["2026-12-04", "macos"],
      ["2026-12-04", "typescript-sdk"],
      ["2026-12-04", "api"],
    ]);
  });

  test("resolves HTML, Markdown, JSON, day routes, content negotiation, and 404s", async () => {
    const doc = buildChangelogDocument(
      [
        { date: "2026-12-14", platform: "web", bullets: ["Added daily changelog."] },
        { date: "2026-12-14", platform: "ios", bullets: ["Refreshed sign-in sheet."] },
      ],
      { appName: "RouteApp" },
    );
    const readHtml = async (assetPath) =>
      new Response(`<!doctype html><html><body>rendered:${assetPath}</body></html>`, { status: 200 });

    expect([
      selectChangelogFormat("text/html"),
      selectChangelogFormat("text/markdown"),
      selectChangelogFormat("application/json"),
    ]).toEqual(["html", "markdown", "json"]);

    const htmlRes = await resolveChangelogResponse("/changelog", "text/html", doc, readHtml);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Vary")).toBe("Accept");
    expect(await htmlRes.text()).toContain("rendered:/changelog.html");

    const mdRes = await resolveChangelogResponse("/changelog", "text/markdown", doc, readHtml);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(await mdRes.text()).toContain("## Dec 14, 2026");

    const jsonRes = await resolveChangelogResponse("/changelog.json", null, doc, readHtml);
    expect((await jsonRes.json()).platforms.map((p) => p.platform)).toEqual(["web", "ios"]);

    const dayHtmlRes = await resolveChangelogResponse("/changelog/2026-12-14", "text/html", doc, readHtml);
    expect(dayHtmlRes.status).toBe(200);
    expect(await dayHtmlRes.text()).toContain("rendered:/changelog/2026-12-14.html");

    const dayMdRes = await resolveChangelogResponse("/changelog/2026-12-14.md", null, doc, readHtml);
    expect(await dayMdRes.text()).toContain("Refreshed sign-in sheet.");

    const dayJsonRes = await resolveChangelogResponse("/changelog/2026-12-14.json", null, doc, readHtml);
    expect((await dayJsonRes.json()).date).toBe("2026-12-14");

    expect((await resolveChangelogResponse("/changelog/2020-01-01", "text/html", doc, readHtml)).status).toBe(404);
    expect((await resolveChangelogResponse("/changelog/../secret", "text/html", doc, readHtml)).status).toBe(404);
  });

  test("filters by platform and query, slices per-day previews, and parses safe inline markdown", () => {
    const doc = buildChangelogDocument(
      [
        {
          date: "2026-12-14",
          platform: "web",
          title: "Changelog",
          bullets: ["Added `/changelog` search.", "Added **platform icons**.", "Added copy button."],
        },
        {
          date: "2026-12-14",
          platform: "ios",
          bullets: ["Improved offline sync.", "Reduced cold start time."],
        },
        {
          date: "2026-12-14",
          platform: "macos",
          bullets: ["Packaged signed DMG releases."],
        },
      ],
      { appName: "Disposabl" },
    );

    const allFiltered = filterChangelogDays(doc.days, "", "");
    expect(allFiltered).toHaveLength(1);
    expect(allFiltered[0].changeCount).toBe(6);

    const collapsed = sliceDayPreview(allFiltered[0].groups, 4, false);
    expect(collapsed.shownBullets).toBe(4);
    expect(collapsed.hiddenBullets).toBe(2);
    expect(collapsed.visibleGroups.map((g) => [g.platform, g.changeCount])).toEqual([
      ["web", 3],
      ["ios", 1],
    ]);
    expect(collapsed.hiddenPlatforms.map((p) => p.platform)).toEqual(["macos"]);

    const expanded = sliceDayPreview(allFiltered[0].groups, 4, true);
    expect(expanded.shownBullets).toBe(6);
    expect(expanded.hiddenBullets).toBe(0);

    const searchFiltered = filterChangelogDays(doc.days, "", "dmg");
    expect(searchFiltered).toHaveLength(1);
    expect(searchFiltered[0].groups.map((g) => g.platform)).toEqual(["macos"]);

    const md = buildFilteredMarkdown("Disposabl", searchFiltered);
    expect(md).toContain("### macOS (`/changelog/2026-12-14#macos`)");
    expect(md).toContain("- Packaged signed DMG releases.");

    const tokens = parseInlineMarkdown(
      "Added `/changelog` with **icons**, [docs](https://disposabl.dev), and [bad](javascript:alert(1)).",
    );
    expect(tokens.some((t) => t.kind === "code" && t.value === "/changelog")).toBe(true);
    expect(tokens.some((t) => t.kind === "strong" && t.value === "icons")).toBe(true);
    expect(tokens.some((t) => t.kind === "link" && t.href === "https://disposabl.dev")).toBe(true);
    expect(tokens.some((t) => t.kind === "link" && t.href.startsWith("javascript:"))).toBe(false);
  });
});
