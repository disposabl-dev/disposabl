import { expect, test } from "bun:test";
import { createStarter as createBase } from "create-disposabl-app/starter.mjs";
import { createStarter } from "../starter/generate";
import { normalizeOptions } from "../starter/options";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import { internalAction } from "../convex/_generated/server";
import { v } from "convex/values";
import schema, { deploymentPlatforms } from "../convex/schema";

const app = { name: "Paper Kite", slug: "paper-kite" };

test("Web remains required and existing starters are unchanged", () => {
  expect(normalizeOptions().platforms).toEqual(["web"]);
  for (const platforms of [[], ["ios", "android", "macos"], ["api", "mcp"]]) {
    const args = { ...app, platforms };
    expect(createStarter(args)).toEqual(createBase(args));
  }
  expect(() => normalizeOptions({ platforms: ["sdk", "invalid"] })).toThrow();
  expect(() => normalizeOptions({ platforms: ["cli"], features: ["invalid"] })).toThrow();
});

test("the app and starter retain all requested targets in canonical order", () => {
  const platforms = [...deploymentPlatforms].reverse().concat("cli");
  const options = normalizeOptions({ platforms, features: [] });
  expect(options).toEqual({ platforms: [...deploymentPlatforms], features: ["authentication"] });
  const files = createStarter({ ...app, ...options }, "https://example.convex.site");
  expect(JSON.parse(files["disposabl.json"])).toEqual(options);
  expect(files[".disposabl-app"]).toBe(app.slug + "\n");
  expect(files["cli/index.mjs"]).toContain("../sdk/index.mjs");
});

for (const target of ["cli", "sdk", "claude-plugin", "codex-plugin"]) {
  test(target + " generates just the selected client with authenticated transport", () => {
    const files = createStarter({ ...app, platforms: [target], features: [] });
    const config = JSON.parse(files["disposabl.json"]);
    expect(config).toEqual({ platforms: ["web", target], features: ["authentication"] });
    expect(files["convex/profile/internal.ts"]).toBeDefined();
    expect(Boolean(files["cli/index.mjs"])).toBe(target === "cli");
    expect(Boolean(files["sdk/index.mjs"])).toBe(target === "sdk");
    const plugins = Object.keys(files).filter(path => path.endsWith("/plugin.json"));
    if (target.endsWith("-plugin")) {
      const root = "plugins/" + target;
      expect(plugins).toEqual([root + "/." + target + "/plugin.json"]);
      expect(JSON.parse(files[plugins[0]]).name).toBe(app.slug);
      expect(files[root + "/skills/profile/SKILL.md"]).toContain("profile_me");
      expect(files["README.md"]).toContain("/api/mcp");
    } else {
      expect(plugins).toEqual([]);
      expect(files[target === "sdk" ? "sdk/index.mjs" : "cli/client.mjs"]).toContain("/api/profile/me");
    }
  });
}

test("the create mutation saves Web and the exact set of requested clients", async () => {
  const provision = internalAction({
    args: { appId: v.id("apps") },
    returns: v.null(),
    handler: () => null,
  });
  const t = convexTest(schema, {
    "./_generated/api.ts": () => import("../convex/_generated/api"),
    "./apps/internal.ts": () => import("../convex/apps/internal"),
    "./apps/actions/run.ts": async () => ({ provision }),
  });
  const userId = await t.run(async ({ db }) => {
    const userId = await db.insert("users", {});
    await db.insert("connections", {
      userId, github: { owner: "sample", installationId: "1" },
      convex: { teamId: 1, sealedAccessToken: "fixture" },
    });
    return userId;
  });
  const appId = await t.mutation(internal.apps.internal.create, {
    userId,
    name: app.name, platforms: ["codex-plugin", "sdk", "cli", "claude-plugin", "sdk"],
  });
  const saved = await t.run(({ db }) => db.get("apps", appId));
  expect(saved?.platforms).toEqual(["web", "cli", "sdk", "claude-plugin", "codex-plugin"]);
  expect(saved?.features).toContain("authentication");
  await t.finishAllScheduledFunctions(() => {});
});
