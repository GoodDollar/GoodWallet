/**
 * Bubble privacy is gated on two build-time values: NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED must be exactly "true" and
 * NEXT_PUBLIC_BUBBLE_KEY_ENV (the proxy host next.config.mjs derives from a usable BUBBLE_CELO_PROXY_URL) must be set.
 * The flag alone must not turn it on: without the proxy a user could shield and then never unlock or unshield.
 *
 * Both are read once at module load (Next.js inlines them at build time), so every case stubs the env, resets the
 * module registry and re-imports.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

import type { EVMSigner } from "@/login/types"

// `./client` pulls in the app's chain and ethers plumbing; none of it is reached here.
vi.mock("@/chain/provider/EVM/viemClients", () => ({ getViemClient: vi.fn() }))
vi.mock("@/ethers-utils", () => ({}))

const FLAG = "NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED"
const KEY_ENV = "NEXT_PUBLIC_BUBBLE_KEY_ENV"
const PROXY_HOST = "proxy.bubble.sodalabs.xyz"
/** The flag on and a proxy configured: the only combination that enables Bubble. */
const ON = { [FLAG]: "true", [KEY_ENV]: PROXY_HOST }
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
  ])("is off when the flag is %j, even with a proxy configured", async (value) => {
    const bubble = await withEnv({ [FLAG]: value, [KEY_ENV]: PROXY_HOST })
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(false)
  })

  it.each([
    undefined,
    "",
  ])("is off when the flag is on but the proxy key environment is %j", async (value) => {
    const bubble = await withEnv({ [FLAG]: "true", [KEY_ENV]: value })
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(false)
  })

  it("is off when neither is set", async () => {
    const bubble = await withEnv({ [FLAG]: undefined, [KEY_ENV]: undefined })
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(false)
  })

  it('is on only for exactly "true" with a configured proxy', async () => {
    const bubble = await withEnv(ON)
    expect(bubble.BUBBLE_PRIVACY_ENABLED).toBe(true)
  })
})

describe("getBubbleNetwork (single choke point)", () => {
  it.each([
    { [FLAG]: undefined, [KEY_ENV]: PROXY_HOST },
    { [FLAG]: "false", [KEY_ENV]: PROXY_HOST },
    { [FLAG]: "true", [KEY_ENV]: undefined },
    { [FLAG]: "true", [KEY_ENV]: "" },
  ])("returns undefined for Celo with %o", async (env) => {
    const bubble = await withEnv(env)
    expect(bubble.getBubbleNetwork(CELO)).toBeUndefined()
  })

  it("returns the Celo network when the flag is on and the proxy is configured", async () => {
    const bubble = await withEnv(ON)
    const network = bubble.getBubbleNetwork(CELO)
    expect(network).toBeDefined()
    expect(network).toBe(bubble.CELO_BUBBLE)
    expect(network?.chainId).toBe(CELO)
    expect(bubble.getBubbleNetwork(1)).toBeUndefined()
  })

  it.each([
    { [FLAG]: undefined, [KEY_ENV]: undefined },
    // The misconfiguration this gate exists for: flag on, no usable proxy.
    { [FLAG]: "true", [KEY_ENV]: "" },
  ])("leaves every Bubble lookup inert with %o", async (env) => {
    const bubble = await withEnv(env)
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
    const bubble = await withEnv(ON)
    expect(bubble.findBubbleToken(CELO, G$)?.confidentialSymbol).toBe("cG$")
    expect(bubble.isBubbleSupported({ chainId: CELO, address: G$ })).toBe(true)
    expect(bubble.getManageableBubbleTokens()).toHaveLength(5)
  })

  it.each([
    { [FLAG]: "false", [KEY_ENV]: PROXY_HOST },
    { [FLAG]: "true", [KEY_ENV]: "" },
  ])("never creates a client with %o", async (env) => {
    vi.resetModules()
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    const { getSodaClient } = await import("./client")
    expect(() => getSodaClient({} as EVMSigner, CELO)).toThrow(
      "Bubble is not available on chain 42220",
    )
  })
})

describe("CELO_BUBBLE.keyEnvironment", () => {
  it("is the proxy host exposed by next.config.mjs", async () => {
    const bubble = await withEnv(ON)
    expect(bubble.CELO_BUBBLE.keyEnvironment).toBe(PROXY_HOST)
  })

  it("keeps a well-formed placeholder without a proxy, where Bubble is off anyway", async () => {
    const bubble = await withEnv({ [FLAG]: "true", [KEY_ENV]: undefined })
    expect(bubble.CELO_BUBBLE.keyEnvironment).toBe("bubble-celo")
    expect(bubble.getBubbleNetwork(CELO)).toBeUndefined()
  })
})
