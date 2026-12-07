import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { config } from "../../config"
import { trackingPreferences } from "../stores/trackingPreferencesStore"
import {
  loadGoogleAnalytics,
  setGoogleAnalyticsDisabled,
  toAnalyticsEventName,
  toAnalyticsEventParams,
  toAnalyticsPageLocation,
  trackGoogleAnalyticsEvent,
} from "./googleAnalytics"
import { AnalyticsEventTypes } from "./types"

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

describe("toAnalyticsEventName", () => {
  it("maps every AnalyticsEventTypes value to a unique, valid GA4 event name <= 40 chars", () => {
    const seen = new Set<string>()
    for (const eventType of Object.values(AnalyticsEventTypes)) {
      const gaName = toAnalyticsEventName(eventType)
      expect(gaName.length).toBeLessThanOrEqual(40)
      expect(gaName).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/)
      expect(seen.has(gaName)).toBe(false)
      seen.add(gaName)
    }
  })

  it("shortens event names that exceed the 40-char GA4 limit", () => {
    expect(
      toAnalyticsEventName(
        AnalyticsEventTypes.GoodDollarOneTimeRewardClaimSucceeded,
      ),
    ).toBe("GoodDollar_OneTime_Reward_Claim_Success")
  })
})

describe("toAnalyticsEventParams", () => {
  const pageLocation = "https://goodwallet.xyz/en"

  it("strips PII and sensitive payload fields", () => {
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.GoodDollarWhitelistSynced,
          address: "0x1234567890abcdef",
        },
        pageLocation,
      ),
    ).toEqual({ page_location: pageLocation })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.ReceiveQRCodeScanned,
          data: "wc:secret@2?symKey=abc",
        },
        pageLocation,
      ),
    ).toEqual({ page_location: pageLocation })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.ActivityHistoryExpand,
          txHash: "0xdeadbeef",
        },
        pageLocation,
      ),
    ).toEqual({ page_location: pageLocation })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.SwapPrecheckFailed,
          chainId: 42220,
          requiredBalance: "10",
          availableBalance: "5",
          txSerialized: "0x02f8...",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      chainId: 42220,
      requiredBalance: "10",
      availableBalance: "5",
    })
  })

  it("serializes array params and truncates values over 100 chars", () => {
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.WalletConnectSessionProposal,
          origin: "https://app.example.com",
          chainIds: ["eip155:42220", "eip155:122"],
          methods: ["eth_sendTransaction", "personal_sign"],
          response: "accepted",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      origin: "https://app.example.com",
      chainIds: "eip155:42220,eip155:122",
      methods: "eth_sendTransaction,personal_sign",
      response: "accepted",
    })

    const longReason = "e".repeat(150)
    const params = toAnalyticsEventParams(
      {
        type: AnalyticsEventTypes.GoodDollarClaimFailed,
        subType: "ubi",
        chainId: 42220,
        error: longReason,
      },
      pageLocation,
    )
    expect(params.error).toBe("e".repeat(100))
  })

  it("sanitizes url parameters to drop non-utm query strings", () => {
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.NewsItemClicked,
          url: "https://gooddollar.org/news?token=secret&utm_source=wallet",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      url: "https://gooddollar.org/news?utm_source=wallet",
    })
  })
})

describe("trackGoogleAnalyticsEvent", () => {
  const gtag = vi.fn()
  const fakeWindow: Record<string, unknown> = {}
  const originalMeasurementId = config.googleAnalyticsConfig.measurementId
  const originalConsent = trackingPreferences.Amplitude

  beforeEach(() => {
    gtag.mockReset()
    for (const key of Object.keys(fakeWindow)) delete fakeWindow[key]
    fakeWindow.location = {
      href: "https://goodwallet.xyz/wc?uri=wc%3Asecret&utm_source=delta",
    }
    fakeWindow.localStorage = { setItem: vi.fn() }
    fakeWindow.gtag = gtag
    vi.stubGlobal("window", fakeWindow)
    config.googleAnalyticsConfig.measurementId = MEASUREMENT_ID
    trackingPreferences.Amplitude = "allowed"
  })

  afterEach(async () => {
    config.googleAnalyticsConfig.measurementId = originalMeasurementId
    trackingPreferences.Amplitude = originalConsent
    await Promise.resolve()
    vi.unstubAllGlobals()
  })

  it("sends sanitized event and page_location to gtag when allowed", () => {
    trackGoogleAnalyticsEvent({
      type: AnalyticsEventTypes.GoodDollarClaimSucceeded,
      subType: "ubi",
      chainId: 42220,
      amount: 100,
      usdAmount: 0.05,
    })

    expect(gtag).toHaveBeenCalledWith("event", "GoodDollar_Claim_Succeeded", {
      page_location: "https://goodwallet.xyz/wc?utm_source=delta",
      subType: "ubi",
      chainId: 42220,
      amount: 100,
      usdAmount: 0.05,
    })
  })

  it("does not send events when consent is denied or unknown", () => {
    trackingPreferences.Amplitude = "denied"
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    trackingPreferences.Amplitude = "unknown"
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    expect(gtag).not.toHaveBeenCalled()
  })

  it("does not send events when measurementId is unset or gtag is unavailable", () => {
    config.googleAnalyticsConfig.measurementId = undefined
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    config.googleAnalyticsConfig.measurementId = MEASUREMENT_ID
    delete fakeWindow.gtag
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    expect(gtag).not.toHaveBeenCalled()
  })
})
