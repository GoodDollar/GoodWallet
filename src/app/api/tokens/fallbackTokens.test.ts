/**
 * The Celo ERC-20s that Bubble wraps (USDC, USD₮, WETH, WBTC) are listed only while Bubble privacy is enabled (the flag
 * plus a configured proxy, see src/lib/soda/flags.ts), so the token list is unchanged for everyone else.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

import { CELO_CHAIN_ID } from "@/chain/chain-ids"
import { CELO_BUBBLE } from "@/lib/soda/config"

// The barrel pulls in the chain clients and app config; the token list only needs its address constants.
vi.mock("@/ethers-utils", () => vi.importActual("@/ethers-utils/constants"))
// The real map pulls in the chain providers and app config; lower-casing EVM addresses is all these lookups need.
vi.mock("@/hooks/useTokenBalances/NormalizedAddressMap", () => ({
  NormalizedAddressMap: class<V> extends Map<string, V> {
    constructor(_family: string, entries?: ReadonlyArray<[string, V]>) {
      super(entries?.map(([key, value]) => [key.toLowerCase(), value]))
    }
    override get(key: string) {
      return super.get(key.toLowerCase())
    }
  },
}))

const BUBBLE_UNDERLYINGS = [
  "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
  "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
  "0xD221812de1BD094f35587EE8E174B07B6167D9Af",
  "0x8aC2901Dd8A1F17a1A4768A6bA4C3751e3995B2D",
]
const CUSD = "0x765DE816845861e75A25fCA122bb6898B8B1282a"

const PROXY_HOST = "proxy.bubble.sodalabs.xyz"

/** `proxy.keyEnvironment` is what next.config.mjs exposes for the configured proxy; pass it to model a missing one. */
const loadCeloTokens = async (
  flag: string | undefined,
  proxy: { keyEnvironment: string | undefined } = {
    keyEnvironment: PROXY_HOST,
  },
) => {
  vi.resetModules()
  vi.stubEnv("NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED", flag)
  vi.stubEnv("NEXT_PUBLIC_BUBBLE_KEY_ENV", proxy.keyEnvironment)
  const { FALLBACK_TOKENS } = await import("./fallbackTokens")
  const celo = FALLBACK_TOKENS.get(CELO_CHAIN_ID)
  if (!celo) throw new Error("no Celo fallback tokens")
  return celo
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("Celo fallback tokens", () => {
  it.each([
    undefined,
    "false",
  ])("leaves out the Bubble underlyings while the flag is %s", async (flag) => {
    const celo = await loadCeloTokens(flag)
    expect(celo.get(CUSD)?.symbol).toBe("cUSD")
    for (const address of BUBBLE_UNDERLYINGS) {
      expect(celo.get(address)).toBeUndefined()
    }
  })

  it.each([
    undefined,
    "",
  ])("leaves out the Bubble underlyings when the flag is on but the proxy key environment is %j", async (keyEnvironment) => {
    const celo = await loadCeloTokens("true", { keyEnvironment })
    expect(celo.get(CUSD)?.symbol).toBe("cUSD")
    for (const address of BUBBLE_UNDERLYINGS) {
      expect(celo.get(address)).toBeUndefined()
    }
  })

  it("lists the Bubble underlyings when the flag is on and the proxy is configured", async () => {
    const celo = await loadCeloTokens("true")
    expect(
      BUBBLE_UNDERLYINGS.map((address) => celo.get(address)?.symbol),
    ).toEqual(["USDC", "USD₮", "WETH", "WBTC"])
    expect(celo.get(CUSD)?.symbol).toBe("cUSD")
  })

  // Private Send passes amounts between the wallet token and its Bubble wrapper without converting (see
  // `sendableBubbleToken`), which is only right while both configs give the same ERC-20 the same decimals.
  it("lists every configured Bubble token with the decimals of the Bubble config", async () => {
    const celo = await loadCeloTokens("true")
    expect(CELO_BUBBLE.chainId).toBe(CELO_CHAIN_ID)
    expect(CELO_BUBBLE.tokens.length).toBeGreaterThan(0)
    for (const token of CELO_BUBBLE.tokens) {
      expect(
        celo.get(token.underlying)?.decimals,
        `${token.underlyingSymbol} (${token.underlying})`,
      ).toBe(token.underlyingDecimals)
    }
  })
})
