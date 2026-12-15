import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/chain/chains", () => ({
  AVAILABLE_CHAINS: new Map(),
  AVAILABLE_CHAINS_IDS: [],
}))

vi.mock("@/chain/provider/EVM/viemClients", () => ({}))

vi.mock("@/hooks/useTokenBalances/NormalizedAddressMap", () => ({
  NormalizedAddressMap: class extends Map {
    constructor(_family: string) {
      super()
    }
  },
}))

import { BITCOIN_CHAIN_ID, DOGE_CHAIN_ID } from "@/chain/chain-ids"
import { BITCOIN_FAMILY, DOGE_FAMILY } from "@/chain/types"
import { BITCOIN_NATIVE_ADDRESS } from "@/ethers-utils"
import { getAllBitcoinTransactions } from "@/hooks/useLedger/tatumBitcoinHandler"
import type { TokensOfChain } from "@/hooks/useTokenBalances/stores/amountsStore"

import {
  clearUtxoBalanceCache,
  setCachedUtxoBalance,
  ZERO_BALANCE_REFRESH_INTERVAL_MS,
} from "./balanceCache"
import { getBitcoinProvider } from "./bitcoinProvider"

const makeTokensOfChain = (chainId: number, symbol: string): TokensOfChain =>
  ({
    native: {
      chainId,
      address: BITCOIN_NATIVE_ADDRESS,
      decimals: 8,
      symbol,
      name: symbol,
    },
  }) as unknown as TokensOfChain

describe("UTXO (Bitcoin & Doge) balance caching and 24h zero-balance throttle", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
    clearUtxoBalanceCache()
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("skips balance refresh for 24h when last balance was 0, then checks again after 24h (BTC & DOGE)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ incoming: 0, outgoing: 0 }),
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    const btcTokens = makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC")
    const dogeTokens = makeTokensOfChain(DOGE_CHAIN_ID, "DOGE")

    // First call fetches balance for each
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    await dogeProvider.getAmounts(DOGE_CHAIN_ID, dogeTokens, "doge-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Within 24h, subsequent refreshes do not hit /balance
    vi.advanceTimersByTime(ZERO_BALANCE_REFRESH_INTERVAL_MS - 1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    await dogeProvider.getAmounts(DOGE_CHAIN_ID, dogeTokens, "doge-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After 24h, both refresh again
    vi.advanceTimersByTime(1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    await dogeProvider.getAmounts(DOGE_CHAIN_ID, dogeTokens, "doge-addr")
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it("refreshes balance normally when last balance was > 0", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ incoming: 1.5, outgoing: 0.5 }),
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const btcTokens = makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC")

    const first = await btcProvider.getAmounts(
      BITCOIN_CHAIN_ID,
      btcTokens,
      "btc-addr",
    )
    expect(first.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("1.0")

    // Even 3 minutes later, >0 balance refreshes normally
    vi.advanceTimersByTime(3 * 60 * 1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("does not poison cache on error response from /balance", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: "Failed to process request", error: {} }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ incoming: 2, outgoing: 0 }),
      })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    const dogeTokens = makeTokensOfChain(DOGE_CHAIN_ID, "DOGE")

    await dogeProvider.getAmounts(DOGE_CHAIN_ID, dogeTokens, "doge-addr")
    const second = await dogeProvider.getAmounts(
      DOGE_CHAIN_ID,
      dogeTokens,
      "doge-addr",
    )

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(second.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("2.0")
  })

  it("skips both /balance and /history in getAllBitcoinTransactions when cached balance is 0 (<24h)", async () => {
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 0, 0, Date.now())

    const txs = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(txs).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("re-checks /balance after 24h in getAllBitcoinTransactions and skips /history if still 0", async () => {
    setCachedUtxoBalance(
      BITCOIN_FAMILY,
      "btc-addr",
      0,
      0,
      Date.now() - ZERO_BALANCE_REFRESH_INTERVAL_MS,
    )
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ incoming: 0, outgoing: 0 }),
    })

    const txs = await getAllBitcoinTransactions(BITCOIN_FAMILY, "btc-addr")
    expect(txs).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/BTC/addresses/btc-addr/balance",
      expect.any(Object),
    )
  })

  it("fetches /history directly without extra /balance call when cached balance is > 0", async () => {
    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 1, 0.25, Date.now())
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    })

    const txs = await getAllBitcoinTransactions(BITCOIN_FAMILY, "btc-addr")
    expect(txs).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/BTC/addresses/btc-addr/history",
      expect.any(Object),
    )
  })
})
