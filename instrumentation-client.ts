import {
  captureRequestError,
  captureRouterTransitionStart,
} from "@sentry/nextjs"
import { subscribeKey } from "valtio/utils"

import { config } from "./config"
import {
  discardPendingGoogleAnalytics,
  flushPendingGoogleAnalytics,
  loadGoogleAnalytics,
  setGoogleAnalyticsDisabled,
} from "./src/analytics/googleAnalytics"
import {
  type TrackingState,
  trackingPreferences,
} from "./src/stores/trackingPreferencesStore"

let isAmplitudeInit = false
let isGoogleAnalyticsInit = false
let isSentryInit = false

const initSentryIdempotent = async (trackingState: TrackingState) => {
  if (trackingState !== "allowed" || isSentryInit) return
  const {
    httpClientIntegration,
    init: initSentry,
    replayIntegration,
    browserSessionIntegration,
    breadcrumbsIntegration,
  } = await import("@sentry/nextjs")
  isSentryInit = true
  initSentry({
    ...config.sentryConfig,
    ignoreErrors: ["Amplitude"],
    denyUrls: [
      "https://api2.amplitude.com/2/httpapi",
      "https://li.quest/v1/advanced/routes",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
    ],
    integrations: [
      breadcrumbsIntegration(),
      browserSessionIntegration(),
      httpClientIntegration({
        failedRequestStatusCodes: [
          [400, 499],
          [500, 599],
        ],
      }),
      replayIntegration({
        maskAllText: false,
        blockAllMedia: true,
      }),
    ],
    tracePropagationTargets: [/^\/api\//],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
  })
}

const initAmplitudeIdempotent = async (trackingState: TrackingState) => {
  if (
    trackingState !== "allowed" ||
    isAmplitudeInit ||
    !config.amplitudeConfig.apiKey
  )
    return
  isAmplitudeInit = true
  const { init: initAmplitude, flush } = await import(
    "@amplitude/analytics-browser"
  )
  return initAmplitude(config.amplitudeConfig.apiKey, undefined, {
    identityStorage: "localStorage",
    logLevel: 0,
    autocapture: {
      attribution: false,
      sessions: true,
      pageViews: {
        trackHistoryChanges: "pathOnly",
      },
    },
  }).promise.then(flush)
}

// Google Analytics follows the same "Analytics Tracking" consent as Amplitude.
const initGoogleAnalyticsIdempotent = (trackingState: TrackingState) => {
  const { measurementId } = config.googleAnalyticsConfig
  if (!measurementId) return
  setGoogleAnalyticsDisabled(measurementId, trackingState !== "allowed")
  if (trackingState === "denied") {
    discardPendingGoogleAnalytics()
    return
  }
  if (trackingState !== "allowed") return
  if (isGoogleAnalyticsInit) {
    flushPendingGoogleAnalytics()
    return
  }
  isGoogleAnalyticsInit = true
  loadGoogleAnalytics(measurementId)
}

initSentryIdempotent(trackingPreferences.Sentry)
initAmplitudeIdempotent(trackingPreferences.Amplitude)
initGoogleAnalyticsIdempotent(trackingPreferences.Amplitude)

subscribeKey(trackingPreferences, "Sentry", initSentryIdempotent)
subscribeKey(trackingPreferences, "Amplitude", initAmplitudeIdempotent)
subscribeKey(trackingPreferences, "Amplitude", initGoogleAnalyticsIdempotent)

export const onRouterTransitionStart = captureRouterTransitionStart
export const onRequestError = captureRequestError
