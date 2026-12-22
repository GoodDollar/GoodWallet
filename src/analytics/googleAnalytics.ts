// Google Analytics: one page_view when the wallet opens, after the user allowed analytics tracking.
// GA works out country and city from the hit itself; no wallet address or user id is sent.

type Gtag = (...args: unknown[]) => void

type GoogleAnalyticsWindow = Window & {
  dataLayer?: unknown[]
  gtag?: Gtag
}

const CAMPAIGN_PARAM_PREFIX = "utm_"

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
