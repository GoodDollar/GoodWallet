// Google Analytics: sends initial page_view, user identity/properties, and
// allowlisted client-side wallet events after the user allows analytics tracking.

import { config } from "../../config"
import { trackingPreferences } from "../stores/trackingPreferencesStore"
import { type AnalyticsEvent, AnalyticsEventTypes } from "./types"

type Gtag = (...args: unknown[]) => void

type GoogleAnalyticsWindow = Window & {
  dataLayer?: unknown[]
  gtag?: Gtag
}

const CAMPAIGN_PARAM_PREFIX = "utm_"
const MAX_GA_EVENT_NAME_LENGTH = 40
const MAX_GA_PARAM_VALUE_LENGTH = 100
const MAX_PENDING_EVENTS = 20

// GA4 drops event names longer than 40 characters.
const GA_EVENT_NAME_OVERRIDES: Partial<Record<AnalyticsEventTypes, string>> = {
  [AnalyticsEventTypes.GoodDollarOneTimeRewardClaimSucceeded]:
    "GoodDollar_OneTime_Reward_Claim_Success",
}

type RawGaParamValue = string | number | undefined
type GaEventParams = Record<string, string | number>

type EventParamMapper<T extends AnalyticsEvent["type"]> =
  | ((
      event: Extract<AnalyticsEvent, { type: T }>,
    ) => Record<string, RawGaParamValue>)
  | null

const truncateParamValue = (value: string): string =>
  value.length > MAX_GA_PARAM_VALUE_LENGTH
    ? value.slice(0, MAX_GA_PARAM_VALUE_LENGTH)
    : value

const toOriginOnly = (href: string): string => {
  try {
    const url = new URL(href)
    if (url.protocol !== "http:" && url.protocol !== "https:") return ""
    return url.origin
  } catch {
    return ""
  }
}

const extractJsonErrorText = (raw: string): string => {
  if (!raw.startsWith("{")) return raw
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const nestedError =
      parsed.error && typeof parsed.error === "object"
        ? (parsed.error as Record<string, unknown>)
        : undefined
    const infoError =
      parsed.info &&
      typeof parsed.info === "object" &&
      (parsed.info as Record<string, unknown>).error &&
      typeof (parsed.info as Record<string, unknown>).error === "object"
        ? ((parsed.info as Record<string, unknown>).error as Record<
            string,
            unknown
          >)
        : undefined

    const code = parsed.code ?? nestedError?.code ?? infoError?.code
    const message =
      parsed.shortMessage ??
      parsed.reason ??
      parsed.message ??
      nestedError?.message ??
      infoError?.message

    const codeStr =
      typeof code === "string" || typeof code === "number" ? String(code) : ""
    const msgStr = typeof message === "string" ? message : ""

    if (codeStr && msgStr) {
      return msgStr.includes(codeStr) ? msgStr : `${codeStr}: ${msgStr}`
    }
    return msgStr || codeStr || raw
  } catch {
    return raw
  }
}

/**
 * Normalizes free-form error/reason strings so identical errors group cleanly
 * in GA4 without leaking transaction blobs, hex addresses, or SDK footers.
 */
export const normalizeErrorReason = (raw: string): string => {
  const trimmed = raw.trim()
  if (!trimmed) return ""

  const extracted = extractJsonErrorText(trimmed)
  const cleaned = extracted
    // Strip LI.FI SDK version footers
    .replace(/\s*LI\.FI SDK version:[^\n]*/gi, "")
    // Strip ethers detail blobs like (action="...", transaction="0x...", ...)
    .replace(/\s*\([a-zA-Z0-9_]+=[^)]*\)?/g, "")
    // Strip URLs / chunk URLs
    .replace(/https?:\/\/\S+/gi, "")
    // Strip long 0x hex strings (addresses, tx hashes, calldata)
    .replace(/0x[0-9a-fA-F]{8,}/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\s:,-]+$/, "")
    .trim()

  return truncateParamValue(cleaned)
}

// Exhaustive allowlist over AnalyticsEvent["type"].
// Null entries are dead or server-only events excluded from GA4.
const GA_EVENT_MAPPERS: {
  [K in AnalyticsEvent["type"]]: EventParamMapper<K>
} = {
  [AnalyticsEventTypes.LoggedIn]: (e) => ({
    authProvider: e.authProvider,
    sessionOrigin: e.sessionOrigin,
    isDeltaMobile: String(e.isDeltaMobile),
    isPasskeyEnabled: String(e.isPasskeyEnabled),
    isPwa: String(e.isPwa),
  }),
  [AnalyticsEventTypes.LoggedOut]: () => ({}),
  [AnalyticsEventTypes.ReturnToDelta]: () => ({}),
  [AnalyticsEventTypes.CryptoTabSelected]: () => ({}),
  [AnalyticsEventTypes.ActivityHistoryTabSelected]: () => ({}),
  [AnalyticsEventTypes.GoodDollarNewsTabSelected]: () => ({}),
  [AnalyticsEventTypes.GoodDollarClaimSucceeded]: (e) => ({
    subType: e.subType,
    chainId: String(e.chainId),
    amount: e.amount,
    usdAmount: e.usdAmount,
  }),
  [AnalyticsEventTypes.GoodDollarClaimFailed]: (e) => ({
    subType: e.subType,
    chainId: String(e.chainId),
    errorReason: normalizeErrorReason(e.error),
  }),
  [AnalyticsEventTypes.GoodDollarWhiteListTriggered]: () => ({}),
  [AnalyticsEventTypes.GoodDollarWhitelistSynced]: () => ({}),
  [AnalyticsEventTypes.GoodDollarInviteJoinSucceeded]: (e) => ({
    chainId: String(e.chainId),
    rewardAmount: e.rewardAmount,
  }),
  [AnalyticsEventTypes.GoodDollarInviteJoinFailed]: (e) => ({
    chainId: String(e.chainId),
    errorReason: normalizeErrorReason(e.reason),
  }),
  [AnalyticsEventTypes.SendSucceeded]: (e) => ({
    chainId: String(e.chainId),
    symbol: e.symbol,
    amount: e.amount,
    usdAmount: e.usdAmount,
  }),
  [AnalyticsEventTypes.SendFailed]: (e) => ({
    chainId: String(e.chainId),
    symbol: e.symbol,
    amount: e.amount,
  }),
  [AnalyticsEventTypes.ReceiveQRCodeScanned]: () => ({}),
  [AnalyticsEventTypes.ActivityHistoryFilter]: (e) => ({
    chainId: String(e.chainId),
  }),
  [AnalyticsEventTypes.ActivityHistoryExpand]: () => ({}),
  [AnalyticsEventTypes.NewsItemClicked]: () => ({}),
  [AnalyticsEventTypes.PrivateKeyCopied]: () => ({}),
  [AnalyticsEventTypes.PublicKeyCopied]: (e) => ({
    family: e.family,
  }),
  [AnalyticsEventTypes.TermsOfUseTabSelected]: () => ({}),
  [AnalyticsEventTypes.PrivacyPolicyTabSelected]: () => ({}),
  [AnalyticsEventTypes.AppInstalled]: () => ({}),
  [AnalyticsEventTypes.GoodDollarFaucetSucceeded]: (e) => ({
    subType: e.subType,
    chainId: String(e.chainId),
  }),
  [AnalyticsEventTypes.GoodDollarFaucetFailed]: (e) => ({
    chainId: String(e.chainId),
  }),
  [AnalyticsEventTypes.WalletConnectSessionProposal]: (e) => ({
    wcOrigin: toOriginOnly(e.origin),
    response: e.response,
  }),
  [AnalyticsEventTypes.WalletConnectSessionRequest]: (e) => ({
    wcMethod: e.method,
    chainId: String(e.chainId),
    response: e.response,
  }),
  [AnalyticsEventTypes.WalletConnectSessionAuthenticate]: (e) => ({
    response: e.response,
  }),
  [AnalyticsEventTypes.WalletConnectSessionDeleted]: () => ({}),
  [AnalyticsEventTypes.SwapSucceeded]: (e) => ({
    fromChainId: String(e.fromChainId),
    toChainId: String(e.toChainId),
    fromTokenSymbol: e.fromTokenSymbol,
    toTokenSymbol: e.toTokenSymbol,
    amount: e.amount,
    usdAmount: e.usdAmount,
  }),
  [AnalyticsEventTypes.SwapFailed]: (e) => ({
    fromChainId: String(e.fromChainId),
    toChainId: String(e.toChainId),
    fromTokenSymbol: e.fromTokenSymbol,
    toTokenSymbol: e.toTokenSymbol,
    amount: e.amount,
    errorReason: normalizeErrorReason(e.reason),
  }),
  [AnalyticsEventTypes.SwapPrecheckFailed]: (e) => ({
    chainId: String(e.chainId),
  }),
  [AnalyticsEventTypes.GotoOldGoodWallet]: () => ({}),
  [AnalyticsEventTypes.GotoHelp]: () => ({}),
  [AnalyticsEventTypes.TorusLoginFailed]: () => ({}),
  [AnalyticsEventTypes.TokenBalanceError]: (e) => ({
    chainId: String(e.chainId),
    errorReason: normalizeErrorReason(e.reason),
  }),
  [AnalyticsEventTypes.CurrencySelected]: (e) => ({
    displayCurrency: e.currency,
    previousCurrency: e.previousCurrency,
  }),
  [AnalyticsEventTypes.TokensCacheUpdated]: null,
  [AnalyticsEventTypes.TokensSavedPerChain]: null,
  [AnalyticsEventTypes.GoodDollarClaimTabSelected]: () => ({}),
  [AnalyticsEventTypes.GoodDollarInviteRewardsTabSelected]: () => ({}),
  [AnalyticsEventTypes.WalletSignedMessageConfirmed]: null,
  [AnalyticsEventTypes.WalletSignedMessageCancelled]: null,
  [AnalyticsEventTypes.AICreditsTabSelected]: () => ({}),
  [AnalyticsEventTypes.GoodReserveTabSelected]: () => ({}),
  [AnalyticsEventTypes.SuperfluidCampaignTabSelected]: () => ({}),
  [AnalyticsEventTypes.StreamingTabSelected]: () => ({}),
  [AnalyticsEventTypes.InviteRewardsShortcutSelected]: () => ({}),
}

let pendingUserId: string | null = null
const pendingEvents: Array<{ event: AnalyticsEvent; pageLocation: string }> = []

export const toAnalyticsEventName = (type: AnalyticsEventTypes): string => {
  const mapped = GA_EVENT_NAME_OVERRIDES[type] ?? type
  return mapped.slice(0, MAX_GA_EVENT_NAME_LENGTH)
}

export const toAnalyticsEventParams = (
  event: AnalyticsEvent,
  pageLocation: string,
): GaEventParams | null => {
  const mapper = GA_EVENT_MAPPERS[event.type] as EventParamMapper<
    typeof event.type
  >
  if (!mapper) return null

  const rawParams = mapper(event)
  const params: GaEventParams = {
    page_location: pageLocation,
  }

  for (const [key, value] of Object.entries(rawParams)) {
    if (typeof value === "string") {
      if (value !== "") {
        params[key] = truncateParamValue(value)
      }
    } else if (typeof value === "number" && Number.isFinite(value)) {
      params[key] = value
    }
  }

  return params
}

const applyUserIdToGtag = (gtag: Gtag, normalizedUserId: string) => {
  gtag("set", { user_id: normalizedUserId })
  gtag("set", "user_properties", { wallet_address: normalizedUserId })
}

const sendEventToGtag = (
  gtag: Gtag,
  event: AnalyticsEvent,
  pageLocation: string,
) => {
  const params = toAnalyticsEventParams(event, pageLocation)
  if (!params) return

  if (event.type === AnalyticsEventTypes.LoggedIn) {
    gtag("set", "user_properties", {
      auth_provider: truncateParamValue(event.authProvider),
      session_origin: truncateParamValue(event.sessionOrigin),
      is_delta_mobile: String(event.isDeltaMobile),
      is_passkey_enabled: String(event.isPasskeyEnabled),
      is_pwa: String(event.isPwa),
    })
  }

  gtag("event", toAnalyticsEventName(event.type), params)
}

export const discardPendingGoogleAnalytics = () => {
  pendingUserId = null
  pendingEvents.length = 0
}

export const flushPendingGoogleAnalytics = () => {
  if (typeof window === "undefined") return
  if (!config.googleAnalyticsConfig.measurementId) return
  if (trackingPreferences.Amplitude !== "allowed") return

  const gaWindow = window as GoogleAnalyticsWindow
  if (typeof gaWindow.gtag !== "function") return

  if (pendingUserId) {
    applyUserIdToGtag(gaWindow.gtag, pendingUserId)
    pendingUserId = null
  }

  const queued = pendingEvents.splice(0, pendingEvents.length)
  for (const item of queued) {
    sendEventToGtag(gaWindow.gtag, item.event, item.pageLocation)
  }
}

export const identifyGoogleAnalyticsUser = (evmAddress: string) => {
  if (typeof window === "undefined") return
  if (!config.googleAnalyticsConfig.measurementId) return
  if (trackingPreferences.Amplitude === "denied") return

  const normalized = evmAddress.trim().toLowerCase()
  if (!normalized) return

  const gaWindow = window as GoogleAnalyticsWindow
  if (
    trackingPreferences.Amplitude === "allowed" &&
    typeof gaWindow.gtag === "function"
  ) {
    applyUserIdToGtag(gaWindow.gtag, normalized)
    return
  }

  pendingUserId = normalized
}

export const clearGoogleAnalyticsUser = () => {
  discardPendingGoogleAnalytics()
  if (typeof window === "undefined") return
  if (!config.googleAnalyticsConfig.measurementId) return

  const gaWindow = window as GoogleAnalyticsWindow
  if (typeof gaWindow.gtag !== "function") return

  gaWindow.gtag("set", { user_id: null })
  gaWindow.gtag("set", "user_properties", {
    wallet_address: null,
    auth_provider: null,
    session_origin: null,
    is_delta_mobile: null,
    is_passkey_enabled: null,
    is_pwa: null,
  })
}

export const trackGoogleAnalyticsEvent = (event: AnalyticsEvent) => {
  if (typeof window === "undefined") return
  if (!config.googleAnalyticsConfig.measurementId) return
  if (trackingPreferences.Amplitude === "denied") return
  if (!GA_EVENT_MAPPERS[event.type]) return

  const pageLocation = toAnalyticsPageLocation(window.location.href)
  const gaWindow = window as GoogleAnalyticsWindow
  if (
    trackingPreferences.Amplitude === "allowed" &&
    typeof gaWindow.gtag === "function"
  ) {
    sendEventToGtag(gaWindow.gtag, event, pageLocation)
    return
  }

  if (pendingEvents.length < MAX_PENDING_EVENTS) {
    pendingEvents.push({ event, pageLocation })
  }
}

/**
 * The page address sent to GA: origin and path, plus campaign (utm_*) tags only.
 * Every other query parameter is dropped because the query string can carry
 * WalletConnect pairing links (/wc?uri=...), invite codes and GoodID results.
 */
export const toAnalyticsPageLocation = (href: string): string => {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return ""
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return ""
  }
  const campaignParams = new URLSearchParams()
  for (const [key, value] of url.searchParams) {
    if (key.startsWith(CAMPAIGN_PARAM_PREFIX)) {
      campaignParams.append(key, value)
    }
  }
  const query = campaignParams.toString()
  return `${url.origin}${url.pathname}${query ? `?${query}` : ""}`
}

/**
 * The Google tag checks window["ga-disable-<id>"] before it sends data or sets a cookie,
 * so turning tracking off after GA was loaded stops further hits in this page session.
 * See https://developers.google.com/tag-platform/security/guides/privacy
 */
export const setGoogleAnalyticsDisabled = (
  measurementId: string,
  disabled: boolean,
) => {
  const optOutFlags = window as unknown as Record<string, boolean>
  optOutFlags[`ga-disable-${measurementId}`] = disabled
}

export const loadGoogleAnalytics = (measurementId: string) => {
  const gaWindow = window as GoogleAnalyticsWindow
  const dataLayer = gaWindow.dataLayer ?? []
  gaWindow.dataLayer = dataLayer
  gaWindow.gtag = function gtag() {
    // gtag.js only reads Arguments objects from the data layer, not arrays.
    // biome-ignore lint/complexity/noArguments: required by gtag.js
    dataLayer.push(arguments)
  }

  const pageLocation = toAnalyticsPageLocation(window.location.href)
  const pageReferrer = document.referrer
    ? toAnalyticsPageLocation(document.referrer)
    : ""

  gaWindow.gtag("js", new Date())
  gaWindow.gtag("set", {
    page_location: pageLocation,
  })
  gaWindow.gtag("config", measurementId, {
    page_location: pageLocation,
    page_referrer: pageReferrer,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  })

  flushPendingGoogleAnalytics()

  const script = document.createElement("script")
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`
  document.head.appendChild(script)
}
