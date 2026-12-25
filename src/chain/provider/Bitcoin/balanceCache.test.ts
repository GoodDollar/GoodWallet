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
  expireUtxoCache,
  fetchAndCacheUtxoBalance,
  getCachedUtxoBalance,
  getCachedUtxoHistory,
  getUtxoBalanceValue,
  setCachedUtxoBalance,
  setCachedUtxoHistory,
  shouldFetchUtxoBalance,
  shouldFetchUtxoHistory,
  ZERO_BALANCE_BACKOFF_INTERVALS_MS,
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

  it("uses client-side free APIs first (mempool.space for BTC, blockcypher for DOGE) and falls back to Tatum", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/api/address/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: {
              funded_txo_sum: 150_000_000,
              spent_txo_sum: 50_000_000,
            },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      if (url.startsWith("https://api.blockcypher.com/v1/doge/main/addrs/")) {
        return { ok: false, status: 429 }
      }
      // Tatum fallback for DOGE
      return {
        ok: true,
        json: async () => ({ incoming: 5, outgoing: 1 }),
      }
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)

    const btcAmounts = await btcProvider.getAmounts(
      BITCOIN_CHAIN_ID,
      makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC"),
      "btc-addr",
    )
    expect(btcAmounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("1.0")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "https://mempool.space/api/address/btc-addr",
      expect.any(Object),
    )

    const dogeAmounts = await dogeProvider.getAmounts(
      DOGE_CHAIN_ID,
      makeTokensOfChain(DOGE_CHAIN_ID, "DOGE"),
      "doge-addr",
    )
    expect(dogeAmounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("4.0")
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.blockcypher.com/v1/doge/main/addrs/doge-addr/balance",
      expect.any(Object),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/DOGE/addresses/doge-addr/balance",
      expect.any(Object),
    )
  })

  it("applies 1h -> 6h -> 24h tiered backoff on consecutive 0 balance checks", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      return { ok: false }
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const btcTokens = makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC")

    // Check #1 (initial) -> sets zeroBalanceChecks = 1 (1h TTL)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Before 1h -> skipped
    vi.advanceTimersByTime(ZERO_BALANCE_BACKOFF_INTERVALS_MS[0] - 1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // At 1h -> check #2 -> sets zeroBalanceChecks = 2 (6h TTL)
    vi.advanceTimersByTime(1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Before 6h -> skipped
    vi.advanceTimersByTime(ZERO_BALANCE_BACKOFF_INTERVALS_MS[1] - 1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // At 6h -> check #3 -> sets zeroBalanceChecks = 3 (24h TTL)
    vi.advanceTimersByTime(1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Before 24h -> skipped
    vi.advanceTimersByTime(ZERO_BALANCE_BACKOFF_INTERVALS_MS[2] - 1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // At 24h -> check #4
    vi.advanceTimersByTime(1000)
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it("refreshes balance normally when last balance was > 0", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: {
              funded_txo_sum: 150_000_000,
              spent_txo_sum: 50_000_000,
            },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      return { ok: false }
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

  it("does not poison cache on error response from both free API and Tatum /balance", async () => {
    let callCount = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (
        url.startsWith("https://api.blockcypher.com/") ||
        url.startsWith("https://dogechain.com/")
      ) {
        return { ok: false, status: 500 }
      }
      callCount += 1
      if (callCount === 1) {
        return {
          ok: true,
          json: async () => ({
            message: "Failed to process request",
            error: {},
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({ incoming: 2, outgoing: 0 }),
      }
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    const dogeTokens = makeTokensOfChain(DOGE_CHAIN_ID, "DOGE")

    await expect(
      dogeProvider.getAmounts(DOGE_CHAIN_ID, dogeTokens, "doge-addr"),
    ).rejects.toThrow("Failed to fetch balance for doge-addr on DOGE")
    const second = await dogeProvider.getAmounts(
      DOGE_CHAIN_ID,
      dogeTokens,
      "doge-addr",
    )

    expect(callCount).toBe(2)
    expect(second.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("2.0")
  })

  it("fetches history even when balance is 0 (incoming > 0), then throttles history refresh using backoff", async () => {
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 10, 10, Date.now(), 3)
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://api.blockcypher.com/")) {
        return {
          ok: true,
          json: async () => ({
            total_received: 1_000_000_000,
            total_sent: 1_000_000_000,
          }),
        }
      }
      if (url.endsWith("/history")) {
        return {
          ok: true,
          json: async () => [
            {
              hash: "tx-1",
              time: 1700000000,
              inputs: [{ coin: { address: "sender", value: 100000000 } }],
              outputs: [{ address: "doge-addr", value: 100000000 }],
            },
          ],
        }
      }
      return { ok: false }
    })

    // First call: balance is 0, but incoming > 0 so history is NOT gated by balance
    // Public BlockCypher history fails (non-ok mock) so it falls back to /history
    const first = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(first).toHaveLength(1)
    expect(first[0]?.hash).toBe("tx-1")
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.blockcypher.com/v1/doge/main/addrs/doge-addr/full?limit=50",
      expect.any(Object),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/DOGE/addresses/doge-addr/history",
      expect.any(Object),
    )

    const callsAfterFirst = fetchMock.mock.calls.length
    // Within 24h when balance is 0 (tier 3): returns cached history without hitting /balance or /history
    vi.advanceTimersByTime(ZERO_BALANCE_REFRESH_INTERVAL_MS - 1000)
    const cached = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(cached).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst)

    // After 24h: refreshes balance (via free API) and history (public + fallback) again
    vi.advanceTimersByTime(1000)
    await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst + 3)
  })

  it("skips /history when incoming is 0 and throttles re-check to 24h at max backoff", async () => {
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 0, 0, Date.now(), 3)

    const first = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(first).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()

    // Within 24h, still no calls
    vi.advanceTimersByTime(ZERO_BALANCE_REFRESH_INTERVAL_MS - 1000)
    const second = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(second).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("re-checks balance after 24h in getAllBitcoinTransactions and skips /history if incoming is still 0", async () => {
    setCachedUtxoBalance(
      BITCOIN_FAMILY,
      "btc-addr",
      0,
      0,
      Date.now() - ZERO_BALANCE_REFRESH_INTERVAL_MS,
      3,
    )
    setCachedUtxoHistory(
      BITCOIN_FAMILY,
      "btc-addr",
      [],
      Date.now() - ZERO_BALANCE_REFRESH_INTERVAL_MS,
    )
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      return { ok: false }
    })

    const txs = await getAllBitcoinTransactions(BITCOIN_FAMILY, "btc-addr")
    expect(txs).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "https://mempool.space/api/address/btc-addr",
      expect.any(Object),
    )
  })

  it("fetches history without extra /balance call or 24h throttle when cached balance is > 0, using public API first", async () => {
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
      "https://mempool.space/api/address/btc-addr/txs",
      expect.any(Object),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://mempool.space/api/address/btc-addr/txs",
      expect.any(Object),
    )
  })

  it("clearUtxoBalanceCache resets backoff so next check immediately fetches again", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      return { ok: false }
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const btcTokens = makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC")

    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Normally skipped within 1h
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After clearing cache (e.g. manual force-refresh), immediately fetches again
    clearUtxoBalanceCache()
    await btcProvider.getAmounts(BITCOIN_CHAIN_ID, btcTokens, "btc-addr")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("prevents stale older balance responses from overwriting newer cached funds", () => {
    const t0 = Date.now()
    const t1 = t0 + 1000

    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 2, 0, t1)
    const result = setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 0, 0, t0)

    expect(getUtxoBalanceValue(result)).toBe(2)
    expect(getCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr")?.timestamp).toBe(t1)
  })

  it("deduplicates concurrent balance requests and increments zeroBalanceChecks only once", async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({
        chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
      }),
    }))

    const [a, b] = await Promise.all([
      fetchAndCacheUtxoBalance(BITCOIN_FAMILY, "btc-addr"),
      fetchAndCacheUtxoBalance(BITCOIN_FAMILY, "btc-addr"),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a?.zeroBalanceChecks).toBe(1)
    expect(b?.zeroBalanceChecks).toBe(1)
  })

  it("includes BlockCypher unconfirmed_balance for DOGE pending receipts", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        total_received: 0,
        total_sent: 0,
        unconfirmed_balance: 250_000_000,
      }),
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    const amounts = await dogeProvider.getAmounts(
      DOGE_CHAIN_ID,
      makeTokensOfChain(DOGE_CHAIN_ID, "DOGE"),
      "doge-addr",
    )
    expect(amounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("2.5")
  })

  it("expireUtxoCache forces re-fetch while preserving history fallback if /history fails", async () => {
    const existingTx = {
      chainId: DOGE_CHAIN_ID,
      hash: "tx-old",
      amount: "1.0",
      timestamp: 1700000000,
      from: "sender",
      to: "doge-addr",
      tokenAddress: BITCOIN_NATIVE_ADDRESS,
      txDirection: "incoming",
    } as never
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 1, 1, Date.now(), 3)
    setCachedUtxoHistory(DOGE_FAMILY, "doge-addr", [existingTx], Date.now(), {
      incoming: 1,
      outgoing: 1,
    })

    expireUtxoCache()

    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://api.blockcypher.com/")) {
        return {
          ok: true,
          json: async () => ({
            total_received: 100_000_000,
            total_sent: 100_000_000,
          }),
        }
      }
      if (url.endsWith("/history")) {
        return { ok: false, status: 500 }
      }
      return { ok: false }
    })

    const txs = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(txs).toHaveLength(1)
    expect(txs[0]?.hash).toBe("tx-old")
  })

  it("bypasses history TTL when balance expires or incoming/outgoing totals change", () => {
    const t0 = Date.now()
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 1, 0, t0)
    setCachedUtxoHistory(DOGE_FAMILY, "doge-addr", [], t0, {
      incoming: 1,
      outgoing: 0,
    })

    // Spend remaining funds -> balance becomes 0 at t0 + 1000
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 1, 1, t0 + 1000)
    expect(shouldFetchUtxoHistory(DOGE_FAMILY, "doge-addr", t0 + 1000)).toBe(
      true,
    )
  })

  it("ignores pre-expiry in-flight responses and starts a fresh request after expireUtxoCache", async () => {
    let resolveStale!: (value: unknown) => void
    const stalePromise = new Promise((resolve) => {
      resolveStale = resolve
    })

    let callNum = 0
    fetchMock.mockImplementation(async () => {
      callNum += 1
      if (callNum === 1) {
        return stalePromise
      }
      return {
        ok: true,
        json: async () => ({
          chain_stats: { funded_txo_sum: 200_000_000, spent_txo_sum: 0 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
      }
    })

    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 0, 0, Date.now())
    const pendingOld = fetchAndCacheUtxoBalance(BITCOIN_FAMILY, "btc-addr")

    // Swap completes while routine poll is pending -> expires cache
    expireUtxoCache(BITCOIN_FAMILY, "btc-addr")

    // New post-expiry fetch must NOT reuse the pre-expiry promise
    const freshPromise = fetchAndCacheUtxoBalance(BITCOIN_FAMILY, "btc-addr")

    // Resolve the stale zero-balance response
    resolveStale({
      ok: true,
      json: async () => ({
        chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
      }),
    })

    await pendingOld
    const fresh = await freshPromise

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fresh).toBeDefined()
    if (fresh) {
      expect(getUtxoBalanceValue(fresh)).toBe(2)
      expect(fresh.expired).toBe(false)
    }
  })

  it("falls back to expired memory entries when localStorage write fails during expireUtxoCache", () => {
    const store = new Map<string, string>()
    const localStorageMock = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    }
    vi.stubGlobal("window", {})
    vi.stubGlobal("localStorage", localStorageMock)

    const t0 = Date.now()
    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 0, 0, t0)
    setCachedUtxoHistory(DOGE_FAMILY, "doge-addr", [], t0, {
      incoming: 0,
      outgoing: 0,
    })

    // Simulate storage write failure (e.g. quota exceeded) during expiry
    localStorageMock.setItem = () => {
      throw new Error("QuotaExceededError")
    }

    expireUtxoCache(DOGE_FAMILY, "doge-addr")

    expect(getCachedUtxoBalance(DOGE_FAMILY, "doge-addr")?.expired).toBe(true)
    expect(getCachedUtxoHistory(DOGE_FAMILY, "doge-addr")?.expired).toBe(true)
    expect(shouldFetchUtxoBalance(DOGE_FAMILY, "doge-addr", t0)).toBe(true)
    expect(shouldFetchUtxoHistory(DOGE_FAMILY, "doge-addr", t0)).toBe(true)
  })

  it("falls back to blockstream.info for BTC and dogechain.com for DOGE before Tatum", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return { ok: false, status: 503 }
      }
      if (url.startsWith("https://blockstream.info/api/address/")) {
        return {
          ok: true,
          json: async () => ({
            chain_stats: {
              funded_txo_sum: 300_000_000,
              spent_txo_sum: 50_000_000,
            },
            mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
          }),
        }
      }
      if (url.startsWith("https://api.blockcypher.com/")) {
        return { ok: false, status: 429 }
      }
      if (url.startsWith("https://dogechain.com/api/v3/address/")) {
        return {
          ok: true,
          json: async () => ({
            status: "success",
            data: {
              summary: {
                confirmed_balance: "12.50000000",
                unconfirmed_balance: "2.50000000",
                confirmed_received: "20.00000000",
              },
            },
          }),
        }
      }
      return { ok: false }
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)

    const btcAmounts = await btcProvider.getAmounts(
      BITCOIN_CHAIN_ID,
      makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC"),
      "btc-addr",
    )
    expect(btcAmounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("2.5")
    expect(fetchMock).toHaveBeenCalledWith(
      "https://blockstream.info/api/address/btc-addr",
      expect.any(Object),
    )

    const dogeAmounts = await dogeProvider.getAmounts(
      DOGE_CHAIN_ID,
      makeTokensOfChain(DOGE_CHAIN_ID, "DOGE"),
      "doge-addr",
    )
    expect(dogeAmounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("15.0")
    expect(fetchMock).toHaveBeenCalledWith(
      "https://dogechain.com/api/v3/address/doge-addr",
      expect.any(Object),
    )
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/chains/"),
      expect.anything(),
    )
  })

  it("retains cached balance during an outage when all balance APIs fail", async () => {
    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 3, 1, Date.now())
    fetchMock.mockResolvedValue({ ok: false, status: 503 })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    const amounts = await btcProvider.getAmounts(
      BITCOIN_CHAIN_ID,
      makeTokensOfChain(BITCOIN_CHAIN_ID, "BTC"),
      "btc-addr",
    )

    expect(amounts.get(BITCOIN_NATIVE_ADDRESS)?.toString()).toBe("2.0")
  })

  it("discards superseded pre-expiry /history responses when expireUtxoCache runs in-flight", async () => {
    let resolveStaleHistory!: (value: unknown) => void
    const staleHistoryPromise = new Promise((resolve) => {
      resolveStaleHistory = resolve
    })

    setCachedUtxoBalance(DOGE_FAMILY, "doge-addr", 1, 1, Date.now(), 3)

    let historyCalls = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/full?limit=50")) {
        historyCalls += 1
        if (historyCalls === 1) {
          return staleHistoryPromise
        }
        return {
          ok: true,
          json: async () => ({
            txs: [
              {
                hash: "tx-fresh",
                confirmed: "2023-11-14T22:15:00Z",
                inputs: [{ addresses: ["sender"], output_value: 100000000 }],
                outputs: [{ addresses: ["doge-addr"], value: 100000000 }],
              },
            ],
          }),
        }
      }
      if (url.startsWith("https://api.blockcypher.com/")) {
        return {
          ok: true,
          json: async () => ({
            total_received: 100_000_000,
            total_sent: 100_000_000,
          }),
        }
      }
      return { ok: false }
    })

    const oldHistoryPromise = getAllBitcoinTransactions(
      DOGE_FAMILY,
      "doge-addr",
    )

    // Force refresh expires cache while old public history request is still pending
    expireUtxoCache(DOGE_FAMILY, "doge-addr")
    const freshTxs = await getAllBitcoinTransactions(DOGE_FAMILY, "doge-addr")
    expect(freshTxs.map((tx) => tx.hash)).toEqual(["tx-fresh"])

    // Resolve stale history request afterward; it must NOT overwrite fresh cache
    resolveStaleHistory({
      ok: true,
      json: async () => ({
        txs: [
          {
            hash: "tx-stale",
            confirmed: "2023-11-14T22:13:20Z",
            inputs: [{ addresses: ["sender"], output_value: 100000000 }],
            outputs: [{ addresses: ["doge-addr"], value: 100000000 }],
          },
        ],
      }),
    })
    const oldResult = await oldHistoryPromise
    expect(oldResult.map((tx) => tx.hash)).toEqual(["tx-fresh"])
    expect(
      getCachedUtxoHistory(DOGE_FAMILY, "doge-addr")?.txs.map((t) => t.hash),
    ).toEqual(["tx-fresh"])
  })

  it("preserves newer in-memory positive balance during expireUtxoCache when prior storage write failed", () => {
    const store = new Map<string, string>()
    const localStorageMock = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    }
    vi.stubGlobal("window", {})
    vi.stubGlobal("localStorage", localStorageMock)

    const t0 = Date.now()
    const t1 = t0 + 1000
    // Disk & memory start with 0 balance
    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 0, 0, t0)

    // Subsequent positive balance write to storage fails, leaving 0 on disk and 3 in memory
    localStorageMock.setItem = () => {
      throw new Error("QuotaExceededError")
    }
    setCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr", 3, 0, t1)

    // Expiring cache must keep the newer 3 BTC in memory, not overwrite it with stale disk 0
    expireUtxoCache(BITCOIN_FAMILY, "btc-addr")
    const cached = getCachedUtxoBalance(BITCOIN_FAMILY, "btc-addr")
    expect(cached).toBeDefined()
    if (cached) {
      expect(getUtxoBalanceValue(cached)).toBe(3)
      expect(cached.expired).toBe(true)
    }
  })
})
