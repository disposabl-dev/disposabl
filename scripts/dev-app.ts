import { parseEnv } from "node:util";

// Bun loads the app's own .env files first. Only share the public URL from Convex.
if (!process.env.VITE_CONVEX_URL) {
  const backend = Bun.file("../../packages/backend/.env.local");
  const url = (await backend.exists()) ? parseEnv(await backend.text()).CONVEX_URL : undefined;
  process.env.VITE_CONVEX_URL =
    url || parseEnv(await Bun.file(".env.example").text()).VITE_CONVEX_URL;
}

await Bun.$`one dev --port ${process.env.ONE_PORT || "0"}`;
