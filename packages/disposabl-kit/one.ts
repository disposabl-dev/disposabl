import { resolveSync } from "bun";

// One follows Convex's source maps on native. Resolve its .js specifiers
// against the original TypeScript files just as Bun does on the web.
const convexImports = {
  name: "convex-imports",
  setup(build: {
    onResolve: (
      filter: { filter: RegExp },
      callback: (args: {
        importer: string;
        path: string;
        resolveDir: string;
      }) => { path: string } | undefined,
    ) => unknown;
  }) {
    build.onResolve({ filter: /\.js$/ }, ({ importer, path, resolveDir }) => {
      if (importer.includes("/convex/src/"))
        return { path: resolveSync(path, resolveDir) };
    });
  },
};

const supported = ["web", "android", "ios", "macos"] as const;

type Project = {
  name: string;
  id: string;
  scheme: string;
  platforms?: string[];
  updates?: { runtimeVersion: string };
};

export function resolveApp({
  name,
  id,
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
      bun: { plugins: [convexImports] },
      app: {
        name,
        scheme: scheme.toLowerCase(),
        icon: { source: "./public/app-icon.png", backgroundColor: "#F8F5EF" },
      },
      web: {
        defaultRenderMode: "ssg",
        inlineLayoutCSS: true,
      },
      native:
        apple || android
          ? {
              reactNative: false,
              app: {
                ...(ota && { updates: ota }),
                ...(apple && { ios: { bundleId: id } }),
                ...(android && { android: { applicationId: id } }),
              },
            }
          : false,
    },
  } as const;
}
