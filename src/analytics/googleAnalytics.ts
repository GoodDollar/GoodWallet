// Google Analytics: sends initial page_view and sanitized client-side wallet events
// after the user allows analytics tracking. No wallet address or user id is sent.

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

// GA4 drops event names longer than 40 characters.
const GA_EVENT_NAME_OVERRIDES: Partial<Record<AnalyticsEventTypes, string>> = {
  [AnalyticsEventTypes.GoodDollarOneTimeRewardClaimSucceeded]:
    "GoodDollar_OneTime_Reward_Claim_Success",
}

// Event properties that contain wallet addresses, raw QR payloads, or tx data
// and must not be sent to Google Analytics.
const GA_STRIPPED_PARAM_KEYS = new Set([
  "address",
  "data",
  "txHash",
  "txSerialized",
])

const GA_URL_PARAM_KEYS = new Set(["url"])

export const toAnalyticsEventName = (type: AnalyticsEventTypes): string => {
  const mapped = GA_EVENT_NAME_OVERRIDES[type] ?? type
  return mapped.slice(0, MAX_GA_EVENT_NAME_LENGTH)
}

const truncateParamValue = (value: string): string =>
  value.length > MAX_GA_PARAM_VALUE_LENGTH
    ? value.slice(0, MAX_GA_PARAM_VALUE_LENGTH)
    : value

export const toAnalyticsEventParams = (
  event: AnalyticsEvent,
  pageLocation: string,
): Record<string, string | number | boolean> => {
  const params: Record<string, string | number | boolean> = {
    page_location: pageLocation,
  }

  for (const [key, value] of Object.entries(event)) {
    if (key === "type" || value === undefined || value === null) continue
    if (GA_STRIPPED_PARAM_KEYS.has(key)) continue

    if (typeof value === "string") {
      const sanitized = GA_URL_PARAM_KEYS.has(key)
        ? toAnalyticsPageLocation(value)
        : value
      if (sanitized !== "") {
        params[key] = truncateParamValue(sanitized)
      }
    } else if (typeof value === "number" || typeof value === "boolean") {
      params[key] = value
    } else if (Array.isArray(value)) {
      params[key] = truncateParamValue(value.map(String).join(","))
    }
  }

  return params
}

export const trackGoogleAnalyticsEvent = (event: AnalyticsEvent) => {
  if (typeof window === "undefined") return
  if (!config.googleAnalyticsConfig.measurementId) return
  if (trackingPreferences.Amplitude !== "allowed") return

  const gaWindow = window as GoogleAnalyticsWindow
  if (typeof gaWindow.gtag !== "function") return

  const eventName = toAnalyticsEventName(event.type)
  const params = toAnalyticsEventParams(
    event,
    toAnalyticsPageLocation(window.location.href),
  )
  gaWindow.gtag("event", eventName, params)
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
    page_referrer: pageReferrer,
  })
  gaWindow.gtag("config", measurementId, {
    page_location: pageLocation,
    page_referrer: pageReferrer,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  })

  const script = document.createElement("script")
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`
  document.head.appendChild(script)
}
