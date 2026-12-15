import type {
  ParsedBalanceSchema,
  SUPPORTED_UTXO_FAMILIES,
} from "@/chain/provider/Bitcoin/types"

export const ZERO_BALANCE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const STORAGE_KEY = "goodwallet_utxo_balance_cache"

export type CachedUtxoBalance = {
  incoming: number
  outgoing: number
  timestamp: number
}

const memoryCache = new Map<string, CachedUtxoBalance>()

const getCacheKey = (family: SUPPORTED_UTXO_FAMILIES, address: string) =>
  `${family}:${address}`

const readStorage = (): Record<string, CachedUtxoBalance> => {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return {}
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, CachedUtxoBalance>
    }
    return {}
  } catch {
    return {}
  }
}

const writeStorage = (data: Record<string, CachedUtxoBalance>) => {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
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

  const stored = readStorage()[key]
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

  const storage = readStorage()
  storage[key] = entry
  writeStorage(storage)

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

export const clearUtxoBalanceCache = () => {
  memoryCache.clear()
  if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Ignore storage errors
    }
  }
}
