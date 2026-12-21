/**
 * NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED gates all Bubble privacy code: off unless it is exactly "true".
 *
 * The flag is read once at module load (Next.js inlines it at build time), so every case stubs the env, resets the
 * module registry and re-imports.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

import type { EVMSigner } from "@/login/types"

// `./client` pulls in the app's chain and ethers plumbing; none of it is reached here.
vi.mock("@/chain/provider/EVM/viemClients", () => ({ getViemClient: vi.fn() }))
vi.mock("@/ethers-utils", () => ({}))

const FLAG = "NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED"
const CELO = 42220
const G$ = "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A"

const withEnv = async (env: Record<string, string | undefined>) => {
  vi.resetModules()
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  const flags = await import("./flags")
  const config = await import("./config")
  const manageTokens = await import("./manageTokens")
  return { ...flags, ...config, ...manageTokens }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("BUBBLE_PRIVACY_ENABLED", () => {
  it.each([
    undefined,
    "",
    "false",
    "TRUE",
    "1",
    " true",
  ])("is off when the flag is %j", async (value) => {
    const bubble = await withEnv({ [FLAG]: value })
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(false)
  })

  it('is on only for exactly "true"', async () => {
    const bubble = await withEnv({ [FLAG]: "true" })
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(true)
  })
})

describe("getBubbleNetwork (single choke point)", () => {
  it.each([
    undefined,
    "false",
  ])("returns undefined for Celo when the flag is %j", async (value) => {
    const bubble = await withEnv({ [FLAG]: value })
    expect(bubble.getBubbleNetwork(CELO)).toBeUndefined()
  })

  it('returns the Celo network when the flag is "true"', async () => {
    const bubble = await withEnv({ [FLAG]: "true" })
    const network = bubble.getBubbleNetwork(CELO)
    expect(network).toBeDefined()
    expect(network).toBe(bubble.CELO_BUBBLE)
    expect(network?.chainId).toBe(CELO)
    expect(bubble.getBubbleNetwork(1)).toBeUndefined()
  })

  it("leaves every Bubble lookup inert when off", async () => {
    const bubble = await withEnv({ [FLAG]: undefined })
    const confidential = bubble.CELO_BUBBLE.tokens[0].confidential
    expect(bubble.findBubbleToken(CELO, G$)).toBeUndefined()
    expect(
      bubble.findBubbleTokenByConfidential(CELO, confidential),
    ).toBeUndefined()
    expect(bubble.isBubbleSupported({ chainId: CELO, address: G$ })).toBe(false)
    expect(bubble.getManageableBubbleTokens()).toEqual([])
    expect(
      bubble.getDefaultManageBubbleToken({ chainId: CELO, address: G$ }),
    ).toBeUndefined()
  })

  it("enables the lookups when on", async () => {
    const bubble = await withEnv({ [FLAG]: "true" })
    expect(bubble.findBubbleToken(CELO, G$)?.confidentialSymbol).toBe("cG$")
    expect(bubble.isBubbleSupported({ chainId: CELO, address: G$ })).toBe(true)
    expect(bubble.getManageableBubbleTokens()).toHaveLength(5)
  })

  it("never creates a client when off", async () => {
    vi.resetModules()
    vi.stubEnv(FLAG, "false")
    const { getSodaClient } = await import("./client")
    expect(() => getSodaClient({} as EVMSigner, CELO)).toThrow(
      "Bubble is not available on chain 42220",
    )
  })
})

describe("CELO_BUBBLE.keyEnvironment", () => {
  it("is the proxy host exposed by next.config.mjs", async () => {
    const bubble = await withEnv({
      [FLAG]: "true",
      NEXT_PUBLIC_BUBBLE_KEY_ENV: "proxy.bubble.sodalabs.xyz",
    })
    expect(bubble.CELO_BUBBLE.keyEnvironment).toBe("proxy.bubble.sodalabs.xyz")
  })

  it("falls back to a fixed id without a configured proxy", async () => {
    const bubble = await withEnv({
      [FLAG]: "true",
      NEXT_PUBLIC_BUBBLE_KEY_ENV: undefined,
    })
    expect(bubble.CELO_BUBBLE.keyEnvironment).toBe("bubble-celo")
  })
})
