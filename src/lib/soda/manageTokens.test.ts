import { describe, expect, it, vi } from "vitest"

// Exercise the helpers with Bubble privacy enabled (the flag is off in CI); flags.test.ts covers the flag itself.
vi.mock("./flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))

import { CELO_BUBBLE, CELO_MAINNET_CHAIN_ID } from "./config"
import {
  getDefaultManageBubbleToken,
  getManageableBubbleTokens,
  manageCardAction,
  manageDrawerInitialMode,
} from "./manageTokens"

const gd = CELO_BUBBLE.tokens.find((t) => t.underlyingSymbol === "G$")
const usdc = CELO_BUBBLE.tokens.find((t) => t.underlyingSymbol === "USDC")

describe("getManageableBubbleTokens", () => {
  it("lists every Celo Bubble token with G$ first", () => {
    const tokens = getManageableBubbleTokens()
    expect(tokens).toHaveLength(CELO_BUBBLE.tokens.length)
    expect(tokens[0]).toBe(gd)
    expect(new Set(tokens)).toEqual(new Set(CELO_BUBBLE.tokens))
  })

  it("is empty for a chain without Bubble", () => {
    expect(getManageableBubbleTokens(1)).toEqual([])
  })
})

describe("getDefaultManageBubbleToken", () => {
  it("defaults to G$ on Celo when nothing is selected", () => {
    expect(getDefaultManageBubbleToken()).toBe(gd)
    expect(getDefaultManageBubbleToken(undefined)).toBe(gd)
  })

  it("defaults to G$ for a non-Bubble token", () => {
    expect(
      getDefaultManageBubbleToken({
        chainId: 1,
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      }),
    ).toBe(gd)
    expect(
      getDefaultManageBubbleToken({
        chainId: CELO_MAINNET_CHAIN_ID,
        address: "0x0000000000000000000000000000000000000001",
      }),
    ).toBe(gd)
  })

  it("uses the selected Bubble token (case-insensitive address)", () => {
    expect(
      getDefaultManageBubbleToken({
        chainId: CELO_MAINNET_CHAIN_ID,
        address: usdc?.underlying.toLowerCase() ?? "",
      }),
    ).toBe(usdc)
  })
})

describe("manageCardAction", () => {
  it("unlocks directly from the locked Portfolio card", () => {
    expect(manageCardAction(false, "card")).toBe("unlock")
  })

  it("opens the drawer once unlocked", () => {
    expect(manageCardAction(true, "card")).toBe("drawer")
    expect(manageCardAction(true, "row")).toBe("drawer")
  })

  it("opens the drawer from the locked row", () => {
    expect(manageCardAction(false, "row")).toBe("drawer")
  })
})

describe("manageDrawerInitialMode", () => {
  it("opens on Shield when unlocked and on Unshield (with the unlock action) when locked", () => {
    expect(manageDrawerInitialMode(true)).toBe("shield")
    expect(manageDrawerInitialMode(false)).toBe("unshield")
  })
})
