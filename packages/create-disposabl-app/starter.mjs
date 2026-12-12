import templates from "./templates.json" with { type: "json" };

import { normalizeOptions } from "./options.mjs";

const json = value => JSON.stringify(value, null, 2) + "\n";

// Pure so the npm CLI and Convex provisioning action emit the same application.
export function createStarter({ name, slug, ...options }) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) throw new Error("Invalid app slug.");
  const { platforms, features } = normalizeOptions(options);
  const registry = platforms.includes("api") || platforms.includes("mcp");
  const payments = features.includes("payments");
  const auth = features.includes("authentication");
  const native = platforms.filter(p => ["ios", "android", "macos"].includes(p));
  const id = "dev.disposabl.app.a" + slug;
  const scripts = {
    postinstall: "patch-package",
    dev: auth ? 'convex dev --start "bun run web"' : "one dev",
    web: "VITE_CONVEX_URL=${VITE_CONVEX_URL:-$CONVEX_URL} one dev",
    check: "one check",
    test: "one test",
    build: "one export",
  };
  for (const platform of native) {
    const target = platform === "ios" ? "ios-simulator" : platform;
    scripts[platform] = "VITE_CONVEX_URL=${VITE_CONVEX_URL:-$CONVEX_URL} one build --target " + target;
  }

  const dependencies = {
    "@convex-dev/static-hosting": "0.2.2",
    convex: "1.51.2", react: "19.3.1", "react-dom": "19.3.1",
  };
  const files = {};
  function include(...paths) {
    for (const path of paths) files[path] = templates[path];
  }

  const imports = ['import { defineApp } from "convex/server";',
    'import staticHosting from "@convex-dev/static-hosting/convex.config";'];
  const components = ['app.use(staticHosting, { httpPrefix: "/" });'];
  const ui = [];
  if (auth) {
    dependencies["@convex-dev/auth"] = "2.1.0";
    include("convex/auth.ts", "convex/auth.config.ts", "convex/schema.ts", "convex/users.ts",
      "components/Session.tsx", "components/Account.tsx");
    imports.push('import auth from "@convex-dev/auth/convex.config.js";',
      'import password from "@convex-dev/auth/components/password/convex.config.js";',
      'import username from "@convex-dev/auth/components/username/convex.config.js";');
    components.push("app.use(auth);", "app.use(password);", "app.use(username);");
    if (native.length) {
      scripts.postinstall += " && node scripts/patch-native.mjs";
      include("scripts/patch-native.mjs");
    }
    ui.push("Session");
  }
  if (registry) {
    dependencies["@convex-dev/mcp"] = "0.1.0-alpha.0";
    include("convex/profile/internal.ts", "components/ApiKeys.tsx",
      "lib/server/functions.ts", "lib/server/platforms.ts", "lib/server/http.ts");
    files["lib/server/http.ts"] = files["lib/server/http.ts"].replace(/name: "disposabl(?:-one)?"/, "name: " + JSON.stringify(slug));
    files["platforms.ts"] = 'import * as profile from "./convex/profile/internal";\n\nexport default { "profile/internal": profile };\n';
    files["convex/platformKeys.ts"] = 'import { platformKeys } from "../lib/server/http";\n\nexport const { createApiKey, listConnections, revokeConnection } = platformKeys;\n';
    imports.push('import mcp from "@convex-dev/mcp/convex.config";');
    components.push("app.use(mcp);");
    ui.push("ApiKeys");
  }
  if (payments) {
    dependencies["autumn-js"] = "1.6.37";
    include("convex/billing.ts", "components/Checkout.tsx");
    imports.push('import { v } from "convex/values";');
    ui.push("Checkout");
  }

  const app = { name, scheme: "app-" + slug };
  const config = { web: { defaultRenderMode: "spa" }, app };
  if (native.length) {
    config.native = { reactNative: false, app: {
      ...(platforms.includes("ios") || platforms.includes("macos") ? { ios: { bundleId: id } } : {}),
      ...(platforms.includes("android") ? { android: { applicationId: id.replaceAll("-", "_") } } : {}),
    } };
  }
  return {
    ...files,
    "disposabl.json": json({ platforms, features }),
    ".gitignore": "node_modules/\ndist/\n.one/\n.env*\n.convex/\nconvex/_generated/\nroutes/routes.d.ts\nbuild-*/\n*.jks\n*.p12\n*.mobileprovision\n",
    "package.json": json({
      name: slug, private: true, type: "module", scripts, dependencies,
      devDependencies: { "@types/node": "26.6.6", "patch-package": "8.0.1", typescript: "6.0.2" },
    }),
    "tsconfig.json": json({
      extends: "./.one/types/tsconfig/app.json",
      include: ["one.config.ts", "routes/**/*", "components/**/*"],
    }),
    "one.config.ts": 'import type { OneProjectOptions } from "one";\n\nexport default ' +
      JSON.stringify(config, null, 2) + " satisfies OneProjectOptions;\n",
    "routes/index.tsx": [
      ...ui.map(c => `import ${c} from "../components/${c}";`),
      'import "./home.css";', "",
      "export default function Home() {", "  return (", "    <main>", "      <section>",
      `        <h1>{${JSON.stringify(name)}}</h1>`,
      ...(auth ? [
        "        <Session>", ...ui.slice(1).map(c => `          <${c} />`), "        </Session>",
      ] : ["        <p>Edit routes/index.tsx to get started.</p>"]),
      "      </section>", "    </main>", "  );", "}", "",
    ].join("\n"),
    "home.one.test.ts": `import { expect, open, test } from "one/test";

test("home opens", async () => {
  const app = await open("/");
  await expect(app.getByRole("heading", { name: ${JSON.stringify(name)} })).toExist();
});
`,
    "routes/home.css": `main {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: calc(24px + env(safe-area-inset-top)) 24px calc(24px + env(safe-area-inset-bottom));
  color: #19342d;
  background: #f6f7f3;
  box-sizing: border-box;
}
section, form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 360px;
}
button, input {
  padding: 10px 14px;
  min-height: 44px;
  font-size: 16px;
  border: 1px solid #bbc9c1;
  border-radius: 12px;
  background: white;
  color: #19342d;
}
button {
  background: #19342d;
  color: white;
}
.switch {
  background: transparent;
  border: none;
  color: #19342d;
  padding: 0;
  text-align: left;
}
h1 {
  margin: 0;
}
`,
    "convex.json": json({ codegen: { fileType: "ts" } }),
    "convex/tsconfig.json": json({
      compilerOptions: {
        target: "ESNext", module: "ESNext", moduleResolution: "Bundler", strict: true,
        types: ["node"], skipLibCheck: true, noEmit: true, allowImportingTsExtensions: true,
      },
      exclude: ["_generated"],
    }),
    "convex/convex.config.ts": [
      ...imports, "", "const app = defineApp({", '  httpPrefix: "/api",',
      ...(payments ? ["  env: { AUTUMN_SECRET_KEY: v.optional(v.string()), AUTUMN_PLAN_ID: v.optional(v.string()) },"] : []),
      "});", ...components, "export default app;", "",
    ].join("\n"),
    "convex/http.ts": [
      'import { httpRouter } from "convex/server";',
      'import { httpAction } from "./_generated/server";',
      ...(registry ? ['import { registerPlatforms } from "../lib/server/http";'] : []),
      "", "const http = httpRouter();", "http.route({", '  path: "/health", method: "GET",',
      "  handler: httpAction(async () => Response.json({ ok: true })),", "});",
      ...(registry ? ["registerPlatforms(http);"] : []),
      "export default http;", "",
    ].join("\n"),
    "README.md": [
      "# " + slug, "",
      "Install Bun and One 3.2.5. Run `bun install`, then `bun run dev`.",
      auth ? "Convex prompts for a development deployment and starts One. Choose local development or sign in to Convex. Create an account in the app."
           : "For backend development, run `bunx convex dev` in another terminal.",
      "Edit `routes/index.tsx`. Run `one check`, `one test` and `one export` to check, test and export the web app.",
      ...native.map(p => "Run `bun run " + p + "` to build " + (p === "android"
        ? "the APK on Linux x86_64 with JDK 17 and the Android SDK (command-line tools 22.0, build-tools 37.0.0, platform 37 and the NDK)."
        : (p === "ios" ? "for the iOS simulator" : "for macOS") + " on an Apple Silicon Mac with Xcode.")),
      ...(auth && native.length ? ["Set `VITE_CONVEX_URL` to a deployment reachable from your device before building."] : []),
      ...(registry ? ["", "## Personal API keys", "",
        "Sign in and create a key. Send it as `Authorization: Bearer <key>` to your Convex site URL.",
        ...(platforms.includes("api") ? ["Send `POST /api/profile/me` with an empty JSON object to read your username."] : []),
        ...(platforms.includes("mcp") ? ["Connect your MCP client to `/api/mcp` to call `profile_me`."] : []),
        "Register additional modules in `platforms.ts` and mark internal functions with `platforms: true`.",
      ] : []),
      ...(payments ? ["", "## Checkout", "",
        "Create a paid subscription plan in Autumn test mode. Set `AUTUMN_SECRET_KEY` and `AUTUMN_PLAN_ID` in the Convex dashboard for that deployment. Keep both on the server.",
        "Sign in and select Start checkout. Check subscription status server-side before granting access.",
      ] : []),
      "", "## Web deployments", "",
      "Set GitHub Actions secrets `CONVEX_DEPLOY_KEY` and `CONVEX_DEPLOY_KEY_PREVIEW` for this Convex project. Pushes to main deploy production. Other branches deploy previews.",
      "",
    ].join("\n"),
  };
}
