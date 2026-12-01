import { defineConfig } from "vitest/config";

// Its own config, so vitest does not climb up to the frontend's and load React's plugin.
export default defineConfig({ test: { environment: "node", include: ["src/**/*.test.ts"] } });
