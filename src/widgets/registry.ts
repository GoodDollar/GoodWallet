import type { ReactNode } from "react"
import type { IconName } from "ui"

import {
  BASE_CHAIN_ID,
  CELO_CHAIN_ID,
  ETHEREUM_CHAIN_ID,
  FUSE_CHAIN_ID,
  XDC_CHAIN_ID,
} from "@/chain/chain-ids"
import {
  getWalletRpcUrls,
  resolveRpcUrls,
} from "@/chain/provider/EVM/rpcConfiguration"
import { DEFAULT_XDC_RPC_URL } from "@/chain/rpc-defaults"

import type { ReactWidgetLoader, WebComponentWidgetLoader } from "./hostTypes"
import {
  WIDGET_EVM_CHAIN_IDS,
  WIDGET_PROVIDER_METHOD_LIST,
  WIDGET_PROVIDER_METHODS,
} from "./provider/policy"

export type WidgetIntegrationMode = "web-component" | "react"

export type DashboardIcon =
  | { kind: "system"; name: IconName }
  | { kind: "local"; render: () => ReactNode }

export type DashboardAction = {
  id: string
  routeSlug: string
  label: string
  icon: DashboardIcon
  widgetId?: string
  /** Query string (without "?") appended to the action route, e.g. "tab=invite". */
  searchParams?: string
}

const readBooleanEnv = (
  value: string | undefined,
  fallback: boolean,
): boolean => {
  if (value === undefined || value === "") return fallback
  return value === "true" || value === "1"
}

type RegisteredWidgetBase = {
  widgetId: `goodwidget.${string}`
  packageName: `@goodwidget/${string}`
  packageVersion: `${number}.${number}.${number}`
  routeSlug: string
  displayName: string
  description: string
  icon: DashboardIcon
  providerPolicy: {
    chainIds: readonly number[]
    requiredMethods: readonly string[]
  }
  elementProps?: Record<string, unknown>
  /** Controls the dashboard action only; routes remain registry-addressable. */
  dashboardVisible?: boolean
}

export type RegisteredWidget = RegisteredWidgetBase &
  (
    | {
        integrationMode?: "web-component"
        entry: {
          tagName: `${string}-${string}`
          load: WebComponentWidgetLoader
        }
      }
    | {
        integrationMode: "react"
        entry: { exportName: string; load: ReactWidgetLoader }
      }
  )

export const defineWidget = <const T extends RegisteredWidget>(widget: T): T =>
  widget

const EXACT_PACKAGE_VERSION = /^\d+\.\d+\.\d+$/
const ROUTE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const RESERVED_WIDGET_ROUTES = new Set([
  "gooddollar",
  "send",
  "receive",
  "swap",
  "walletconnect",
  "options",
  "promo",
  "qr",
])

const validateWidget = (widget: RegisteredWidget): void => {
  if (!EXACT_PACKAGE_VERSION.test(widget.packageVersion)) {
    throw new Error(
      `Widget ${widget.widgetId} must use an exact package version`,
    )
  }
  if (!ROUTE_SLUG.test(widget.routeSlug)) {
    throw new Error(`Widget ${widget.widgetId} has an invalid route slug`)
  }
  if (RESERVED_WIDGET_ROUTES.has(widget.routeSlug)) {
    throw new Error(
      `Widget ${widget.widgetId} uses a reserved route: ${widget.routeSlug}`,
    )
  }
  if (widget.providerPolicy.chainIds.length === 0) {
    throw new Error(`Widget ${widget.widgetId} requires at least one chain`)
  }
  const unsupportedChains = widget.providerPolicy.chainIds.filter(
    (chainId) => !WIDGET_EVM_CHAIN_IDS.has(chainId),
  )
  if (unsupportedChains.length > 0) {
    throw new Error(
      `Widget ${
        widget.widgetId
      } requests unsupported chains: ${unsupportedChains.join(", ")}`,
    )
  }
  if (
    new Set(widget.providerPolicy.chainIds).size !==
    widget.providerPolicy.chainIds.length
  ) {
    throw new Error(`Widget ${widget.widgetId} repeats a provider chain`)
  }
  const unsupportedMethods = widget.providerPolicy.requiredMethods.filter(
    (method) => !WIDGET_PROVIDER_METHODS.has(method),
  )
  if (unsupportedMethods.length > 0) {
    throw new Error(
      `Widget ${
        widget.widgetId
      } requests unsupported methods: ${unsupportedMethods.join(", ")}`,
    )
  }
}

export const createWidgetRegistry = (
  widgets: readonly RegisteredWidget[],
): ReadonlyMap<string, RegisteredWidget> => {
  const registry = new Map<string, RegisteredWidget>()
  const routes = new Set<string>()
  const tags = new Set<string>()

  for (const widget of widgets) {
    validateWidget(widget)
    if (registry.has(widget.widgetId)) {
      throw new Error(`Duplicate widget ID: ${widget.widgetId}`)
    }
    if (routes.has(widget.routeSlug)) {
      throw new Error(`Duplicate widget route: ${widget.routeSlug}`)
    }
    if (widget.integrationMode !== "react" && tags.has(widget.entry.tagName)) {
      throw new Error(
        `Duplicate widget Custom Element tag: ${widget.entry.tagName}`,
      )
    }
    registry.set(widget.widgetId, widget)
    routes.add(widget.routeSlug)
    if (widget.integrationMode !== "react") tags.add(widget.entry.tagName)
  }

  return registry
}

const aiCreditsWidget = defineWidget({
  widgetId: "goodwidget.ai-credits",
  packageName: "@goodwidget/ai-credits-widget",
  packageVersion: "0.1.15",
  routeSlug: "ai-credits",
  displayName: "AI Credits",
  description: "Purchase AI compute credits with your G$ balance",
  dashboardVisible: readBooleanEnv(
    process.env.NEXT_PUBLIC_AI_CREDITS_WIDGET_DASHBOARD_ENABLED,
    false,
  ),
  icon: { kind: "system", name: "Sparkles" },
  integrationMode: "web-component",
  entry: {
    tagName: "ai-credits-widget",
    load: () => import("@goodwidget/ai-credits-widget/register"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID],
    requiredMethods: WIDGET_PROVIDER_METHOD_LIST,
  },
  elementProps: {
    backendUrl: process.env.NEXT_PUBLIC_AI_CREDITS_BACKEND_URL,
    fundingVaultAddress:
      process.env.NEXT_PUBLIC_AI_CREDITS_FUNDING_VAULT_ADDRESS,
  },
})

const testFixtureWidget = defineWidget({
  widgetId: "goodwidget.test-fixture",
  packageName: "@goodwidget/test-fixture",
  packageVersion: "0.0.0",
  routeSlug: "test-fixture",
  displayName: "Test Fixture",
  description: "Playwright widget host fixture",
  icon: { kind: "system", name: "Cash" },
  integrationMode: "react",
  entry: {
    exportName: "TestFixtureWidget",
    load: () => import("./fixtures/TestFixtureWidget"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID],
    requiredMethods: ["eth_accounts", "eth_chainId"],
  },
})

/**
 * Superfluid Ecosystem Rewards campaign widget.
 *
 * The package registers its Custom Element as a side effect when its register
 * entry is imported.
 */
const superfluidCampaignWidget = defineWidget({
  widgetId: "goodwidget.superfluid-campaign",
  packageName: "@goodwidget/superfluid-campaign-widget",
  packageVersion: "0.2.1",
  routeSlug: "superfluid-campaign",
  displayName: "Superfluid Rewards",
  description: "Earn SUP rewards through GoodDollar and ecosystem actions",
  dashboardVisible: readBooleanEnv(
    process.env.NEXT_PUBLIC_SUPERFLUID_CAMPAIGN_WIDGET_DASHBOARD_ENABLED,
    false,
  ),
  icon: { kind: "system", name: "Cash" },
  integrationMode: "web-component",
  entry: {
    tagName: "gw-superfluid-campaign",
    load: () => import("@goodwidget/superfluid-campaign-widget/register"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID, FUSE_CHAIN_ID, XDC_CHAIN_ID, BASE_CHAIN_ID],
    requiredMethods: WIDGET_PROVIDER_METHOD_LIST,
  },
  elementProps: {
    // Tracked ubi.gd links for the in-wallet widget (utm_source=wallet). The
    // Invite card is disabled for Season 7, so its link is registered but not opened.
    actionLinks: {
      "claim-ubi": "https://ubi.gd/3UuQxWV",
      "invite-users": "https://ubi.gd/4j8IOXN",
      "flow-state-vote": "https://ubi.gd/4j9NDiC",
      "flow-state-funding": "https://ubi.gd/4AV2oNx",
      "gardens-donation": "https://ubi.gd/4zzqRrj",
      "gardens-funding": "https://ubi.gd/4C02hl6",
      "ai-credits-purchase": "https://ubi.gd/4sRkCwz",
      "ai-credits-subscription": "https://ubi.gd/4Ap8chU",
    },
    // Tracked link opened by the widget header's "Claim SUP rewards" button.
    claimRewardsUrl: "https://ubi.gd/4sR6vY1",
  },
})

const getWidgetXdcRpcUrl = (configured: string | undefined) => {
  const url = configured?.trim()
  if (url) {
    try {
      const { hostname, protocol } = new URL(url)
      // Do not put the rate-limited XDC endpoint back into either widget.
      if (
        (protocol === "https:" || protocol === "http:") &&
        hostname.replace(/\.$/, "") !== "rpc.xdcrpc.com"
      ) {
        return url
      }
    } catch {
      // An invalid override must not re-enable widget defaults.
    }
  }
  return DEFAULT_XDC_RPC_URL
}

const goodBridgeWidget = defineWidget({
  widgetId: "goodwidget.bridging",
  packageName: "@goodwidget/bridging-widget",
  packageVersion: "0.1.2",
  routeSlug: "goodbridge",
  displayName: "Bridge",
  description: "Move G$ between supported networks",
  dashboardVisible: readBooleanEnv(
    process.env.NEXT_PUBLIC_GOODBRIDGE_WIDGET_DASHBOARD_ENABLED,
    false,
  ),
  icon: { kind: "system", name: "BsLink45Deg" },
  integrationMode: "web-component",
  entry: {
    tagName: "gw-bridging",
    load: () => import("@goodwidget/bridging-widget/register"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID, ETHEREUM_CHAIN_ID, FUSE_CHAIN_ID, XDC_CHAIN_ID],
    requiredMethods: WIDGET_PROVIDER_METHOD_LIST,
  },
  elementProps: {
    // Bridge has its own public clients, separate from the wallet signer.
    // The installed Bridge accepts explicit ordered lists for all four
    // chains and constructs its own public-client fallback transport.
    // Preserve the historical XDC exclusion, even in explicit fallbacks.
    rpcUrls: {
      [CELO_CHAIN_ID]: getWalletRpcUrls(CELO_CHAIN_ID),
      [ETHEREUM_CHAIN_ID]: getWalletRpcUrls(ETHEREUM_CHAIN_ID),
      [FUSE_CHAIN_ID]: getWalletRpcUrls(FUSE_CHAIN_ID),
      [XDC_CHAIN_ID]: resolveRpcUrls(
        XDC_CHAIN_ID,
        getWidgetXdcRpcUrl(process.env.NEXT_PUBLIC_XDC_RPC_URL),
      ).filter(
        (url) => new URL(url).hostname.replace(/\.$/, "") !== "rpc.xdcrpc.com",
      ),
    },
  },
})

const goodReserveWidget = defineWidget({
  widgetId: "goodwidget.goodreserve",
  packageName: "@goodwidget/goodreserve-widget",
  packageVersion: "0.1.10",
  routeSlug: "goodreserve",
  displayName: "GoodReserve",
  description: "Buy and sell G$ through the GoodDollar reserve",
  dashboardVisible: readBooleanEnv(
    process.env.NEXT_PUBLIC_GOODRESERVE_WIDGET_DASHBOARD_ENABLED,
    false,
  ),
  icon: { kind: "system", name: "Cash" },
  integrationMode: "web-component",
  entry: {
    tagName: "gw-goodreserve-widget",
    load: () => import("@goodwidget/goodreserve-widget/register"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID, XDC_CHAIN_ID],
    requiredMethods: WIDGET_PROVIDER_METHOD_LIST,
  },
  elementProps: {
    // Reserve 0.1.10 exposes a single XDC URL, not an RPC array.
    xdcRpcUrl: getWidgetXdcRpcUrl(process.env.NEXT_PUBLIC_XDC_RPC_URL),
  },
})

/**
 * Superfluid streaming widget: money streams, GDA pool memberships, and Super
 * Token balances. The package registers its Custom Element as a side effect
 * when its register entry is imported.
 */
const streamingWidget = defineWidget({
  widgetId: "goodwidget.streaming",
  packageName: "@goodwidget/streaming-widget",
  packageVersion: "0.1.1",
  routeSlug: "streaming",
  displayName: "Streaming",
  description: "Manage money streams, pools, and Super Token balances",
  dashboardVisible: readBooleanEnv(
    process.env.NEXT_PUBLIC_STREAMING_WIDGET_DASHBOARD_ENABLED,
    false,
  ),
  icon: { kind: "system", name: "Waves" },
  integrationMode: "web-component",
  entry: {
    tagName: "gw-streaming",
    load: () => import("@goodwidget/streaming-widget/register"),
  },
  providerPolicy: {
    chainIds: [CELO_CHAIN_ID, BASE_CHAIN_ID],
    requiredMethods: WIDGET_PROVIDER_METHOD_LIST,
  },
})

export const WIDGETS: readonly RegisteredWidget[] =
  process.env.NEXT_PUBLIC_PLAYWRIGHT_TEST_MODE === "true"
    ? [testFixtureWidget]
    : [
        superfluidCampaignWidget,
        aiCreditsWidget,
        goodReserveWidget,
        goodBridgeWidget,
        streamingWidget,
      ]
export const widgetRegistry = createWidgetRegistry(WIDGETS)

export const getWidgetByRoute = (
  routeSlug: string,
): RegisteredWidget | undefined =>
  WIDGETS.find((widget) => widget.routeSlug === routeSlug)

export const coreDashboardActions = [
  {
    id: "gooddollar",
    routeSlug: "gooddollar",
    label: "GoodDollar",
    icon: { kind: "system", name: "goodDollarLogo" },
  },
  {
    id: "send",
    routeSlug: "send",
    label: "Send",
    icon: { kind: "system", name: "ArrowUpAlt" },
  },
  {
    id: "receive",
    routeSlug: "receive",
    label: "Receive",
    icon: { kind: "system", name: "ArrowDownAlt" },
  },
  {
    id: "swap",
    routeSlug: "swap",
    label: "Swap",
    icon: { kind: "system", name: "Swap" },
  },
  {
    id: "walletconnect",
    routeSlug: "walletconnect",
    label: "WalletConnect",
    icon: { kind: "system", name: "walletConnectLogo" },
  },
] as const satisfies readonly DashboardAction[]

export const getWidgetDashboardActions = (
  widgets: readonly RegisteredWidget[],
): readonly DashboardAction[] =>
  widgets
    .filter((widget) => widget.dashboardVisible !== false)
    .map(
      (widget): DashboardAction => ({
        id: widget.widgetId,
        widgetId: widget.widgetId,
        routeSlug: widget.routeSlug,
        label: widget.displayName,
        icon: widget.icon,
      }),
    )

export const widgetDashboardActions = getWidgetDashboardActions(WIDGETS)

/**
 * Shortcut actions rendered after every core and widget action. They reuse an
 * existing route (here the GoodDollar Invite rewards tab) instead of adding a page.
 */
export const trailingDashboardActions = [
  {
    id: "invite-rewards",
    routeSlug: "gooddollar",
    searchParams: "tab=invite",
    label: "Invite rewards",
    icon: { kind: "system", name: "BsCurrencyDollar" },
  },
] as const satisfies readonly DashboardAction[]
