import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    env: { CONVEX_CLOUD_URL: "https://some-deployment.convex.cloud" },
    include: ["convex/**/*.test.ts"],
  },
});
