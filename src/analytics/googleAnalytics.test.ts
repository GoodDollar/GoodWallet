import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  loadGoogleAnalytics,
  setGoogleAnalyticsDisabled,
  toAnalyticsPageLocation,
} from "./googleAnalytics"

const MEASUREMENT_ID = "G-TEST123456"

describe("toAnalyticsPageLocation", () => {
  it("drops the WalletConnect pairing link from the address", () => {
    expect(
      toAnalyticsPageLocation(
        "https://goodwallet.xyz/wc?uri=wc%3Aabc%402%3FsymKey%3Dsecret&requestId=1",
      ),
    ).toBe("https://goodwallet.xyz/wc")
  })

  it("drops invite codes, GoodID results and the hash", () => {
    expect(
      toAnalyticsPageLocation(
        "https://goodwallet.xyz/en?inviteCode=ABC&verified=true&chain=42220#top",
      ),
    ).toBe("https://goodwallet.xyz/en")
  })

  it("keeps campaign tags only", () => {
    expect(
      toAnalyticsPageLocation(
        "https://goodwallet.xyz/en?utm_source=x&inviteCode=ABC&utm_campaign=launch",
      ),
    ).toBe("https://goodwallet.xyz/en?utm_source=x&utm_campaign=launch")
  })
})

describe("loadGoogleAnalytics", () => {
  const appendChild = vi.fn()
  const fakeWindow: Record<string, unknown> = {}

  beforeEach(() => {
    for (const key of Object.keys(fakeWindow)) delete fakeWindow[key]
    fakeWindow.location = {
      href: "https://goodwallet.xyz/wc?uri=wc%3Asecret&utm_source=delta",
    }
    appendChild.mockReset()
    vi.stubGlobal("window", fakeWindow)
    vi.stubGlobal("document", {
      createElement: () => ({}),
      head: { appendChild },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("queues one config command with the cleaned address and no ad signals", () => {
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[0][0]).toBe("js")
    expect(commands[1]).toEqual([
      "config",
      MEASUREMENT_ID,
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "",
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      },
    ])
    expect(commands).toHaveLength(2)
  })

  it("loads the Google tag script for the measurement ID", () => {
    loadGoogleAnalytics(MEASUREMENT_ID)

    expect(appendChild).toHaveBeenCalledWith({
      async: true,
      src: `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`,
    })
  })

  it("sets and clears the opt-out flag", () => {
    setGoogleAnalyticsDisabled(MEASUREMENT_ID, true)
    expect(fakeWindow[`ga-disable-${MEASUREMENT_ID}`]).toBe(true)

    setGoogleAnalyticsDisabled(MEASUREMENT_ID, false)
    expect(fakeWindow[`ga-disable-${MEASUREMENT_ID}`]).toBe(false)
  })
})
