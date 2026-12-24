import { defineConfig, devices } from "@playwright/test"

// Keep the ordinary screenshot suite unchanged. This suite exercises the real
// claim view, not its screenshot-only RequireWhitelist substitute.
export default defineConfig({
  testDir: "./tests-playwright",
  testMatch: "rpc-fallback.qa.ts",
  outputDir: "tests-playwright/artifacts/rpc-fallback",
  workers: 1,
  timeout: 150_000,
  expect: { timeout: 60_000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:4319",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "yarn next dev --turbo -p 4319",
    url: "http://localhost:4319",
    timeout: 150_000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      NEXT_PUBLIC_PLAYWRIGHT_TEST_MODE: "false",
      NEXT_PUBLIC_LOGIN_GOOGLE_ENABLED: "false",
      NEXT_PUBLIC_LOGIN_FACEBOOK_ENABLED: "false",
      NEXT_PUBLIC_LOGIN_PWLESS_ENABLED: "false",
      NEXT_PUBLIC_TEST_LOGIN_ENABLED: "true",
      // Public deterministic fixture seed, same as the normal screenshot suite.
      NEXT_PUBLIC_TEST_LOGIN_MASTER_SEED:
        "4c4d6a7e5f6a8b9c0d1e2f30415263748596a7b8c9d0e1f2031425364758697a",
      NEXT_PUBLIC_TEST_LOGIN_USER_NAME: "Playwright test wallet",
      NEXT_PUBLIC_TEST_LOGIN_PROFILE_IMAGE: "/icon.svg",
      NEXT_PUBLIC_GOODDOLLAR_CONTRACTS: "production",
      NEXT_PUBLIC_FUSE_RPC_URL: "https://fuse-primary.rpc.test",
      NEXT_PUBLIC_CELO_RPC_URL: "https://celo-primary.rpc.test",
      NEXT_PUBLIC_XDC_RPC_URL: "https://xdc-primary.rpc.test",
      NEXT_PUBLIC_EVM_RPC_FALLBACKS:
        '{"122":["https://fuse-fallback.rpc.test"],"42220":["https://celo-fallback.rpc.test"],"50":["https://xdc-fallback.rpc.test"]}',
    },
  },
})
