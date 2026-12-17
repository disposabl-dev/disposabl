import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    env: {
      CONVEX_SITE_URL: "https://example.convex.site",
    },
    server: {
      deps: {
        inline: ["convex-test", "@convex-dev/state-machines", "@convex-dev/batch-worker"],
      },
    },
  },
});
