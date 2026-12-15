import type {
  ParsedBalanceSchema,
  SUPPORTED_UTXO_FAMILIES,
} from "@/chain/provider/Bitcoin/types"
import type { Tx } from "@/hooks/useLedger/types"

export const ZERO_BALANCE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const STORAGE_KEY = "goodwallet_utxo_balance_cache"
const HISTORY_STORAGE_KEY = "goodwallet_utxo_history_cache"

export type CachedUtxoBalance = {
  incoming: number
  outgoing: number
  timestamp: number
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
): CachedUtxoBalance => {
  const key = getCacheKey(family, address)
  const entry: CachedUtxoBalance = { incoming, outgoing, timestamp }
  memoryCache.set(key, entry)

  const storage = readStorage<CachedUtxoBalance>(STORAGE_KEY)
  storage[key] = entry
  writeStorage(STORAGE_KEY, storage)

  return entry
}

export const getUtxoBalanceValue = (
  entry: Pick<CachedUtxoBalance, "incoming" | "outgoing">,
): number => entry.incoming - entry.outgoing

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
  return now - cached.timestamp >= ZERO_BALANCE_REFRESH_INTERVAL_MS
}

export const fetchAndCacheUtxoBalance = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<CachedUtxoBalance | undefined> => {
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

  return now - cachedHistory.timestamp >= ZERO_BALANCE_REFRESH_INTERVAL_MS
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
