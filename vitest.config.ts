import { cloudflareTest } from "@cloudflare/vitest-pool-workers";

export default cloudflareTest({
  test: {
    include: ["tests/**/*.test.ts"],
    poolOptions: {
      workers: {
        miniflare: {
          workers: [
            {
              main: "src/worker/index.ts",
              compatibilityDate: "2026-12-02",
              compatibilityFlags: ["nodejs_compat"],
              bindings: {
                DB: {
                  id: "00000000-0000-0000-0000-000000000000",
                },
                KV: "00000000000000000000000000000000",
                AI: {},
              },
            },
          ],
        },
      },
    },
  },
});