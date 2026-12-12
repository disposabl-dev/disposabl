import { normalizeOptions as normalizeBase } from "create-disposabl-app/options.mjs";

// create-disposabl-app 2.0 knows about the transports but not their clients.
// Keep the requested platforms distinct from the endpoints they need.
const clients = ["cli", "sdk", "claude-plugin", "codex-plugin"];
type Options = Parameters<typeof normalizeBase>[0];

export function normalizeOptions(options: Options = {}) {
  const selected = options.platforms ?? [];
  const extra = clients.filter(client => selected.includes(client));
  if (!extra.length) return normalizeBase(options);
  const base = normalizeBase({
    platforms: selected.filter(platform => !extra.includes(platform)),
    features: options.features,
  });
  if (!base.features.includes("authentication")) base.features.unshift("authentication");
  return { platforms: [...base.platforms, ...extra], features: base.features };
}

export function starterPlatforms(platforms: string[]) {
  const base = platforms.filter(platform => !clients.includes(platform));
  if (platforms.includes("cli") || platforms.includes("sdk")) base.push("api");
  if (platforms.includes("claude-plugin") || platforms.includes("codex-plugin")) base.push("mcp");
  return [...new Set(base)];
}
