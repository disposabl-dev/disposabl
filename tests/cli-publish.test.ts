import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPublishCommand } from "../packages/cli/publish.mjs";

function makeMockApi() {
  const calls: Array<{ path: string; method: string; args: unknown }> = [];
  const callApi = async (path: string, method: string, args: unknown) => {
    calls.push({ path, method, args });
    if (path === "apps/list") {
      return [{ app: { appId: "app_123", slug: "orbit-weather", name: "Orbit Weather" } }];
    }
    if (path === "publish/get") {
      return {
        app: { _id: "app_123", slug: "orbit-weather", name: "Orbit Weather" },
        previewUrls: {
          appStore: "https://www.disposabl.dev/apps/app_123/stores/app-store",
          playStore: "https://www.disposabl.dev/apps/app_123/stores/play-store",
        },
        accountReady: { apple: true, play: true },
        appLinks: { apple: null, play: null },
        stores: { apple: { state: { kind: "unlinked", identifier: "orbit-weather" } }, play: null },
        drafts: {
          apple: {
            changes: [
              { field: "appInfoLocalization.name", locale: "en-US", after: "Orbit Weather" },
              { field: "appInfoLocalization.name", locale: "fr-FR", after: "Météo Orbite" },
            ],
          },
          play: null,
        },
        submissions: [],
        events: [],
      };
    }
    return { ok: true, path, args };
  };
  return { calls, callApi };
}

describe("disposabl publish CLI", () => {
  test("preview returns both store preview URLs for an app slug", async () => {
    const { calls, callApi } = makeMockApi();
    let out: unknown;
    await runPublishCommand({
      bin: "disposabl",
      tail: ["preview", "--app", "orbit-weather"],
      showHelp: false,
      callApi,
      output: (v: unknown) => {
        out = v;
      },
    });
    expect(calls.map((c) => c.path)).toEqual(["apps/list", "publish/get"]);
    expect((out as { previewUrls: { appStore: string; playStore: string } }).previewUrls).toEqual({
      appStore: "https://www.disposabl.dev/apps/app_123/stores/app-store",
      playStore: "https://www.disposabl.dev/apps/app_123/stores/play-store",
    });
  });

  test("stage, dry-run, submit --dry-run, and comment route to publish/* endpoints", async () => {
    const { calls, callApi } = makeMockApi();
    const results: unknown[] = [];
    const output = (v: unknown) => results.push(v);

    await runPublishCommand({
      bin: "disposabl",
      tail: [
        "stage",
        "--app",
        "orbit-weather",
        "--store",
        "apple",
        "--field",
        "versionLocalization.promotionalText",
        "--value",
        "Storm radar upgraded.",
        "--locale",
        "en-US",
      ],
      showHelp: false,
      callApi,
      output,
    });

    await runPublishCommand({
      bin: "disposabl",
      tail: ["submit", "--app", "orbit-weather", "--store", "play", "--dry-run", "--remote-validate"],
      showHelp: false,
      callApi,
      output,
    });

    await runPublishCommand({
      bin: "disposabl",
      tail: [
        "comment",
        "--app",
        "orbit-weather",
        "--store",
        "play",
        "--body",
        "Added data safety explanation.",
      ],
      showHelp: false,
      callApi,
      output,
    });

    const stageCall = calls.find((c) => c.path === "publish/stage");
    expect(stageCall?.args).toEqual({
      appId: "app_123",
      store: "apple",
      changes: [
        {
          field: "versionLocalization.promotionalText",
          after: "Storm radar upgraded.",
          locale: "en-US",
        },
      ],
      source: "cli",
    });

    const dryRunCall = calls.find((c) => c.path === "publish/dryRun");
    expect(dryRunCall?.args).toEqual({
      appId: "app_123",
      store: "play",
      remoteValidate: true,
      source: "cli",
    });

    const commentCall = calls.find((c) => c.path === "publish/addComment");
    expect(commentCall?.args).toEqual({
      appId: "app_123",
      store: "play",
      body: "Added data safety explanation.",
      source: "cli",
    });
  });

  test("upload-media uploads via publish/uploadMedia and forwards mediaUploadToken to publish/stage", async () => {
    const calls: Array<{ path: string; method: string; args: unknown }> = [];
    const callApi = async (path: string, method: string, args: unknown) => {
      calls.push({ path, method, args });
      if (path === "apps/list") {
        return [{ app: { appId: "app_123", slug: "orbit-weather", name: "Orbit Weather" } }];
      }
      if (path === "publish/uploadMedia") {
        return {
          storageId: "kg2_verified_123",
          mediaUploadToken: "sealed_token_abc",
          mimeType: "image/png",
          size: 16,
        };
      }
      return { ok: true };
    };
    const tmpFile = `/tmp/disposabl-cli-upload-test-${Date.now()}.png`;
    await Bun.write(tmpFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    try {
      await runPublishCommand({
        bin: "disposabl",
        tail: [
          "upload-media",
          "upload",
          "--app",
          "orbit-weather",
          "--store",
          "apple",
          "--slot",
          "APP_IPHONE_67",
          "--locale",
          "en-US",
          tmpFile,
        ],
        showHelp: false,
        callApi,
        output: () => {},
      });
    } finally {
      await Bun.file(tmpFile).unlink().catch(() => {});
    }

    expect(calls.map((c) => c.path)).toEqual(["apps/list", "publish/uploadMedia", "publish/stage"]);
    const stageCall = calls[2]?.args as { changes: Array<{ mediaStorageId?: string; mediaUploadToken?: string }> };
    expect(stageCall.changes[0]?.mediaStorageId).toBe("kg2_verified_123");
    expect(stageCall.changes[0]?.mediaUploadToken).toBe("sealed_token_abc");
  });

  test("sets nonzero process.exitCode when dry-run, submit --dry-run, connect, sync, or check returns ok:false", async () => {
    const failingApi = async (path: string) => {
      if (path === "apps/list") {
        return [{ app: { appId: "app_123", slug: "orbit-weather", name: "Orbit Weather" } }];
      }
      return { ok: false, issues: [{ severity: "error", message: "Validation failed" }] };
    };

    const cases = [
      ["dry-run", "--app", "orbit-weather", "--store", "apple"],
      ["submit", "--app", "orbit-weather", "--store", "apple", "--dry-run"],
      ["connect", "--app", "orbit-weather", "--store", "play"],
      ["sync", "--app", "orbit-weather", "--store", "apple"],
      ["check", "--submission", "sub_123"],
    ];

    const prevExit = process.exitCode;
    try {
      for (const tail of cases) {
        process.exitCode = 0;
        await runPublishCommand({
          bin: "disposabl",
          tail,
          showHelp: false,
          callApi: failingApi,
          output: () => {},
        });
        expect(process.exitCode).toBe(1);
      }
    } finally {
      process.exitCode = prevExit ?? 0;
    }

    // Blank explicit --platform fails instead of silently defaulting to iOS
    await expect(
      runPublishCommand({
        bin: "disposabl",
        tail: [
          "stage",
          "--app",
          "orbit-weather",
          "--store",
          "apple",
          "--field",
          "versionLocalization.description",
          "--value",
          "Desc",
          "--platform",
          "  ",
        ],
        showHelp: false,
        callApi: failingApi,
        output: () => {},
      }),
    ).rejects.toThrow("--platform cannot be blank");
  });

  test("setup returns copy/autofill fields, console URLs, and checklist for both stores via --app", async () => {
    const { calls, callApi } = makeMockApi();
    const dir = mkdtempSync(join(tmpdir(), "cli-publish-setup-"));
    try {
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "Orbit Weather",
          scheme: "orbit-weather",
          id: "com.example.orbit",
          androidId: "com.example.orbit.android",
          platforms: ["web", "ios", "android"],
        }),
      );
      let out: any;
      const opened: string[] = [];
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--app", "orbit-weather", "--open"],
        showHelp: false,
        callApi,
        cwd: dir,
        openUrl: (u: string) => {
          opened.push(u);
          return true;
        },
        output: (v: unknown) => {
          out = v;
        },
      });
      expect(calls.map((c) => c.path)).toEqual(["apps/list", "publish/get"]);
      expect(out.stores.apple.status).toBe("setup_required");
      expect(out.stores.apple.autoTriggeredInCi).toBe(false);
      expect(out.stores.apple.fields).toMatchObject({
        appName: "Orbit Weather",
        bundleId: "com.example.orbit",
        sku: "orbit-weather-ios",
      });
      expect(out.stores.apple.urls.registerBundleId).toContain("developer.apple.com");
      expect(out.stores.apple.urls.createApp).toBe("https://appstoreconnect.apple.com/apps");
      expect(out.stores.apple.urls.preview).toBe(
        "https://www.disposabl.dev/apps/app_123/stores/app-store",
      );
      expect(out.stores.play.status).toBe("setup_required");
      expect(out.stores.play.fields).toMatchObject({
        appName: "Orbit Weather",
        packageName: "com.example.orbit.android",
        track: "internal",
      });
      expect(out.stores.play.urls.createApp).toBe("https://play.google.com/console");
      expect(opened).toEqual([
        "https://developer.apple.com/account/resources/identifiers/add/bundleId",
        "https://appstoreconnect.apple.com/apps",
        "https://play.google.com/console",
      ]);
      expect(out.openedUrls).toEqual(opened);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup works locally from disposabl.json without --app and filters by --store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cli-publish-setup-local-"));
    try {
      writeFileSync(
        join(dir, "disposabl.json"),
        JSON.stringify({
          name: "OffX",
          scheme: "offx",
          id: "com.example.offx",
          platforms: ["web", "ios"],
        }),
      );
      let called = false;
      let out: any;
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--store=apple"],
        showHelp: false,
        callApi: async () => {
          called = true;
          return {};
        },
        cwd: dir,
        openUrl: () => true,
        output: (v: unknown) => {
          out = v;
        },
      });
      expect(called).toBe(false);
      expect(out.store).toBe("apple");
      expect(out.status).toBe("unknown");
      expect(out.bundleId).toBe("com.example.offx");
      expect(out.fields).toMatchObject({
        appName: "OffX",
        bundleId: "com.example.offx",
        sku: "offx-ios",
      });
      expect(out.nextCommand).toBe(
        "disposabl publish connect --app offx --store apple --identifier com.example.offx",
      );
      expect(out.ciBehavior).toContain("disposabl publish connect");
      expect(out.ciBehavior).toContain("skip store delivery");

      await expect(
        runPublishCommand({
          bin: "disposabl",
          tail: ["setup", "--app", "  "],
          showHelp: false,
          callApi: async () => ({}),
          cwd: dir,
          output: () => {},
        }),
      ).rejects.toThrow("--app cannot be blank");

      await expect(
        runPublishCommand({
          bin: "disposabl",
          tail: ["setup", "--identifier", ""],
          showHelp: false,
          callApi: async () => ({}),
          cwd: dir,
          output: () => {},
        }),
      ).rejects.toThrow("--identifier cannot be blank");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("setup ignores unlinked slug fallback, filters staged name by locale, and scopes macOS-only / web-only apps", async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "cli-publish-setup-edge-"));
    try {
      const makeEdgeApi = (platforms: string[], packageName?: string) => async (path: string) => {
        if (path === "apps/list") {
          return [
            {
              app: {
                appId: "app_edge",
                slug: "orbit-weather",
                name: "Orbit Weather",
                platforms,
                ...(packageName ? { packageName } : {}),
              },
            },
          ];
        }
        return {
          app: { _id: "app_edge", slug: "orbit-weather", name: "Orbit Weather" },
          previewUrls: {
            appStore: "https://www.disposabl.dev/apps/app_edge/stores/app-store",
            playStore: "https://www.disposabl.dev/apps/app_edge/stores/play-store",
          },
          accountReady: { apple: true, play: true },
          appLinks: { apple: null, play: null },
          stores: {
            apple: { state: { kind: "unlinked", identifier: "orbit-weather" } },
            play: { state: { kind: "unlinked", identifier: "orbit-weather" } },
          },
          drafts: {
            apple: {
              changes: [
                { field: "appInfoLocalization.name", locale: "en-US", after: "Orbit Weather US" },
                { field: "appInfoLocalization.name", locale: "fr-FR", after: "Météo Orbite" },
              ],
            },
            play: {
              changes: [{ field: "listing.title", locale: "fr-FR", after: "Météo Orbite Play" }],
            },
          },
        };
      };

      // 1. Remote-only run with unlinked slug fallback uses app.packageName and en-US staged name (not fr-FR)
      let outRemote: any;
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--app", "orbit-weather"],
        showHelp: false,
        callApi: makeEdgeApi(["web", "ios", "android"], "com.example.orbit"),
        cwd: emptyDir,
        openUrl: () => true,
        output: (v: unknown) => {
          outRemote = v;
        },
      });
      expect(outRemote.stores.apple.bundleId).toBe("com.example.orbit");
      expect(outRemote.stores.apple.fields.appName).toBe("Orbit Weather US");
      expect(outRemote.stores.apple.nextCommand).toContain("--identifier com.example.orbit");
      expect(outRemote.stores.play.packageName).toBe("com.example.orbit");
      // fr-FR staged title does not leak into en-US defaultLocale; falls back to base app name
      expect(outRemote.stores.play.fields.appName).toBe("Orbit Weather");

      // 2. Remote-only run with no packageName never prints bare slug as Bundle ID
      let outNoPkg: any;
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--app", "orbit-weather", "--store", "apple"],
        showHelp: false,
        callApi: makeEdgeApi(["web", "ios"]),
        cwd: emptyDir,
        openUrl: () => true,
        output: (v: unknown) => {
          outNoPkg = v;
        },
      });
      expect(outNoPkg.bundleId).toBeNull();
      expect(outNoPkg.nextCommand).toBe("disposabl publish connect --app orbit-weather --store apple");

      // 3. macOS-only app includes only Apple (not Google Play) and opens only Apple URLs
      const openedMac: string[] = [];
      let outMac: any;
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--app", "orbit-weather", "--open"],
        showHelp: false,
        callApi: makeEdgeApi(["web", "macos"], "com.example.orbit"),
        cwd: emptyDir,
        openUrl: (u: string) => {
          openedMac.push(u);
          return true;
        },
        output: (v: unknown) => {
          outMac = v;
        },
      });
      expect(Object.keys(outMac.stores)).toEqual(["apple"]);
      expect(outMac.stores.apple.fields.platforms).toEqual(["macOS"]);
      expect(outMac.stores.apple.fields.sku).toBe("orbit-weather-macos");
      expect(openedMac.every((u) => !u.includes("play.google.com"))).toBe(true);

      // 4. Web-only app returns empty stores and opens nothing
      const openedWeb: string[] = [];
      let outWeb: any;
      await runPublishCommand({
        bin: "disposabl",
        tail: ["setup", "--app", "orbit-weather", "--open"],
        showHelp: false,
        callApi: makeEdgeApi(["web"]),
        cwd: emptyDir,
        openUrl: (u: string) => {
          openedWeb.push(u);
          return true;
        },
        output: (v: unknown) => {
          outWeb = v;
        },
      });
      expect(outWeb.stores).toEqual({});
      expect(openedWeb).toEqual([]);

      // 5. Custom unlinked dotted identifier wins over synthesized app.packageName,
      // and Open Graph underscore seo.locale (en_US) normalizes to BCP-47 (en-US)
      const ogDir = mkdtempSync(join(tmpdir(), "cli-publish-setup-og-"));
      try {
        writeFileSync(
          join(ogDir, "disposabl.json"),
          JSON.stringify({
            name: "Orbit Weather",
            scheme: "orbit-weather",
            platforms: ["web", "ios"],
            seo: { locale: "en_US" },
          }),
        );
        let outCustom: any;
        await runPublishCommand({
          bin: "disposabl",
          tail: ["setup", "--app", "orbit-weather", "--store", "apple"],
          showHelp: false,
          callApi: async (path: string) => {
            if (path === "apps/list") {
              return [
                {
                  app: {
                    appId: "app_edge",
                    slug: "orbit-weather",
                    name: "Orbit Weather",
                    platforms: ["web", "ios"],
                    packageName: "dev.owner.orbitweather",
                  },
                },
              ];
            }
            return {
              app: { _id: "app_edge", slug: "orbit-weather", name: "Orbit Weather" },
              previewUrls: {
                appStore: "https://www.disposabl.dev/apps/app_edge/stores/app-store",
                playStore: "https://www.disposabl.dev/apps/app_edge/stores/play-store",
              },
              accountReady: { apple: true, play: true },
              appLinks: { apple: null, play: null },
              stores: {
                apple: { state: { kind: "unlinked", identifier: "com.custom.orbit" } },
                play: null,
              },
              drafts: {
                apple: {
                  changes: [
                    { field: "appInfoLocalization.name", locale: "en-US", after: "Orbit Pro" },
                    { field: "appInfoLocalization.name", locale: "fr-FR", after: "Orbite Pro" },
                  ],
                },
                play: null,
              },
            };
          },
          cwd: ogDir,
          openUrl: () => true,
          output: (v: unknown) => {
            outCustom = v;
          },
        });
        expect(outCustom.bundleId).toBe("com.custom.orbit");
        expect(outCustom.fields.primaryLocale).toBe("en-US");
        expect(outCustom.fields.appName).toBe("Orbit Pro");
      } finally {
        rmSync(ogDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
