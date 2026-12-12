import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// P044-T001 skeleton: minimal Vite config. Test/e2e wiring is added by
// T010/T011; resolver/CLI/UI code is owned by later tasks.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
