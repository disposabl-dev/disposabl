import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    env: {
      CONVEX_CLOUD_URL: "https://some-deployment.convex.cloud",
      CONVEX_SITE_URL: "https://some-deployment.convex.site",
    },
    include: ["convex/**/*.test.ts"],
  },
});
