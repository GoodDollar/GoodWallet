import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@solana-name-service/sns-sdk-kit", () => ({
  getPrimaryDomain: vi.fn(),
  resolveDomain: vi.fn(),
}))

vi.mock("gill", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gill")>()
  return {
    ...actual,
    createSolanaClient: () => ({ rpc: {} }),
  }
})

vi.mock("@/config", () => ({
  config: {
    solanaRpcsUrls: {
      "1151111081099710": "mainnet",
      "1251111081099710": "devnet",
    },
  },
}))

vi.mock("@/hooks/useTokenBalances/NormalizedAddressMap", () => ({
  NormalizedAddressMap: class extends Map {},
}))

import { SOLANA_CHAIN_ID } from "@/chain/chain-ids"
import { SOLANA_FAMILY } from "@/chain/types"
import { resolveSolanaRpcUrl } from "@/hooks/useLedger/solanaHistoryParser"

import { getSolanaProvider } from "./solanaProvider"

describe("Solana public RPC history with backend fallback", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("resolves moniker strings to official public Solana RPC URLs", () => {
    expect(resolveSolanaRpcUrl("mainnet")).toBe(
      "https://api.mainnet-beta.solana.com",
    )
    expect(resolveSolanaRpcUrl("devnet")).toBe("https://api.devnet.solana.com")
    expect(resolveSolanaRpcUrl("https://custom.rpc")).toBe("https://custom.rpc")
  })

  it("returns empty array without backend fallback for unused wallets", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: [] }),
    })

    const provider = getSolanaProvider(SOLANA_FAMILY)
    const txs = await provider.getTransactions(SOLANA_CHAIN_ID, "unused-addr")

    expect(txs).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.mainnet-beta.solana.com",
      expect.any(Object),
    )
  })

  it("falls back to backend when getSignaturesForAddress returns 429", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "https://api.mainnet-beta.solana.com") {
        return { ok: false, status: 429 }
      }
      return {
        status: 200,
        json: async () => [{ hash: "fallback-sol-tx" }],
      }
    })

    const provider = getSolanaProvider(SOLANA_FAMILY)
    const txs = await provider.getTransactions(SOLANA_CHAIN_ID, "sol-addr")

    expect(txs).toEqual([{ hash: "fallback-sol-tx" }])
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/SOLANA/addresses/sol-addr/history",
    )
  })

  it("falls back to backend when any getTransaction returns null (pruned history)", async () => {
    let rpcCall = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "https://api.mainnet-beta.solana.com") {
        rpcCall += 1
        if (rpcCall === 1) {
          return {
            ok: true,
            json: async () => ({
              result: [{ signature: "sig-1", blockTime: 1000, err: null }],
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({ result: null }),
        }
      }
      return {
        status: 200,
        json: async () => [{ hash: "archive-fallback-tx" }],
      }
    })

    const provider = getSolanaProvider(SOLANA_FAMILY)
    const txs = await provider.getTransactions(SOLANA_CHAIN_ID, "sol-addr")

    expect(txs).toEqual([{ hash: "archive-fallback-tx" }])
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/SOLANA/addresses/sol-addr/history",
    )
  })
})
