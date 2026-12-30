import { describe, expect, test } from "bun:test";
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
        stores: { apple: { state: { kind: "unlinked" } }, play: null },
        drafts: { apple: { changes: [{ field: "appInfoLocalization.name" }] }, play: null },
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
});
