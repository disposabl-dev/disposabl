import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error `@disposabl/kit/canvas/planner` ships as ESM `.mjs` without `.d.ts`.
import { buildSyncPlan } from "@disposabl/kit/canvas/planner";
import {
  hasStoredConvexSession,
  isSyntheticCanvasAccount,
} from "../apps/app/lib/authSession";

describe("Canvas auth hydration & synthetic session helpers", () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
  });

  test("hasStoredConvexSession detects namespaced JWT or refresh token safely", () => {
    const store = new Map<string, string>();
    const fakeWindow: Record<string, unknown> = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
      },
    };
    fakeWindow.self = fakeWindow;
    fakeWindow.top = fakeWindow;
    (globalThis as Record<string, unknown>).window = fakeWindow;

    const url = "https://demo-canvas.convex.cloud";
    const suffix = url.replace(/[^a-zA-Z0-9]/g, "");

    expect(hasStoredConvexSession(url)).toBe(false);
    expect(hasStoredConvexSession(undefined)).toBe(false);

    store.set(`__convexAuthJWT_${suffix}`, "jwt-token");
    expect(hasStoredConvexSession(url)).toBe(true);
    expect(hasStoredConvexSession(`${url}/`)).toBe(true);
    expect(hasStoredConvexSession("https://other.convex.cloud")).toBe(false);

    store.clear();
    store.set(`__convexAuthRefreshToken_${suffix}`, "refresh-token");
    expect(hasStoredConvexSession(url)).toBe(true);

    // Embedded iframes disable live Convex auth and must never report a stored session.
    fakeWindow.top = {};
    expect(hasStoredConvexSession(url)).toBe(false);

    // Restricted browser storage policies can throw on window.localStorage property access.
    const throwingWindow: Record<string, unknown> = {};
    throwingWindow.self = throwingWindow;
    throwingWindow.top = throwingWindow;
    Object.defineProperty(throwingWindow, "localStorage", {
      get() {
        throw new Error("SecurityError: storage blocked");
      },
    });
    (globalThis as Record<string, unknown>).window = throwingWindow;
    expect(hasStoredConvexSession(url)).toBe(false);
  });

  test("isSyntheticCanvasAccount only matches dev Canvas synthetic emails", () => {
    expect(isSyntheticCanvasAccount("canvas-signed-in-abc@canvas.disposabl.local")).toBe(true);
    expect(isSyntheticCanvasAccount("CANVAS-USER@CANVAS.DISPOSABL.LOCAL")).toBe(true);
    expect(isSyntheticCanvasAccount("alice@disposabl.dev")).toBe(false);
    expect(isSyntheticCanvasAccount("canvas@canvas.disposabl.local.evil.com")).toBe(false);
    expect(isSyntheticCanvasAccount(null)).toBe(false);
    expect(isSyntheticCanvasAccount(undefined)).toBe(false);
  });

  test("disposabl.json canvas config schedules only real native routes on macOS/mobile", () => {
    const root = join(import.meta.dir, "..");
    const manifest = JSON.parse(readFileSync(join(root, "disposabl.json"), "utf8")) as {
      canvas?: {
        routes?: Array<string | { route: string; label?: string; platforms?: string[] }>;
        exclude?: string[];
      };
    };
    expect(manifest.canvas?.routes).toEqual([
      "/?demo=1",
      {
        route: "/?settings=1",
        label: "Settings",
        platforms: ["ios", "android", "macos"],
      },
    ]);
    expect(manifest.canvas?.exclude).toEqual(
      expect.arrayContaining(["/docs/agent", "/docs/agent/*"]),
    );

    const plan = buildSyncPlan(root);
    expect(
      (plan.jobs as Array<{ route: string }>).some(
        (j) => j.route === "/docs/agent" || j.route.startsWith("/docs/agent/"),
      ),
    ).toBe(false);
    const nativeTargets = new Set(["macos", "ios", "ios-duo", "android"]);
    const nativeRoutes = new Set(
      (plan.jobs as Array<{ target: string; route: string }>)
        .filter((j) => nativeTargets.has(j.target))
        .map((j) => j.route),
    );
    expect([...nativeRoutes].sort()).toEqual([
      "/",
      "/?demo=1",
      "/?settings=1",
      "/apps",
      "/guides",
    ]);
    const webTargets = new Set(["web-desktop", "web-mobile"]);
    const webHasNativeSettings = (plan.jobs as Array<{ target: string; route: string }>).some(
      (j) => webTargets.has(j.target) && j.route === "/?settings=1",
    );
    expect(webHasNativeSettings).toBe(false);
    const settingsScreen = (plan.screens as Array<{ route: string; label: string }>).find(
      (s) => s.route === "/?settings=1",
    );
    expect(settingsScreen?.label).toBe("Settings");
  });
});
