import { defineConfig, devices } from "@playwright/test";

// P044-T001 skeleton: minimal Playwright config for local-only E2E tests.
// E2E suites and fixtures are owned by T011. Browsers are NOT installed by
// this project; the VM already has Playwright browser builds cached under
// ~/.cache/ms-playwright (see docs/ENVIRONMENT_LOCK.md).
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run preview",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
