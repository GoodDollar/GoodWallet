import { describe, expect, it, vi } from "vitest"

import { WIDGET_PROVIDER_METHOD_LIST } from "./provider/policy"
import {
  coreDashboardActions,
  createWidgetRegistry,
  defineWidget,
  getWidgetDashboardActions,
  trailingDashboardActions,
  WIDGETS,
  widgetDashboardActions,
} from "./registry"

const widget = defineWidget({
  widgetId: "goodwidget.goodreserve",
  packageName: "@goodwidget/goodreserve-widget",
  packageVersion: "1.0.0",
  entry: {
    tagName: "gw-goodreserve-widget",
    load: async () => ({
      goodWidgetMetadata: {
        packageName: "@goodwidget/goodreserve-widget",
        packageVersion: "1.0.0",
      },
      register: (tagName) => tagName ?? "unused",
    }),
  },
  routeSlug: "goodreserve",
  displayName: "GoodReserve",
  description: "Reserve",
  icon: { kind: "system", name: "Cash" },
  providerPolicy: {
    chainIds: [42220],
    requiredMethods: ["eth_accounts", "eth_chainId"],
  },
})

const reactWidget = defineWidget({
  ...widget,
  widgetId: "goodwidget.react",
  routeSlug: "react",
  integrationMode: "react",
  entry: {
    exportName: "GoodReserveWidget",
    load: async () => ({
      goodWidgetMetadata: {
        packageName: "@goodwidget/goodreserve-widget",
        packageVersion: "1.0.0",
      },
      GoodReserveWidget: () => null,
    }),
  },
})

describe("widget registry", () => {
  it("indexes typed widgets by immutable ID", () => {
    expect(createWidgetRegistry([widget]).get(widget.widgetId)).toBe(widget)
  })

  it("accepts web-component and react integration modes", () => {
    expect("integrationMode" in widget).toBe(false)
    expect(reactWidget.integrationMode).toBe("react")
    expect(createWidgetRegistry([widget, reactWidget]).size).toBe(2)
  })

  it("rejects duplicate IDs and routes", () => {
    expect(() => createWidgetRegistry([widget, widget])).toThrow(
      "Duplicate widget ID",
    )
    expect(() =>
      createWidgetRegistry([
        widget,
        { ...widget, widgetId: "goodwidget.other" },
      ]),
    ).toThrow("Duplicate widget route")
  })

  it("rejects non-exact package versions and unsupported policy entries", () => {
    expect(() =>
      createWidgetRegistry([{ ...widget, packageVersion: "^1.0.0" } as never]),
    ).toThrow("exact package version")
    expect(() =>
      createWidgetRegistry([
        {
          ...widget,
          providerPolicy: { ...widget.providerPolicy, chainIds: [999] },
        } as never,
      ]),
    ).toThrow("unsupported chains")
    expect(() =>
      createWidgetRegistry([
        {
          ...widget,
          providerPolicy: {
            ...widget.providerPolicy,
            requiredMethods: ["wallet_getSeed"],
          },
        } as never,
      ]),
    ).toThrow("unsupported methods")
  })

  it("rejects reserved routes, empty chains, and duplicate Custom Element tags", () => {
    expect(() =>
      createWidgetRegistry([{ ...widget, routeSlug: "send" }]),
    ).toThrow("reserved route")
    expect(() =>
      createWidgetRegistry([
        {
          ...widget,
          providerPolicy: { ...widget.providerPolicy, chainIds: [] },
        },
      ]),
    ).toThrow("at least one chain")
    expect(() =>
      createWidgetRegistry([
        widget,
        {
          ...widget,
          widgetId: "goodwidget.other",
          routeSlug: "other",
        },
      ]),
    ).toThrow("Duplicate widget Custom Element tag")
  })

  it("keeps the five reviewed core actions ahead of widget actions", () => {
    expect(coreDashboardActions.map(({ id }) => id)).toEqual([
      "gooddollar",
      "send",
      "receive",
      "swap",
      "walletconnect",
    ])
  })

  it("exposes the Invite rewards shortcut as a trailing action on the GoodDollar invite tab", () => {
    expect(trailingDashboardActions).toEqual([
      {
        id: "invite-rewards",
        routeSlug: "gooddollar",
        searchParams: "tab=invite",
        label: "Invite rewards",
        icon: { kind: "system", name: "BsCurrencyDollar" },
      },
    ])
  })

  it("keeps hidden widget routes available while omitting their dashboard actions", () => {
    const hiddenWidget = defineWidget({
      ...widget,
      widgetId: "goodwidget.hidden",
      routeSlug: "hidden",
      dashboardVisible: false,
    })

    const actions = getWidgetDashboardActions([widget, hiddenWidget])

    expect(actions.map(({ routeSlug }) => routeSlug)).toEqual(["goodreserve"])
    expect(createWidgetRegistry([hiddenWidget]).get("goodwidget.hidden")).toBe(
      hiddenWidget,
    )
  })

  it("registers the Superfluid campaign widget in production", () => {
    const superfluid = WIDGETS.find(
      (widget) => widget.widgetId === "goodwidget.superfluid-campaign",
    )
    expect(superfluid).toBeDefined()
    expect(superfluid).toMatchObject({
      widgetId: "goodwidget.superfluid-campaign",
      packageName: "@goodwidget/superfluid-campaign-widget",
      packageVersion: "0.2.1",
      routeSlug: "superfluid-campaign",
      entry: { tagName: "gw-superfluid-campaign" },
      providerPolicy: {
        chainIds: [42220, 122, 50, 8453],
      },
    })
    const action = widgetDashboardActions.find(
      (dashboardAction) =>
        dashboardAction.widgetId === "goodwidget.superfluid-campaign",
    )
    if (superfluid?.dashboardVisible === false) {
      expect(action).toBeUndefined()
    } else {
      expect(action).toBeDefined()
      expect(action?.routeSlug).toBe("superfluid-campaign")
    }
  })

  it("uses the wallet tracking links for every Superfluid campaign action", () => {
    const superfluid = WIDGETS.find(
      (widget) => widget.widgetId === "goodwidget.superfluid-campaign",
    )
    expect(superfluid?.elementProps).toEqual({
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
      claimRewardsUrl: "https://ubi.gd/4sR6vY1",
    })
  })

  describe("AI Credits widget", () => {
    it("is present in the live WIDGETS array with the correct widgetId", () => {
      const aiCredits = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.ai-credits",
      )
      expect(aiCredits).toBeDefined()
      expect(aiCredits?.routeSlug).toBe("ai-credits")
      expect(aiCredits?.packageName).toBe("@goodwidget/ai-credits-widget")
      expect(aiCredits?.packageVersion).toBe("0.1.15")
    })

    it("passes registry validation (createWidgetRegistry does not throw)", () => {
      const aiCredits = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.ai-credits",
      )
      expect(aiCredits).toBeDefined()
      if (!aiCredits) return
      expect(() => createWidgetRegistry([aiCredits])).not.toThrow()
    })

    it("appears in widgetDashboardActions", () => {
      const aiCredits = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.ai-credits",
      )
      const action = widgetDashboardActions.find(
        (a) => a.widgetId === "goodwidget.ai-credits",
      )
      if (aiCredits?.dashboardVisible === false) {
        expect(action).toBeUndefined()
      } else {
        expect(action).toBeDefined()
        expect(action?.routeSlug).toBe("ai-credits")
        expect(action?.label).toBe("AI Credits")
      }
    })

    it("uses the shared provider method allowlist", () => {
      const aiCredits = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.ai-credits",
      )
      expect(aiCredits?.providerPolicy.requiredMethods).toEqual([
        ...WIDGET_PROVIDER_METHOD_LIST,
      ])
    })
  })

  describe("Bridge dashboard shortcut", () => {
    it.each([
      [undefined, false],
      ["false", false],
      ["0", false],
      ["true", true],
      ["1", true],
    ])("handles flag %s and keeps the hosted route", async (value, visible) => {
      vi.stubEnv("NEXT_PUBLIC_GOODBRIDGE_WIDGET_DASHBOARD_ENABLED", value)
      vi.resetModules()
      try {
        const { WIDGETS, widgetDashboardActions } = await import("./registry")
        expect(
          WIDGETS.find((widget) => widget.widgetId === "goodwidget.bridging"),
        ).toMatchObject({
          routeSlug: "goodbridge",
          packageVersion: "0.1.2",
          entry: { tagName: "gw-bridging" },
          providerPolicy: { chainIds: [42220, 1, 122, 50] },
          dashboardVisible: visible,
        })
        const action = widgetDashboardActions.find(
          (entry) => entry.widgetId === "goodwidget.bridging",
        )
        if (visible) {
          expect(action).toMatchObject({
            label: "Bridge",
            routeSlug: "goodbridge",
            icon: { kind: "system", name: "BsLink45Deg" },
          })
        } else {
          expect(action).toBeUndefined()
        }
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })

  describe("Bridge and Reserve XDC RPC", () => {
    it.each([
      [undefined, "https://xdc.public-rpc.com"],
      [" ", "https://xdc.public-rpc.com"],
      ["not a URL", "https://xdc.public-rpc.com"],
      ["https://RPC.XDCRPC.COM./", "https://xdc.public-rpc.com"],
      [" https://xdc.example.org/rpc ", "https://xdc.example.org/rpc"],
    ])("uses an allowed ordered XDC list and a single Reserve endpoint for %s", async (value, expected) => {
      vi.stubEnv("NEXT_PUBLIC_XDC_RPC_URL", value)
      vi.resetModules()
      try {
        const { WIDGETS } = await import("./registry")
        const bridge = WIDGETS.find(
          (widget) => widget.widgetId === "goodwidget.bridging",
        )
        const reserve = WIDGETS.find(
          (widget) => widget.widgetId === "goodwidget.goodreserve",
        )
        expect(bridge?.elementProps?.rpcUrls).toEqual({
          1: expect.any(Array),
          50: [
            ...new Set([
              expected,
              "https://xdc.public-rpc.com",
              "https://rpc.xinfin.network",
              "https://50.rpc.thirdweb.com",
            ]),
          ],
          122: expect.any(Array),
          42220: expect.any(Array),
        })
        expect(reserve?.elementProps?.xdcRpcUrl).toBe(expected)
        expect(bridge?.providerPolicy.chainIds).toContain(50)
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })

  it("passes configured Bridge fallbacks but leaves a private HTTP XDC RPC pinned", async () => {
    vi.stubEnv("NEXT_PUBLIC_XDC_RPC_URL", "http://127.0.0.1:8545")
    vi.stubEnv("NEXT_PUBLIC_FUSE_RPC_URL", "https://fuse.example.test")
    vi.stubEnv(
      "NEXT_PUBLIC_EVM_RPC_FALLBACKS",
      JSON.stringify({
        122: ["https://fallback.example.test"],
        50: ["https://public.example.test"],
      }),
    )
    vi.resetModules()
    try {
      const { WIDGETS } = await import("./registry")
      const bridge = WIDGETS.find(
        (widget) => widget.widgetId === "goodwidget.bridging",
      )
      const reserve = WIDGETS.find(
        (widget) => widget.widgetId === "goodwidget.goodreserve",
      )
      expect(bridge?.elementProps?.rpcUrls).toMatchObject({
        50: ["http://127.0.0.1:8545"],
        122: ["https://fuse.example.test", "https://fallback.example.test"],
      })
      expect(reserve?.elementProps?.xdcRpcUrl).toBe("http://127.0.0.1:8545")
    } finally {
      vi.unstubAllEnvs()
    }
  })

  describe("GoodReserve widget", () => {
    it("is present in the live WIDGETS array with the correct widgetId", () => {
      const goodReserve = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.goodreserve",
      )
      expect(goodReserve).toBeDefined()
      expect(goodReserve).toMatchObject({
        widgetId: "goodwidget.goodreserve",
        packageName: "@goodwidget/goodreserve-widget",
        packageVersion: "0.1.10",
        routeSlug: "goodreserve",
        entry: { tagName: "gw-goodreserve-widget" },
        providerPolicy: {
          chainIds: [42220, 50],
        },
      })
    })

    it("passes registry validation (createWidgetRegistry does not throw)", () => {
      const goodReserve = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.goodreserve",
      )
      expect(goodReserve).toBeDefined()
      if (!goodReserve) return
      expect(() => createWidgetRegistry([goodReserve])).not.toThrow()
    })

    it("appears in widgetDashboardActions only when dashboardVisible", () => {
      const goodReserve = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.goodreserve",
      )
      const action = widgetDashboardActions.find(
        (a) => a.widgetId === "goodwidget.goodreserve",
      )
      if (goodReserve?.dashboardVisible === false) {
        expect(action).toBeUndefined()
      } else {
        expect(action).toBeDefined()
        expect(action?.routeSlug).toBe("goodreserve")
        expect(action?.label).toBe("GoodReserve")
      }
    })

    it("uses the shared provider method allowlist", () => {
      const goodReserve = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.goodreserve",
      )
      expect(goodReserve?.providerPolicy.requiredMethods).toEqual([
        ...WIDGET_PROVIDER_METHOD_LIST,
      ])
    })
  })

  describe("Streaming widget", () => {
    it("is present in the live WIDGETS array with the correct widgetId", () => {
      const streaming = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.streaming",
      )
      expect(streaming).toBeDefined()
      expect(streaming).toMatchObject({
        widgetId: "goodwidget.streaming",
        packageName: "@goodwidget/streaming-widget",
        packageVersion: "0.1.1",
        routeSlug: "streaming",
        entry: { tagName: "gw-streaming" },
        providerPolicy: {
          chainIds: [42220, 8453],
        },
      })
    })

    it("passes registry validation (createWidgetRegistry does not throw)", () => {
      const streaming = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.streaming",
      )
      expect(streaming).toBeDefined()
      if (!streaming) return
      expect(() => createWidgetRegistry([streaming])).not.toThrow()
    })

    it("appears in widgetDashboardActions only when dashboardVisible", () => {
      const streaming = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.streaming",
      )
      const action = widgetDashboardActions.find(
        (a) => a.widgetId === "goodwidget.streaming",
      )
      if (streaming?.dashboardVisible === false) {
        expect(action).toBeUndefined()
      } else {
        expect(action).toBeDefined()
        expect(action?.routeSlug).toBe("streaming")
        expect(action?.label).toBe("Streaming")
      }
    })

    it("uses the shared provider method allowlist", () => {
      const streaming = WIDGETS.find(
        (w) => w.widgetId === "goodwidget.streaming",
      )
      expect(streaming?.providerPolicy.requiredMethods).toEqual([
        ...WIDGET_PROVIDER_METHOD_LIST,
      ])
    })
  })
})
