import { expect, type Page, type TestInfo, test } from "@playwright/test"

const captureScreenshot = async (
  page: Page,
  testInfo: TestInfo,
  name: string,
) => {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    animations: "disabled",
    caret: "hide",
    path: testInfo.snapshotPath(name),
    fullPage: true,
  })
}

const preparePage = async (page: Page, showOnboarding: boolean) => {
  await page.context().route("**/*", (route) => {
    const { hostname, pathname } = new URL(route.request().url())
    if (pathname === "/api/tokens") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ tokens: {} }),
      })
    }
    if (hostname === "fonts.googleapis.com") {
      return route.fulfill({
        contentType: "text/css",
        body: '@font-face { font-family: "Inter"; src: local("Arial"); }',
      })
    }
    return hostname === "localhost" ? route.continue() : route.abort()
  })
  await page.addInitScript(
    ({ showOnboarding }) => {
      localStorage.setItem("ShowWelcomeDialog", String(showOnboarding))
      localStorage.setItem("defaultLoginMethod", JSON.stringify("testlogin"))
      localStorage.setItem("Tracking_Sentry", "denied")
      localStorage.setItem("Tracking_Amplitude", "denied")
      sessionStorage.setItem("gd-claim-view-seen", "true")
      sessionStorage.removeItem("deep_link_url")
    },
    { showOnboarding },
  )
}

const login = async (page: Page) => {
  await page.goto("/en?login=master_seed")
  await page.getByRole("button", { name: "Playwright test wallet" }).click()
  await expect(page.getByTestId("wallet-actions")).toBeVisible()
}

const openTestFixtureWidget = async (page: Page, testInfo: TestInfo) => {
  const walletActions = page.getByTestId("wallet-actions")
  const fixtureLink = walletActions.getByRole("link", { name: "Test Fixture" })

  if (testInfo.project.name === "mobile") {
    const actionsToggle = page.getByTestId("wallet-actions-toggle")
    await expect(actionsToggle).toBeVisible()
    if (!(await fixtureLink.isVisible())) {
      await actionsToggle.getByRole("button").click()
    }
  }

  await expect(fixtureLink).toBeVisible()
  await expect(fixtureLink).toHaveAttribute("href", "/en/test-fixture")
  await fixtureLink.click()
  await page.waitForURL(/\/en\/test-fixture/, { timeout: 60_000 })
  await expect(page.getByTestId("test-fixture-widget")).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText("Test Fixture Widget")).toBeVisible()
}

test("captures the locale-aware onboarding and login entry", async ({
  page,
}, testInfo) => {
  await preparePage(page, true)
  await page.goto("/da?login=master_seed")

  await expect(
    page.getByText("Velkommen til din nye og forbedrede GoodWallet!"),
  ).toBeVisible()
  await captureScreenshot(page, testInfo, "login-onboarding-da.png")

  await page.getByRole("button", { name: "Sign In" }).click()
  await expect(
    page.getByRole("button", { name: "Playwright test wallet" }),
  ).toBeVisible()
})

test("captures the authenticated home balance and responsive action grid", async ({
  page,
}, testInfo) => {
  await preparePage(page, false)
  await login(page)

  await expect(page.getByText("$124.68")).toBeVisible()
  const walletActions = page.getByTestId("wallet-actions")
  await expect(walletActions).toBeVisible()
  await expect(walletActions.getByRole("link")).toHaveCount(7)
  await expect(walletActions.getByRole("link").first()).toHaveAttribute(
    "href",
    "/en/gooddollar",
  )
  await expect(
    walletActions.getByRole("link", { name: "Test Fixture" }),
  ).toHaveAttribute("href", "/en/test-fixture")
  // The Invite rewards shortcut is always rendered last, after widget actions.
  await expect(walletActions.getByRole("link").last()).toHaveText(
    "Invite rewards",
  )
  await expect(walletActions.getByRole("link").last()).toHaveAttribute(
    "href",
    "/en/gooddollar?tab=invite",
  )

  if (testInfo.project.name === "mobile") {
    const actionsToggle = page.getByTestId("wallet-actions-toggle")
    await expect(actionsToggle).toBeVisible()
    await actionsToggle.getByRole("button").click()
  }

  await captureScreenshot(page, testInfo, "home-balances-overflow-en.png")
})

test("opens the registered test fixture widget from the dashboard", async ({
  page,
}, testInfo) => {
  await preparePage(page, false)
  await login(page)
  await openTestFixtureWidget(page, testInfo)
})

test("rejects unregistered widget routes", async ({ page }) => {
  await preparePage(page, false)
  await login(page)
  await page.goto("/en/not-a-registered-widget")
  await expect(page.getByRole("heading", { name: "404" })).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "This page could not be found." }),
  ).toBeVisible()
  await expect(page.getByTestId("test-fixture-widget")).toHaveCount(0)
})

test("captures the claim verification requirement", async ({
  page,
}, testInfo) => {
  await preparePage(page, false)
  await login(page)
  const goodDollarLink = page.getByRole("link", { name: "GoodDollar" })
  await expect(goodDollarLink).toHaveAttribute("href", "/en/gooddollar")
  await goodDollarLink.click()
  await page.waitForURL(/\/en\/gooddollar/, { timeout: 60_000 })

  await expect(
    page.getByText(
      "Before you can start to claim your GoodDollars you first need to pass face verification to whitelist your account.",
    ),
  ).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("button", { name: "Verify" })).toBeVisible()
  await captureScreenshot(page, testInfo, "claim-requires-verification-en.png")
})

test("opens the GoodDollar invite rewards tab from the dashboard shortcut", async ({
  page,
}, testInfo) => {
  await preparePage(page, false)
  await login(page)

  const walletActions = page.getByTestId("wallet-actions")
  const inviteRewardsLink = walletActions.getByRole("link", {
    name: "Invite rewards",
  })

  if (testInfo.project.name === "mobile") {
    const actionsToggle = page.getByTestId("wallet-actions-toggle")
    await expect(actionsToggle).toBeVisible()
    if (!(await inviteRewardsLink.isVisible())) {
      await actionsToggle.getByRole("button").click()
    }
  }

  await expect(inviteRewardsLink).toBeVisible()
  await inviteRewardsLink.click()
  await page.waitForURL(/\/en\/gooddollar\?tab=invite/, { timeout: 60_000 })

  // Every tab button is always rendered, so assert the selected state of each tab
  // instead of mere presence: Invite Rewards is selected and no other tab is.
  await expect(
    page.getByRole("tab", { name: "Invite Rewards" }),
  ).toHaveAttribute("aria-selected", "true", { timeout: 30_000 })
  await expect(page.getByRole("tab", { name: "Claim" })).toHaveAttribute(
    "aria-selected",
    "false",
  )
  await expect(page.getByRole("tab", { name: "News" })).toHaveAttribute(
    "aria-selected",
    "false",
  )
  await expect(
    page.getByText(
      "Before you can start to claim your GoodDollars you first need to pass face verification to whitelist your account.",
    ),
  ).toHaveCount(0)
})

test("selects the invite rewards tab when navigating within the already open GoodDollar page", async ({
  page,
}) => {
  await preparePage(page, false)
  await login(page)

  await page.getByRole("link", { name: "GoodDollar" }).click()
  await page.waitForURL(/\/en\/gooddollar$/, { timeout: 60_000 })
  await expect(page.getByRole("tab", { name: "Claim" })).toHaveAttribute(
    "aria-selected",
    "true",
    { timeout: 30_000 },
  )

  // Client-side navigation to the same route with a new `tab` query: the page stays
  // mounted, so the tabs must follow the URL rather than keep their initial selection.
  await page.evaluate(() =>
    window.history.pushState(null, "", "/en/gooddollar?tab=invite"),
  )

  await expect(
    page.getByRole("tab", { name: "Invite Rewards" }),
  ).toHaveAttribute("aria-selected", "true", { timeout: 30_000 })
  await expect(page.getByRole("tab", { name: "Claim" })).toHaveAttribute(
    "aria-selected",
    "false",
  )
})

test("force-refreshes UTXO balances when clicking the refresh button near total balance", async ({
  page,
}) => {
  let mempoolBalanceRequests = 0
  await page.context().route("**/*", (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === "/api/tokens") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          tokens: {
            "20000000000001": [
              {
                address: "bitcoin",
                chainId: 20000000000001,
                symbol: "BTC",
                decimals: 8,
                name: "Bitcoin",
                priceUSD: "100000",
              },
            ],
          },
        }),
      })
    }
    if (
      url.hostname === "mempool.space" &&
      url.pathname.startsWith("/api/address/")
    ) {
      mempoolBalanceRequests += 1
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
      })
    }
    if (url.hostname === "fonts.googleapis.com") {
      return route.fulfill({
        contentType: "text/css",
        body: '@font-face { font-family: "Inter"; src: local("Arial"); }',
      })
    }
    return url.hostname === "localhost" ? route.continue() : route.abort()
  })

  await page.addInitScript(() => {
    localStorage.setItem("ShowWelcomeDialog", "false")
    localStorage.setItem("defaultLoginMethod", JSON.stringify("testlogin"))
    localStorage.setItem("Tracking_Sentry", "denied")
    localStorage.setItem("Tracking_Amplitude", "denied")
    sessionStorage.setItem("gd-claim-view-seen", "true")
    sessionStorage.removeItem("deep_link_url")
  })

  await login(page)
  await expect(page.getByText("$124.68")).toBeVisible()
  await expect.poll(() => mempoolBalanceRequests).toBeGreaterThanOrEqual(1)
  const initialCount = mempoolBalanceRequests

  const refreshButton = page.getByRole("button", { name: "Refresh balances" })
  await expect(refreshButton).toBeVisible()
  await refreshButton.click()

  // Clicking refresh must not open the currency selector drawer
  await expect(page.getByText("EUR", { exact: true })).toHaveCount(0)

  // Force refresh clears UTXO cache and triggers a fresh balance request
  await expect.poll(() => mempoolBalanceRequests).toBeGreaterThan(initialCount)
})
