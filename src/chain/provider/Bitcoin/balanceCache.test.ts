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
  setCachedUtxoHistory,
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

  it("fetches history even when balance is 0 (incoming > 0), then throttles history refresh to 24h", async () => {
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 10, 10, Date.now())
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          hash: "tx-1",
          time: 1700000000,
          inputs: [{ coin: { address: "sender", value: 100000000 } }],
          outputs: [{ address: "doge-addr", value: 100000000 }],
        },
      ],
    })

    // First call: balance is 0, but incoming > 0 so history is NOT gated by balance
    const first = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(first).toHaveLength(1)
    expect(first[0]?.hash).toBe("tx-1")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/DOGE/addresses/doge-addr/history",
      expect.any(Object),
    )

    // Within 24h when balance is 0: returns cached history without hitting /balance or /history
    vi.advanceTimersByTime(ZERO_BALANCE_REFRESH_INTERVAL_MS - 1000)
    const cached = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(cached).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After 24h: refreshes balance and history again
    vi.advanceTimersByTime(1000)
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ incoming: 10, outgoing: 10 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [],
      })
    await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("skips /history when incoming is 0 and throttles re-check to 24h", async () => {
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 0, 0, Date.now())

    const first = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(first).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()

    // Within 24h, still no calls
    vi.advanceTimersByTime(ZERO_BALANCE_REFRESH_INTERVAL_MS - 1000)
    const second = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(second).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("re-checks /balance after 24h in getAllBitcoinTransactions and skips /history if incoming is still 0", async () => {
    setCachedUtxoBalance(
      BITCOIN_FAMILY,
      "btc-addr",
      0,
      0,
      Date.now() - ZERO_BALANCE_REFRESH_INTERVAL_MS,
    )
    setCachedUtxoHistory(
      BITCOIN_FAMILY,
      "btc-addr",
      [],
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

  it("fetches /history directly without extra /balance call or 24h throttle when cached balance is > 0", async () => {
    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 1, 0.25, Date.now())
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [],
      })

    await getAllBitcoinTransactions(BITCOIN_FAMILY, "btc-addr")
    vi.advanceTimersByTime(10 * 60 * 1000)
    await getAllBitcoinTransactions(BITCOIN_FAMILY, "btc-addr")

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/chains/BTC/addresses/btc-addr/history",
      expect.any(Object),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/chains/BTC/addresses/btc-addr/history",
      expect.any(Object),
    )
  })
})
