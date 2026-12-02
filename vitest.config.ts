import { defineConfig } from "vitest/config";
import { cloudflarePool, cloudflareTest } from "@cloudflare/vitest-pool-workers";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          SETUP_TOKEN: "test-setup-token-123",
          CFPRESS_ENCRYPTION_KEY: "dGVzdC1rZXktMTIzNDU2Nzg5MGFiY2RlZg==",
        },
      },
    }),
  ],
  test: {
    pool: cloudflarePool({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          SETUP_TOKEN: "test-setup-token-123",
          CFPRESS_ENCRYPTION_KEY: "dGVzdC1rZXktMTIzNDU2Nzg5MGFiY2RlZg==",
        },
      },
    }),
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
  },
});