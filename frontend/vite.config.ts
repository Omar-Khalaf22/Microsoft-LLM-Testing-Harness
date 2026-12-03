import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const backendTarget = process.env.HARNESS_DEV_API_URL ?? "http://127.0.0.1:8027";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    restoreMocks: true,
  },
  server: {
    host: "127.0.0.1", port: 5177, strictPort: true,
    proxy: {
      "/runs": backendTarget, "/history": backendTarget,
      "/evaluation": backendTarget, "/assistant": backendTarget,
      "/evidence": backendTarget, "/health": backendTarget,
      "/ready": backendTarget, "/auth": backendTarget,
      "/tests": backendTarget, "/suites": backendTarget,
      "/model-profiles": backendTarget, "/previews": backendTarget,
      "/executions": backendTarget,
    },
  },
});
