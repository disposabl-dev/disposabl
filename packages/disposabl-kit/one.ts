import { resolveSync } from "bun";
import { paymentsEnabled } from "./features";

type KitPluginBuilder = {
  onResolve(
    filter: { filter: RegExp },
    callback: (args: {
      importer: string;
      path: string;
      resolveDir: string;
    }) => { path: string } | undefined,
  ): unknown;
};

const kitImports = {
  name: "disposabl-imports",
  setup(build: KitPluginBuilder) {
    // Keep Play Billing and its Gradle build out of apps without payments.
    if (!paymentsEnabled) {
      build.onResolve({ filter: /^\.\.\/payments\/Store$/ }, () => ({
        path: resolveSync("./client/payments/Store.off.ts", import.meta.dir),
      }));
    }
    // One follows Convex's source maps on native. Resolve its .js specifiers
    // against the original TypeScript files just as Bun does on the web.
    build.onResolve({ filter: /\.js$/ }, ({ importer, path, resolveDir }) => {
      if (importer.includes("/convex/src/")) {
        return { path: resolveSync(path, resolveDir) };
      }
    });
  },
};

const supported = ["web", "android", "ios", "macos"] as const;

type Project = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  platforms?: string[];
  updates?: { runtimeVersion: string };
};

export function resolveApp({
  name,
  id,
  androidId = id,
  macosId = id,
  version,
  scheme,
  platforms = [],
  updates,
}: Project) {
  if (!Array.isArray(platforms)) {
    throw new Error("disposabl.json: platforms must be an array");
  }
  for (const platform of platforms) {
    if (!supported.some((target) => target === platform)) {
      throw new Error(`disposabl.json: unsupported platform "${platform}"`);
    }
  }

  const targets = supported.filter((p) => p === "web" || platforms.includes(p));
  const apple = targets.includes("ios") || targets.includes("macos");
  const android = targets.includes("android");
  const desktop =
    process.env.DISPOSABL_MACOS_BUILD === "1" || process.env.ONE_PLATFORM === "macos";
  const mobile = android || targets.includes("ios");
  const site = process.env.CONVEX_SITE_URL;
  if (updates && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(updates.runtimeVersion ?? "")) {
    throw new Error("disposabl.json: invalid updates.runtimeVersion");
  }
  const ota =
    mobile && updates && site && process.env.ONE_UPDATES_PUBLIC_KEY
      ? { url: new URL("/ota", site).href, runtimeVersion: updates.runtimeVersion }
      : undefined;
  if (ota && !ota.url.startsWith("https://")) {
    throw new Error("Mobile updates require an HTTPS Convex site.");
  }

  return {
    targets,
    options: {
      bun: { plugins: [kitImports] },
      app: {
        name,
        ...(version && { version }),
        scheme: scheme.toLowerCase(),
        icon: { source: "./public/app-icon.png", backgroundColor: "#F8F5EF" },
      },
      web: {
        defaultRenderMode: "ssg",
        hydrate: "load",
        linkPrefetch: "viewport",
      },
      native:
        apple || android
          ? {
              reactNative: false,
              ...(android &&
                paymentsEnabled && {
                  androidModules: {
                    sources: ["native/PlayBilling.kt"],
                    dependencies: ["com.android.billingclient:billing:9.1.0"],
                  },
                }),
              app: {
                ...(ota && { updates: ota }),
                ...(apple && { ios: { bundleId: desktop ? macosId : id } }),
                ...(android && { android: { applicationId: androidId } }),
              },
            }
          : false,
    },
  } as const;
}
