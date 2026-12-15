import type {
  ParsedBalanceSchema,
  SUPPORTED_UTXO_FAMILIES,
} from "@/chain/provider/Bitcoin/types"
import {
  BITCOIN_FAMILY,
  BITCOIN_TESTNET_FAMILY,
  DOGE_FAMILY,
} from "@/chain/types"
import type { Tx } from "@/hooks/useLedger/types"

export const ZERO_BALANCE_BACKOFF_INTERVALS_MS = [
  1 * 60 * 60 * 1000, // 1 hour
  6 * 60 * 60 * 1000, // 6 hours
  24 * 60 * 60 * 1000, // 24 hours
] as const

export const ZERO_BALANCE_REFRESH_INTERVAL_MS =
  ZERO_BALANCE_BACKOFF_INTERVALS_MS[2]
const STORAGE_KEY = "goodwallet_utxo_balance_cache"
const HISTORY_STORAGE_KEY = "goodwallet_utxo_history_cache"

export type CachedUtxoBalance = {
  incoming: number
  outgoing: number
  timestamp: number
  zeroBalanceChecks?: number
}

export type CachedUtxoHistory = {
  txs: Tx[]
  timestamp: number
}

const memoryCache = new Map<string, CachedUtxoBalance>()
const historyMemoryCache = new Map<string, CachedUtxoHistory>()

const getCacheKey = (family: SUPPORTED_UTXO_FAMILIES, address: string) =>
  `${family}:${address}`

const readStorage = <T>(storageKey: string): Record<string, T> => {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return {}
  }
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, T>
    }
    return {}
  } catch {
    return {}
  }
}

const writeStorage = <T>(storageKey: string, data: Record<string, T>) => {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify(data))
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export const getCachedUtxoBalance = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): CachedUtxoBalance | undefined => {
  const key = getCacheKey(family, address)
  const fromMemory = memoryCache.get(key)
  if (fromMemory) {
    return fromMemory
  }

  const stored = readStorage<CachedUtxoBalance>(STORAGE_KEY)[key]
  if (
    stored &&
    typeof stored.incoming === "number" &&
    typeof stored.outgoing === "number" &&
    typeof stored.timestamp === "number"
  ) {
    memoryCache.set(key, stored)
    return stored
  }

  return undefined
}

export const setCachedUtxoBalance = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  incoming: number,
  outgoing: number,
  timestamp = Date.now(),
  zeroBalanceChecks?: number,
): CachedUtxoBalance => {
  const key = getCacheKey(family, address)
  const previous = getCachedUtxoBalance(family, address)
  const isPositive = incoming - outgoing > 0
  const nextZeroBalanceChecks =
    zeroBalanceChecks ??
    (isPositive ? 0 : (previous?.zeroBalanceChecks ?? 0) + 1)

  const entry: CachedUtxoBalance = {
    incoming,
    outgoing,
    timestamp,
    zeroBalanceChecks: nextZeroBalanceChecks,
  }
  memoryCache.set(key, entry)

  const storage = readStorage<CachedUtxoBalance>(STORAGE_KEY)
  storage[key] = entry
  writeStorage(STORAGE_KEY, storage)

  return entry
}

export const getUtxoBalanceValue = (
  entry: Pick<CachedUtxoBalance, "incoming" | "outgoing">,
): number => entry.incoming - entry.outgoing

export const getZeroBalanceTtlMs = (zeroBalanceChecks = 1): number => {
  const index = Math.min(
    Math.max(zeroBalanceChecks - 1, 0),
    ZERO_BALANCE_BACKOFF_INTERVALS_MS.length - 1,
  )
  return ZERO_BALANCE_BACKOFF_INTERVALS_MS[index]
}

export const shouldFetchUtxoBalance = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  now = Date.now(),
): boolean => {
  const cached = getCachedUtxoBalance(family, address)
  if (!cached) {
    return true
  }
  if (getUtxoBalanceValue(cached) > 0) {
    return true
  }
  return now - cached.timestamp >= getZeroBalanceTtlMs(cached.zeroBalanceChecks)
}

const SATS_PER_COIN = 1e8

const fetchFreePublicUtxoBalance = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<{ incoming: number; outgoing: number } | undefined> => {
  try {
    if (family === BITCOIN_FAMILY || family === BITCOIN_TESTNET_FAMILY) {
      const baseUrl =
        family === BITCOIN_FAMILY
          ? "https://mempool.space/api"
          : "https://mempool.space/testnet/api"
      const res = await fetch(`${baseUrl}/address/${address}`, {
        headers: { Accept: "application/json" },
      })
      if (!res.ok) return undefined

      const data = (await res.json()) as {
        chain_stats?: { funded_txo_sum?: number; spent_txo_sum?: number }
        mempool_stats?: { funded_txo_sum?: number; spent_txo_sum?: number }
      }
      const fundedChain = data.chain_stats?.funded_txo_sum
      const spentChain = data.chain_stats?.spent_txo_sum
      const fundedMempool = data.mempool_stats?.funded_txo_sum ?? 0
      const spentMempool = data.mempool_stats?.spent_txo_sum ?? 0

      if (typeof fundedChain !== "number" || typeof spentChain !== "number") {
        return undefined
      }

      return {
        incoming: (fundedChain + fundedMempool) / SATS_PER_COIN,
        outgoing: (spentChain + spentMempool) / SATS_PER_COIN,
      }
    }

    if (family === DOGE_FAMILY) {
      const res = await fetch(
        `https://api.blockcypher.com/v1/doge/main/addrs/${address}/balance`,
        {
          headers: { Accept: "application/json" },
        },
      )
      if (!res.ok) return undefined

      const data = (await res.json()) as {
        total_received?: number
        total_sent?: number
      }
      if (
        typeof data.total_received !== "number" ||
        typeof data.total_sent !== "number"
      ) {
        return undefined
      }

      return {
        incoming: data.total_received / SATS_PER_COIN,
        outgoing: data.total_sent / SATS_PER_COIN,
      }
    }
  } catch {
    // Fall back to Tatum backend
  }

  return undefined
}

export const fetchAndCacheUtxoBalance = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<CachedUtxoBalance | undefined> => {
  const freeResult = await fetchFreePublicUtxoBalance(family, address)
  if (freeResult) {
    return setCachedUtxoBalance(
      family,
      address,
      freeResult.incoming,
      freeResult.outgoing,
    )
  }

  const res = await fetch(
    `/api/chains/${family}/addresses/${address}/balance`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    },
  )

  if (!res.ok) {
    return undefined
  }

  const resJson = (await res.json()) as Partial<ParsedBalanceSchema>
  if (
    typeof resJson?.incoming !== "number" ||
    typeof resJson?.outgoing !== "number"
  ) {
    return undefined
  }

  return setCachedUtxoBalance(
    family,
    address,
    resJson.incoming,
    resJson.outgoing,
  )
}

export const getCachedUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): CachedUtxoHistory | undefined => {
  const key = getCacheKey(family, address)
  const fromMemory = historyMemoryCache.get(key)
  if (fromMemory) {
    return fromMemory
  }

  const stored = readStorage<CachedUtxoHistory>(HISTORY_STORAGE_KEY)[key]
  if (
    stored &&
    Array.isArray(stored.txs) &&
    typeof stored.timestamp === "number"
  ) {
    historyMemoryCache.set(key, stored)
    return stored
  }

  return undefined
}

export const setCachedUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  txs: Tx[],
  timestamp = Date.now(),
): CachedUtxoHistory => {
  const key = getCacheKey(family, address)
  const entry: CachedUtxoHistory = { txs, timestamp }
  historyMemoryCache.set(key, entry)

  const storage = readStorage<CachedUtxoHistory>(HISTORY_STORAGE_KEY)
  storage[key] = entry
  writeStorage(HISTORY_STORAGE_KEY, storage)

  return entry
}

export const shouldFetchUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  now = Date.now(),
): boolean => {
  const balance = getCachedUtxoBalance(family, address)
  if (balance && getUtxoBalanceValue(balance) > 0) {
    return true
  }

  const cachedHistory = getCachedUtxoHistory(family, address)
  if (!cachedHistory) {
    return true
  }

  return (
    now - cachedHistory.timestamp >=
    getZeroBalanceTtlMs(balance?.zeroBalanceChecks)
  )
}

export const clearUtxoBalanceCache = () => {
  memoryCache.clear()
  historyMemoryCache.clear()
  if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(HISTORY_STORAGE_KEY)
    } catch {
      // Ignore storage errors
    }
  }
}
