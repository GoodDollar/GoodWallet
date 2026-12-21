import { describe, expect, it, vi } from "vitest"

// Exercise the config with Bubble privacy enabled (the flag is off in CI); flags.test.ts covers the flag itself.
vi.mock("./flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))

import {
  BUBBLE_CELO_PROXY_PATH,
  type BubbleToken,
  CELO_BUBBLE,
  CELO_MAINNET_CHAIN_ID,
  findBubbleToken,
  getBubbleNetwork,
  isBubbleSupported,
  toConfidentialUnits,
  toUnderlyingUnits,
} from "./config"

const EXPECTED = [
  {
    confidential: "0x9b58A8555F347E1815ad1Baebf7F7b45a27d9bc6",
    confidentialSymbol: "cG$",
    underlying: "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
    underlyingSymbol: "G$",
    decimals: 18,
  },
  {
    confidential: "0xFB14fa884aCfD53add158DE976c75cACD4e416aC",
    confidentialSymbol: "cUSDC",
    underlying: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
    underlyingSymbol: "USDC",
    decimals: 6,
  },
  {
    confidential: "0x58B42c6eC5F51f36c2AA30551bB46f74Be347aCc",
    confidentialSymbol: "cUSDT",
    underlying: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
    // The config uses Tether's on-chain Celo symbol "USD₮" (not ASCII "USDT").
    underlyingSymbol: "USD₮",
    decimals: 6,
  },
  {
    confidential: "0xda7defC9c197FbB5F0AFa8f02D6d0d43C4D50879",
    confidentialSymbol: "cWETH",
    underlying: "0xD221812de1BD094f35587EE8E174B07B6167D9Af",
    underlyingSymbol: "WETH",
    decimals: 18,
  },
  {
    confidential: "0x0038DB9c57F73FBFD0b7d92C7F3C448561A5a37d",
    confidentialSymbol: "cWBTC",
    underlying: "0x8aC2901Dd8A1F17a1A4768A6bA4C3751e3995B2D",
    underlyingSymbol: "WBTC",
    decimals: 8,
  },
] as const

describe("Bubble network config", () => {
  it("targets Celo mainnet through the same-origin proxy path", () => {
    expect(CELO_MAINNET_CHAIN_ID).toBe(42220)
    expect(CELO_BUBBLE.chainId).toBe(42220)
    expect(BUBBLE_CELO_PROXY_PATH).toBe("/bubble-celo")
    expect(CELO_BUBBLE.proxyUrl).toBe("/bubble-celo")
    // NEXT_PUBLIC_BUBBLE_KEY_ENV is unset here (next.config.mjs derives it from BUBBLE_CELO_PROXY_URL).
    expect(CELO_BUBBLE.keyEnvironment).toBe("bubble-celo")
    expect(CELO_BUBBLE.explorerUrl).toBe("https://celoscan.io")
    expect(CELO_BUBBLE.nativeSymbol).toBe("CELO")
  })

  it("lists exactly the 5 Celo Bubble tokens", () => {
    expect(CELO_BUBBLE.tokens).toHaveLength(5)
    expect(CELO_BUBBLE.tokens.map((t) => t.confidentialSymbol)).toEqual([
      "cG$",
      "cUSDC",
      "cUSDT",
      "cWETH",
      "cWBTC",
    ])
  })

  it.each(
    EXPECTED,
  )("$confidentialSymbol wraps $underlyingSymbol with exact addresses and decimals", (expected) => {
    const token = CELO_BUBBLE.tokens.find(
      (t) => t.confidentialSymbol === expected.confidentialSymbol,
    )
    expect(token).toEqual({
      chainId: 42220,
      confidential: expected.confidential,
      confidentialSymbol: expected.confidentialSymbol,
      confidentialDecimals: expected.decimals,
      underlying: expected.underlying,
      underlyingSymbol: expected.underlyingSymbol,
      underlyingDecimals: expected.decimals,
    })
  })

  it("has unique wrapper and underlying addresses", () => {
    const conf = new Set(
      CELO_BUBBLE.tokens.map((t) => t.confidential.toLowerCase()),
    )
    const und = new Set(
      CELO_BUBBLE.tokens.map((t) => t.underlying.toLowerCase()),
    )
    expect(conf.size).toBe(5)
    expect(und.size).toBe(5)
  })

  it("getBubbleNetwork only knows Celo", () => {
    expect(getBubbleNetwork(42220)).toBe(CELO_BUBBLE)
    expect(getBubbleNetwork(1)).toBeUndefined()
    expect(getBubbleNetwork(122)).toBeUndefined()
    expect(getBubbleNetwork(undefined)).toBeUndefined()
  })
})

describe("findBubbleToken / isBubbleSupported", () => {
  it.each(EXPECTED)("finds $underlyingSymbol regardless of address case", ({
    underlying,
    confidentialSymbol,
  }) => {
    for (const variant of [
      underlying,
      underlying.toLowerCase(),
      `0x${underlying.slice(2).toUpperCase()}`,
    ]) {
      expect(findBubbleToken(42220, variant)?.confidentialSymbol).toBe(
        confidentialSymbol,
      )
      expect(isBubbleSupported({ chainId: 42220, address: variant })).toBe(true)
    }
  })

  it("returns undefined on other chains", () => {
    const gd = EXPECTED[0].underlying
    for (const chainId of [1, 122, 42, 8453, 0]) {
      expect(findBubbleToken(chainId, gd)).toBeUndefined()
      expect(isBubbleSupported({ chainId, address: gd })).toBe(false)
    }
    expect(findBubbleToken(undefined, gd)).toBeUndefined()
  })

  it("returns undefined for unknown or empty tokens", () => {
    expect(
      findBubbleToken(42220, "0x471EcE3750Da237f93B8E339c536989b8978a438"),
    ).toBeUndefined()
    expect(findBubbleToken(42220, undefined)).toBeUndefined()
    expect(findBubbleToken(42220, "")).toBeUndefined()
    expect(isBubbleSupported(undefined)).toBe(false)
    expect(
      isBubbleSupported({
        chainId: 42220,
        address: "0x0000000000000000000000000000000000000000",
      }),
    ).toBe(false)
  })

  it("does not match a wrapper (confidential) address as an underlying", () => {
    expect(findBubbleToken(42220, EXPECTED[0].confidential)).toBeUndefined()
  })
})

describe("unit conversion", () => {
  const base = CELO_BUBBLE.tokens[1]

  it("is the identity for every configured token (equal decimals)", () => {
    for (const token of CELO_BUBBLE.tokens) {
      expect(toUnderlyingUnits(token, 123_456_789n)).toBe(123_456_789n)
      expect(toConfidentialUnits(token, 123_456_789n)).toBe(123_456_789n)
    }
  })

  it("scales up/down when the wrapper has fewer decimals", () => {
    const token: BubbleToken = {
      ...base,
      underlyingDecimals: 18,
      confidentialDecimals: 6,
    }
    expect(toUnderlyingUnits(token, 1_500_000n)).toBe(
      1_500_000_000_000_000_000n,
    )
    expect(toConfidentialUnits(token, 1_500_000_000_000_000_000n)).toBe(
      1_500_000n,
    )
    // Truncates dust below wrapper precision.
    expect(toConfidentialUnits(token, 1_000_000_000_001n)).toBe(1n)
    expect(toConfidentialUnits(token, 999_999_999_999n)).toBe(0n)
  })

  it("scales when the wrapper has more decimals", () => {
    const token: BubbleToken = {
      ...base,
      underlyingDecimals: 6,
      confidentialDecimals: 8,
    }
    expect(toUnderlyingUnits(token, 12_345n)).toBe(123n)
    expect(toConfidentialUnits(token, 123n)).toBe(12_300n)
  })

  it("round trips confidential -> underlying -> confidential", () => {
    const token: BubbleToken = {
      ...base,
      underlyingDecimals: 18,
      confidentialDecimals: 6,
    }
    for (const v of [0n, 1n, 42n, 10n ** 12n]) {
      expect(toConfidentialUnits(token, toUnderlyingUnits(token, v))).toBe(v)
    }
  })
})
