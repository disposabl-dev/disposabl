export const choices = {
  platforms: ["web", "ios", "android", "macos", "api", "mcp"],
  features: ["authentication", "payments"],
};
export const defaults = { platforms: ["web"], features: ["authentication"] };

function select(kind, items) {
  const allowed = choices[kind];
  if (!Array.isArray(items) || items.some(item => !allowed.includes(item))) {
    throw new Error("Choose " + kind + " from " + allowed.join(", ") + ".");
  }
  return allowed.filter(item => items.includes(item));
}

export function normalizeOptions({ platforms = defaults.platforms, features = defaults.features } = {}) {
  platforms = select("platforms", platforms);
  features = select("features", features);
  if (!platforms.includes("web")) platforms.unshift("web");
  const registry = platforms.includes("api") || platforms.includes("mcp");
  const payments = features.includes("payments");
  if ((payments || registry) && !features.includes("authentication")) features.unshift("authentication");
  return { platforms, features };
}
