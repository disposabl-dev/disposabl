import { createStarter as createBase } from "create-disposabl-app/starter.mjs";
import { normalizeOptions, starterPlatforms } from "./options";

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

const client = `export async function getProfile({ site, apiKey }) {
  if (!site || !apiKey) throw new Error("Set APP_SITE_URL and APP_API_KEY.");
  const endpoint = new URL("/api/profile/me", site);
  if (endpoint.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(endpoint.hostname)) {
    throw new Error("Use an HTTPS site URL.");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error("Profile request failed (" + response.status + ").");
  return response.json();
}
`;

export function createStarter(app: Parameters<typeof createBase>[0], receiver?: string) {
  const options = normalizeOptions(app);
  const selected = new Set(options.platforms);
  const platforms = starterPlatforms(options.platforms);
  const files = createBase({ ...app, ...options, platforms }, receiver);
  const cli = selected.has("cli");
  const sdk = selected.has("sdk");
  const plugins = ["claude-plugin", "codex-plugin"].filter(key => selected.has(key));
  if (!cli && !sdk && !plugins.length) return files;

  files["disposabl.json"] = json(options);
  files["lib/server/platforms.ts"] = `import config from "../../disposabl.json";

const selected = new Set(config.platforms);
export const platforms = {
  api: selected.has("api") || selected.has("cli") || selected.has("sdk"),
  mcp: selected.has("mcp") || selected.has("claude-plugin") || selected.has("codex-plugin"),
};
`;
  const instructions = ["## Clients"];
  if (cli || sdk) {
    const module = sdk ? "sdk/index.mjs" : "cli/client.mjs";
    files[module] = client;
    if (sdk) {
      instructions.push("Import \`getProfile\` from \`./sdk/index.mjs\` and pass \`{ site, apiKey }\` from a trusted server.");
    }
    if (cli) {
      files["cli/index.mjs"] = `import { getProfile } from "${sdk ? "../sdk/index.mjs" : "./client.mjs"}";

try {
  const profile = await getProfile({ site: process.env.APP_SITE_URL, apiKey: process.env.APP_API_KEY });
  console.log(profile ?? "No username set.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
`;
      instructions.push("Set APP_SITE_URL to your Convex site URL and APP_API_KEY to a personal key. Run \`node cli/index.mjs\` to read your username.");
    }
  }
  for (const plugin of plugins) {
    const root = "plugins/" + plugin;
    files[`${root}/.${plugin}/plugin.json`] = json({
      name: app.slug,
      version: "0.1.0",
      description: "Look up your username in " + app.name + ".",
      ...(plugin === "codex-plugin" ? { skills: "./skills/" } : {}),
    });
    files[`${root}/skills/profile/SKILL.md`] = `---
name: profile
description: Read the current user's ${app.slug} username on request.
---

Use the profile_me tool on the configured ${app.slug} MCP server with an empty object.
If it is unavailable, ask the user to configure the server in their client.
Never request credentials in chat. Report only the username or that none is set.
`;
    instructions.push("Load \`" + root + "\` in your client. Configure the " + app.slug + " MCP server at your Convex site’s \`/api/mcp\` endpoint with a personal bearer token in your client’s secret store.");
  }
  files["README.md"] += "\n" + instructions.join("\n\n") + "\n";
  return files;
}
