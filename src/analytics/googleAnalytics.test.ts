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

  it("returns empty string for malformed or non-http(s) URLs", () => {
    expect(toAnalyticsPageLocation("not a valid url")).toBe("")
    expect(
      toAnalyticsPageLocation("android-app://com.delta.app/wc?uri=x"),
    ).toBe("")
  })
})

describe("loadGoogleAnalytics", () => {
  const appendChild = vi.fn()
  const fakeWindow: Record<string, unknown> = {}
  const fakeDocument: Record<string, unknown> = {}

  beforeEach(() => {
    for (const key of Object.keys(fakeWindow)) delete fakeWindow[key]
    fakeWindow.location = {
      href: "https://goodwallet.xyz/wc?uri=wc%3Asecret&utm_source=delta",
    }
    appendChild.mockReset()
    fakeDocument.createElement = () => ({})
    fakeDocument.head = { appendChild }
    fakeDocument.referrer = ""
    vi.stubGlobal("window", fakeWindow)
    vi.stubGlobal("document", fakeDocument)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("queues set and config commands with the cleaned address and no ad signals", () => {
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[0][0]).toBe("js")
    expect(commands[1]).toEqual([
      "set",
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "",
      },
    ])
    expect(commands[2]).toEqual([
      "config",
      MEASUREMENT_ID,
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "",
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      },
    ])
    expect(commands).toHaveLength(3)
  })

  it("sanitizes sensitive query params from document.referrer and ignores malformed referrers", () => {
    fakeDocument.referrer =
      "https://goodwallet.xyz/wc?uri=wc%3Asecret&inviteCode=ABC&utm_source=ref"
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[1]).toEqual([
      "set",
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "https://goodwallet.xyz/wc?utm_source=ref",
      },
    ])
    expect(commands[2]).toEqual([
      "config",
      MEASUREMENT_ID,
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "https://goodwallet.xyz/wc?utm_source=ref",
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      },
    ])
  })

  it("falls back to empty page_referrer when document.referrer is malformed", () => {
    fakeDocument.referrer = "android-app://com.delta.app"
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[2]).toEqual([
      "config",
      MEASUREMENT_ID,
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
        page_referrer: "",
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      },
    ])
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
