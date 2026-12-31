import { snapshot } from "valtio"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { TokenIdentifier } from "@/tokens/types"

// The form store is module-private: capture it when form.ts calls valtio's `proxy`.
const captured = vi.hoisted(() => ({ state: undefined as unknown }))
// Bubble privacy is off by default (CI never sets the flag): toggle it per test through a getter.
const flag = vi.hoisted(() => ({ enabled: true }))
vi.mock("@/lib/soda/flags", () => ({
  get BUBBLE_PRIVACY_ENABLED() {
    return flag.enabled
  },
}))
vi.mock("valtio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("valtio")>()
  return {
    ...actual,
    proxy: <T extends object>(initial: T) => {
      const p = actual.proxy(initial)
      captured.state = p
      return p
    },
  }
})

import {
  resetFormData,
  setAmount,
  setIsPrivate,
  setToAddress,
  setTokenId,
} from "./form"

type State = {
  isPrivate: boolean
  tokenId: TokenIdentifier | undefined
}
const state = () => captured.state as State

const makeToken = (
  chainId: number,
  address: string,
  decimals = 18,
): TokenIdentifier & { decimals: number } => ({
  chainId,
  address,
  decimals,
  isEqual: (other) =>
    other.chainId === chainId &&
    other.address.toLowerCase() === address.toLowerCase(),
})

const CELO_GD = makeToken(42220, "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A")
const CELO_USDC_LOWER = makeToken(
  42220,
  "0xcebA9300f2b948710d2653dD7B07f33A8B32118C".toLowerCase(),
  6,
)
const CELO_CUSD = makeToken(42220, "0x765DE816845861e75A25fCA122bb6898B8B1282a")
const FUSE_GD = makeToken(122, "0x495d133B938596C9984d462F007B676bDc57eCEC")
const ETH_GD_ADDR = makeToken(1, "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A")

beforeEach(() => {
  flag.enabled = true
  resetFormData()
})

describe("Send form isPrivate flag", () => {
  it("starts off", () => {
    expect(state()).toBeDefined()
    expect(state().isPrivate).toBe(false)
  })

  it("can be turned on and off for a Bubble token", () => {
    setTokenId(CELO_GD)
    setIsPrivate(true)
    expect(state().isPrivate).toBe(true)
    setIsPrivate(false)
    expect(state().isPrivate).toBe(false)
  })

  it("matches Bubble tokens case-insensitively", () => {
    setTokenId(CELO_USDC_LOWER)
    setIsPrivate(true)
    expect(state().isPrivate).toBe(true)
  })

  it("cannot be turned on without a token or for unsupported tokens", () => {
    setIsPrivate(true)
    expect(state().isPrivate).toBe(false)
    for (const token of [CELO_CUSD, FUSE_GD, ETH_GD_ADDR]) {
      setTokenId(token)
      setIsPrivate(true)
      expect(state().isPrivate).toBe(false)
    }
  })

  it("fails closed when the token's decimals disagree with the Bubble config", () => {
    const misconfigured = makeToken(42220, CELO_USDC_LOWER.address, 18)
    setTokenId(misconfigured)
    setIsPrivate(true)
    expect(state().isPrivate).toBe(false)

    setTokenId(CELO_GD)
    setIsPrivate(true)
    setTokenId(misconfigured)
    expect(state().isPrivate).toBe(false)
  })

  it("resets when switching to an unsupported token", () => {
    setTokenId(CELO_GD)
    setIsPrivate(true)
    setTokenId(FUSE_GD)
    expect(state().isPrivate).toBe(false)
    // valtio wraps nested objects in a proxy, so compare by value.
    expect(state().tokenId).toMatchObject({
      chainId: 122,
      address: FUSE_GD.address,
    })
  })

  it("resets when the token is cleared", () => {
    setTokenId(CELO_GD)
    setIsPrivate(true)
    setTokenId(undefined)
    expect(state().isPrivate).toBe(false)
  })

  it("stays on when switching between Bubble tokens", () => {
    setTokenId(CELO_GD)
    setIsPrivate(true)
    setTokenId(CELO_USDC_LOWER)
    expect(state().isPrivate).toBe(true)
  })

  it("resetFormData turns it off and clears the form", () => {
    setTokenId(CELO_GD)
    setIsPrivate(true)
    setToAddress("0x1111111111111111111111111111111111111111")
    setAmount("1")
    resetFormData()
    expect(snapshot(state() as object)).toEqual({
      toAddress: undefined,
      toEns: undefined,
      amountInCrypto: undefined,
      tokenId: undefined,
      amountInSelectedCurrency: undefined,
      show: "crypto",
      isPrivate: false,
    })
  })
})

describe("Send form isPrivate flag with Bubble privacy disabled", () => {
  it("can never be turned on, even for a Bubble token", () => {
    flag.enabled = false
    setTokenId(CELO_GD)
    setIsPrivate(true)
    expect(state().isPrivate).toBe(false)
  })
})
