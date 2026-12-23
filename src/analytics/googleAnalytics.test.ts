import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { config } from "../../config"
import { trackingPreferences } from "../stores/trackingPreferencesStore"
import {
  clearGoogleAnalyticsUser,
  discardPendingGoogleAnalytics,
  flushPendingGoogleAnalytics,
  identifyGoogleAnalyticsUser,
  loadGoogleAnalytics,
  normalizeErrorReason,
  setGoogleAnalyticsDisabled,
  toAnalyticsEventName,
  toAnalyticsEventParams,
  toAnalyticsPageLocation,
  trackGoogleAnalyticsEvent,
} from "./googleAnalytics"
import { AnalyticsEventTypes, AvailableMethodsNames } from "./types"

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
  const createElement = vi.fn((tagName: string) => ({ tagName }))
  const fakeWindow: Record<string, unknown> = {}
  const fakeDocument: Record<string, unknown> = {}

  beforeEach(() => {
    discardPendingGoogleAnalytics()
    for (const key of Object.keys(fakeWindow)) delete fakeWindow[key]
    fakeWindow.location = {
      href: "https://goodwallet.xyz/wc?uri=wc%3Asecret&utm_source=delta",
    }
    appendChild.mockReset()
    createElement.mockClear()
    fakeDocument.createElement = createElement
    fakeDocument.head = { appendChild }
    fakeDocument.referrer = ""
    vi.stubGlobal("window", fakeWindow)
    vi.stubGlobal("document", fakeDocument)
  })

  afterEach(() => {
    discardPendingGoogleAnalytics()
    vi.unstubAllGlobals()
  })

  it("queues set (page_location only) and config commands with no ad signals", () => {
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[0][0]).toBe("js")
    expect(commands[1]).toEqual([
      "set",
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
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

  it("passes sanitized document.referrer only in config, not in persistent set", () => {
    fakeDocument.referrer =
      "https://goodwallet.xyz/wc?uri=wc%3Asecret&inviteCode=ABC&utm_source=ref"
    loadGoogleAnalytics(MEASUREMENT_ID)

    const dataLayer = fakeWindow.dataLayer as ArrayLike<unknown>[]
    const commands = dataLayer.map((entry) => Array.from(entry))
    expect(commands[1]).toEqual([
      "set",
      {
        page_location: "https://goodwallet.xyz/wc?utm_source=delta",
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

  it("creates and appends a script element for the measurement ID", () => {
    loadGoogleAnalytics(MEASUREMENT_ID)

    expect(createElement).toHaveBeenCalledWith("script")
    expect(appendChild).toHaveBeenCalledWith({
      tagName: "script",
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

describe("normalizeErrorReason", () => {
  it("parses JSON-stringified ethers errors and strips detail blobs and hex strings", () => {
    const raw = JSON.stringify({
      code: "CALL_EXCEPTION",
      shortMessage: "execution reverted",
      message:
        'execution reverted (action="estimateGas", transaction="0x1234567890abcdef", from="0xabcdef1234567890")',
    })
    expect(normalizeErrorReason(raw)).toBe("CALL_EXCEPTION: execution reverted")
  })

  it("strips LI.FI SDK version footers, chunk URLs, and long hex strings", () => {
    const raw =
      'SwapError : Failed for 0x1234567890abcdef1234567890abcdef12345678 at https://goodwallet.xyz/_next/static/chunks/123.js (transaction="0xdeadbeef00112233")\nLI.FI SDK version: 3.12.0'
    expect(normalizeErrorReason(raw)).toBe("SwapError : Failed for at")
  })

  it("truncates long error reasons to 100 chars", () => {
    expect(normalizeErrorReason("e".repeat(150))).toBe("e".repeat(100))
  })
})

describe("toAnalyticsEventParams", () => {
  const pageLocation = "https://goodwallet.xyz/en"

  it("excludes dead and server-only events", () => {
    expect(
      toAnalyticsEventParams(
        { type: AnalyticsEventTypes.TokensCacheUpdated },
        pageLocation,
      ),
    ).toBeNull()
    expect(
      toAnalyticsEventParams(
        { type: AnalyticsEventTypes.TokensSavedPerChain, amountOfTokens: 10 },
        pageLocation,
      ),
    ).toBeNull()
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.WalletSignedMessageConfirmed,
          chainName: "Celo",
          methodName: AvailableMethodsNames.SignMessage,
        },
        pageLocation,
      ),
    ).toBeNull()
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.WalletSignedMessageCancelled,
          chainName: "Celo",
          methodName: AvailableMethodsNames.SignMessage,
        },
        pageLocation,
      ),
    ).toBeNull()
  })

  it("omits disallowed sensitive and high-cardinality fields via allowlist", () => {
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
      chainId: "42220",
    })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.NewsItemClicked,
          url: "https://gooddollar.org/news?token=secret",
        },
        pageLocation,
      ),
    ).toEqual({ page_location: pageLocation })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.SendSucceeded,
          chainId: 42220,
          symbol: "G$",
          amount: 100,
          usdAmount: Number.NaN,
          tokenAddress: "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      chainId: "42220",
      symbol: "G$",
      amount: 100,
    })
  })

  it("renames colliding GA4 params, sanitizes wcOrigin, and formats chainId/booleans as strings", () => {
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.CurrencySelected,
          currency: "BTC",
          previousCurrency: "USD",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      displayCurrency: "BTC",
      previousCurrency: "USD",
    })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.WalletConnectSessionRequest,
          method: "eth_sendTransaction",
          chainId: "eip155:42220",
          response: "accepted",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      wcMethod: "eth_sendTransaction",
      chainId: "eip155:42220",
      response: "accepted",
    })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.WalletConnectSessionProposal,
          origin: "https://app.example.com/connect?secret=123",
          chainIds: ["eip155:42220", "eip155:122"],
          methods: ["eth_sendTransaction", "personal_sign"],
          response: "accepted",
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      wcOrigin: "https://app.example.com",
      response: "accepted",
    })

    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.LoggedIn,
          authProvider: "google",
          sessionOrigin: "web",
          isDeltaMobile: false,
          isPasskeyEnabled: true,
          versionHash: "abc123",
          isPwa: true,
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      authProvider: "google",
      sessionOrigin: "web",
      isDeltaMobile: "false",
      isPasskeyEnabled: "true",
      isPwa: "true",
    })
  })

  it("normalizes error and reason fields into errorReason", () => {
    expect(
      toAnalyticsEventParams(
        {
          type: AnalyticsEventTypes.GoodDollarClaimFailed,
          subType: "ubi",
          chainId: 42220,
          error:
            '{"code":"INSUFFICIENT_FUNDS","message":"insufficient funds for 0x1234567890abcdef"}',
        },
        pageLocation,
      ),
    ).toEqual({
      page_location: pageLocation,
      subType: "ubi",
      chainId: "42220",
      errorReason: "INSUFFICIENT_FUNDS: insufficient funds for",
    })
  })
})

describe("trackGoogleAnalyticsEvent, identity, and pre-consent queue", () => {
  const gtag = vi.fn()
  const fakeWindow: Record<string, unknown> = {}
  const originalMeasurementId = config.googleAnalyticsConfig.measurementId
  const originalConsent = trackingPreferences.Amplitude

  beforeEach(() => {
    discardPendingGoogleAnalytics()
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
    discardPendingGoogleAnalytics()
    config.googleAnalyticsConfig.measurementId = originalMeasurementId
    trackingPreferences.Amplitude = originalConsent
    await Promise.resolve()
    vi.unstubAllGlobals()
  })

  it("sends allowlisted event and page_location to gtag when allowed", () => {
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
      chainId: "42220",
      amount: 100,
      usdAmount: 0.05,
    })
  })

  it("sets lowercase user_id and wallet_address on identify and clears all user properties on logout", () => {
    identifyGoogleAnalyticsUser("0xAbCdEf1234567890")
    expect(gtag).toHaveBeenNthCalledWith(1, "set", {
      user_id: "0xabcdef1234567890",
    })
    expect(gtag).toHaveBeenNthCalledWith(2, "set", "user_properties", {
      wallet_address: "0xabcdef1234567890",
    })

    trackGoogleAnalyticsEvent({
      type: AnalyticsEventTypes.LoggedIn,
      authProvider: "google",
      sessionOrigin: "web",
      isDeltaMobile: false,
      isPasskeyEnabled: true,
      versionHash: "deadbeef",
      isPwa: true,
    })
    expect(gtag).toHaveBeenNthCalledWith(3, "set", "user_properties", {
      auth_provider: "google",
      session_origin: "web",
      is_delta_mobile: "false",
      is_passkey_enabled: "true",
      is_pwa: "true",
    })

    clearGoogleAnalyticsUser()
    expect(gtag).toHaveBeenCalledWith("set", { user_id: null })
    expect(gtag).toHaveBeenCalledWith("set", "user_properties", {
      wallet_address: null,
      auth_provider: null,
      session_origin: null,
      is_delta_mobile: null,
      is_passkey_enabled: null,
      is_pwa: null,
    })
  })

  it("buffers up to 20 events and pending user_id while consent is unknown, then flushes on allowed", () => {
    trackingPreferences.Amplitude = "unknown"

    identifyGoogleAnalyticsUser("0xAbCdEf1234567890")
    for (let i = 0; i < 25; i++) {
      trackGoogleAnalyticsEvent({
        type: AnalyticsEventTypes.ActivityHistoryFilter,
        chainId: i,
      })
    }
    expect(gtag).not.toHaveBeenCalled()

    trackingPreferences.Amplitude = "allowed"
    flushPendingGoogleAnalytics()

    expect(gtag).toHaveBeenNthCalledWith(1, "set", {
      user_id: "0xabcdef1234567890",
    })
    expect(gtag).toHaveBeenNthCalledWith(2, "set", "user_properties", {
      wallet_address: "0xabcdef1234567890",
    })
    const eventCalls = gtag.mock.calls.filter((call) => call[0] === "event")
    expect(eventCalls).toHaveLength(20)
    expect(eventCalls[0][2]).toMatchObject({ chainId: "0" })
    expect(eventCalls[19][2]).toMatchObject({ chainId: "19" })
  })

  it("discards queued events and user_id when consent is denied", () => {
    trackingPreferences.Amplitude = "unknown"
    identifyGoogleAnalyticsUser("0xAbCdEf1234567890")
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    trackingPreferences.Amplitude = "denied"
    discardPendingGoogleAnalytics()

    trackingPreferences.Amplitude = "allowed"
    flushPendingGoogleAnalytics()
    expect(gtag).not.toHaveBeenCalled()
  })

  it("does not send events when consent is denied or measurementId is unset", () => {
    trackingPreferences.Amplitude = "denied"
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    trackingPreferences.Amplitude = "allowed"
    config.googleAnalyticsConfig.measurementId = undefined
    trackGoogleAnalyticsEvent({ type: AnalyticsEventTypes.LoggedOut })

    expect(gtag).not.toHaveBeenCalled()
  })
})
