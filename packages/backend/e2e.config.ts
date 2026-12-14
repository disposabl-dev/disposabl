import { defineConfig } from "e2e";
import { providers } from "./tests/providers.ts";

export default defineConfig({
  targets: [{ name: "offline", platform: "web" }],
  services: { providers },
  // One in-memory provider store, reset before every scenario.
  workers: 1,
  retries: 0,
  cache: "off",
});
