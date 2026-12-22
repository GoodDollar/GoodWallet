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
  expired?: boolean
}

export type CachedUtxoHistory = {
  txs: Tx[]
  timestamp: number
  incoming?: number
  outgoing?: number
  expired?: boolean
}

const memoryCache = new Map<string, CachedUtxoBalance>()
const historyMemoryCache = new Map<string, CachedUtxoHistory>()
const inFlightBalanceRequests = new Map<
  string,
  { generation: number; promise: Promise<CachedUtxoBalance | undefined> }
>()
const failedBalanceStorageKeys = new Set<string>()
const failedHistoryStorageKeys = new Set<string>()
let globalGeneration = 0
const keyGenerations = new Map<string, number>()

const getGeneration = (key: string) =>
  globalGeneration + (keyGenerations.get(key) ?? 0)

export const getUtxoCacheGeneration = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
) => getGeneration(getCacheKey(family, address))

const getCacheKey = (family: SUPPORTED_UTXO_FAMILIES, address: string) =>
  `${family}:${address}`

const readStorage = <T>(storageKey: string): Record<string, T> => {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") {
      return {}
    }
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

const writeStorage = <T>(
  storageKey: string,
  data: Record<string, T>,
): boolean => {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") {
      return true
    }
    localStorage.setItem(storageKey, JSON.stringify(data))
    return true
  } catch {
    // Ignore storage quota / privacy mode errors
    return false
  }
}

export const getCachedUtxoBalance = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): CachedUtxoBalance | undefined => {
  const key = getCacheKey(family, address)
  const fromMemory = memoryCache.get(key)
  if (failedBalanceStorageKeys.has(key)) {
    return fromMemory
  }

  const stored = readStorage<CachedUtxoBalance>(STORAGE_KEY)[key]

  const isValidStored =
    stored &&
    typeof stored.incoming === "number" &&
    typeof stored.outgoing === "number" &&
    typeof stored.timestamp === "number"

  if (isValidStored) {
    if (
      !fromMemory ||
      stored.timestamp > fromMemory.timestamp ||
      (stored.timestamp === fromMemory.timestamp && !fromMemory.expired)
    ) {
      memoryCache.set(key, stored)
      return stored
    }
  }

  return fromMemory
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

  if (previous && !previous.expired && previous.timestamp > timestamp) {
    return previous
  }

  const isPositive = incoming - outgoing > 0
  const nextZeroBalanceChecks =
    zeroBalanceChecks ??
    (isPositive ? 0 : (previous?.zeroBalanceChecks ?? 0) + 1)

  const entry: CachedUtxoBalance = {
    incoming,
    outgoing,
    timestamp,
    zeroBalanceChecks: nextZeroBalanceChecks,
    expired: false,
  }
  memoryCache.set(key, entry)

  const storage = readStorage<CachedUtxoBalance>(STORAGE_KEY)
  storage[key] = entry
  if (writeStorage(STORAGE_KEY, storage)) {
    failedBalanceStorageKeys.delete(key)
  } else {
    failedBalanceStorageKeys.add(key)
  }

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
  if (!cached || cached.expired) {
    return true
  }
  if (getUtxoBalanceValue(cached) > 0) {
    return true
  }
  return now - cached.timestamp >= getZeroBalanceTtlMs(cached.zeroBalanceChecks)
}

const SATS_PER_COIN = 1e8

const fetchEsploraAddressBalance = async (
  baseUrl: string,
  address: string,
): Promise<{ incoming: number; outgoing: number } | undefined> => {
  try {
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
  } catch {
    return undefined
  }
}

const fetchBlockCypherBalance = async (
  coinPath: "btc/main" | "doge/main",
  address: string,
): Promise<{ incoming: number; outgoing: number } | undefined> => {
  try {
    const res = await fetch(
      `https://api.blockcypher.com/v1/${coinPath}/addrs/${address}/balance`,
      {
        headers: { Accept: "application/json" },
      },
    )
    if (!res.ok) return undefined

    const data = (await res.json()) as {
      total_received?: number
      total_sent?: number
      unconfirmed_balance?: number
    }
    if (
      typeof data.total_received !== "number" ||
      typeof data.total_sent !== "number"
    ) {
      return undefined
    }

    const unconfirmedBalance =
      typeof data.unconfirmed_balance === "number"
        ? data.unconfirmed_balance
        : 0
    const unconfirmedIncoming = Math.max(unconfirmedBalance, 0)
    const unconfirmedOutgoing = Math.max(-unconfirmedBalance, 0)

    return {
      incoming: (data.total_received + unconfirmedIncoming) / SATS_PER_COIN,
      outgoing: (data.total_sent + unconfirmedOutgoing) / SATS_PER_COIN,
    }
  } catch {
    return undefined
  }
}

const fetchDogechainBalance = async (
  address: string,
): Promise<{ incoming: number; outgoing: number } | undefined> => {
  try {
    const res = await fetch(`https://dogechain.com/api/v3/address/${address}`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const payload = (await res.json()) as {
      status?: string
      data?: {
        summary?: {
          confirmed_balance?: string
          unconfirmed_balance?: string
          confirmed_received?: string
        }
      }
    }
    if (payload.status !== "success" || !payload.data?.summary) {
      return undefined
    }

    const { confirmed_balance, unconfirmed_balance, confirmed_received } =
      payload.data.summary
    const confirmedBalance = Number(confirmed_balance)
    const unconfirmedBalance =
      unconfirmed_balance !== undefined ? Number(unconfirmed_balance) : 0
    const confirmedReceived = Number(confirmed_received)

    if (
      !Number.isFinite(confirmedBalance) ||
      !Number.isFinite(unconfirmedBalance) ||
      !Number.isFinite(confirmedReceived)
    ) {
      return undefined
    }

    const confirmedSent = Math.max(confirmedReceived - confirmedBalance, 0)
    const unconfirmedIncoming = Math.max(unconfirmedBalance, 0)
    const unconfirmedOutgoing = Math.max(-unconfirmedBalance, 0)

    return {
      incoming: confirmedReceived + unconfirmedIncoming,
      outgoing: confirmedSent + unconfirmedOutgoing,
    }
  } catch {
    return undefined
  }
}

const fetchFreePublicUtxoBalance = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<{ incoming: number; outgoing: number } | undefined> => {
  if (family === BITCOIN_FAMILY) {
    return (
      (await fetchEsploraAddressBalance(
        "https://mempool.space/api",
        address,
      )) ??
      (await fetchEsploraAddressBalance(
        "https://blockstream.info/api",
        address,
      )) ??
      (await fetchBlockCypherBalance("btc/main", address))
    )
  }

  if (family === BITCOIN_TESTNET_FAMILY) {
    return (
      (await fetchEsploraAddressBalance(
        "https://mempool.space/testnet/api",
        address,
      )) ??
      (await fetchEsploraAddressBalance(
        "https://blockstream.info/testnet/api",
        address,
      ))
    )
  }

  if (family === DOGE_FAMILY) {
    return (
      (await fetchBlockCypherBalance("doge/main", address)) ??
      (await fetchDogechainBalance(address))
    )
  }

  return undefined
}

export const fetchAndCacheUtxoBalance = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<CachedUtxoBalance | undefined> => {
  const key = getCacheKey(family, address)
  const requestGeneration = getGeneration(key)
  const existingRequest = inFlightBalanceRequests.get(key)
  if (existingRequest && existingRequest.generation === requestGeneration) {
    return existingRequest.promise
  }

  const requestStartedAt = Date.now()
  const request = (async () => {
    const freeResult = await fetchFreePublicUtxoBalance(family, address)
    if (getGeneration(key) !== requestGeneration) {
      return getCachedUtxoBalance(family, address)
    }
    if (freeResult) {
      return setCachedUtxoBalance(
        family,
        address,
        freeResult.incoming,
        freeResult.outgoing,
        requestStartedAt,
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

    if (getGeneration(key) !== requestGeneration) {
      return getCachedUtxoBalance(family, address)
    }

    if (!res.ok) {
      return undefined
    }

    const resJson = (await res.json()) as Partial<ParsedBalanceSchema>
    if (getGeneration(key) !== requestGeneration) {
      return getCachedUtxoBalance(family, address)
    }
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
      requestStartedAt,
    )
  })()

  inFlightBalanceRequests.set(key, {
    generation: requestGeneration,
    promise: request,
  })
  try {
    return await request
  } finally {
    if (inFlightBalanceRequests.get(key)?.promise === request) {
      inFlightBalanceRequests.delete(key)
    }
  }
}

export const getCachedUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): CachedUtxoHistory | undefined => {
  const key = getCacheKey(family, address)
  const fromMemory = historyMemoryCache.get(key)
  if (failedHistoryStorageKeys.has(key)) {
    return fromMemory
  }

  const stored = readStorage<CachedUtxoHistory>(HISTORY_STORAGE_KEY)[key]

  if (
    stored &&
    Array.isArray(stored.txs) &&
    typeof stored.timestamp === "number"
  ) {
    if (
      !fromMemory ||
      stored.timestamp > fromMemory.timestamp ||
      (stored.timestamp === fromMemory.timestamp && !fromMemory.expired)
    ) {
      historyMemoryCache.set(key, stored)
      return stored
    }
  }

  return fromMemory
}

export const setCachedUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  txs: Tx[],
  timestamp = Date.now(),
  balanceSnapshot?: Pick<CachedUtxoBalance, "incoming" | "outgoing">,
): CachedUtxoHistory => {
  const key = getCacheKey(family, address)
  const entry: CachedUtxoHistory = {
    txs,
    timestamp,
    incoming: balanceSnapshot?.incoming,
    outgoing: balanceSnapshot?.outgoing,
    expired: false,
  }
  historyMemoryCache.set(key, entry)

  const storage = readStorage<CachedUtxoHistory>(HISTORY_STORAGE_KEY)
  storage[key] = entry
  if (writeStorage(HISTORY_STORAGE_KEY, storage)) {
    failedHistoryStorageKeys.delete(key)
  } else {
    failedHistoryStorageKeys.add(key)
  }

  return entry
}

export const shouldFetchUtxoHistory = (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
  now = Date.now(),
): boolean => {
  if (shouldFetchUtxoBalance(family, address, now)) {
    return true
  }

  const balance = getCachedUtxoBalance(family, address)
  if (balance && getUtxoBalanceValue(balance) > 0) {
    return true
  }

  const cachedHistory = getCachedUtxoHistory(family, address)
  if (!cachedHistory || cachedHistory.expired) {
    return true
  }

  if (
    balance &&
    (cachedHistory.incoming !== balance.incoming ||
      cachedHistory.outgoing !== balance.outgoing)
  ) {
    return true
  }

  return (
    now - cachedHistory.timestamp >=
    getZeroBalanceTtlMs(balance?.zeroBalanceChecks)
  )
}

export const expireUtxoCache = (
  family?: SUPPORTED_UTXO_FAMILIES,
  address?: string,
) => {
  const targetKey = family && address ? getCacheKey(family, address) : undefined

  if (targetKey) {
    keyGenerations.set(targetKey, (keyGenerations.get(targetKey) ?? 0) + 1)
    inFlightBalanceRequests.delete(targetKey)
  } else {
    globalGeneration += 1
    inFlightBalanceRequests.clear()
  }

  const expireBalanceEntry = (entry: CachedUtxoBalance): CachedUtxoBalance => ({
    ...entry,
    zeroBalanceChecks: 0,
    expired: true,
  })

  const expiredBalanceKeys: string[] = []
  for (const [key, entry] of memoryCache.entries()) {
    if (!targetKey || key === targetKey) {
      memoryCache.set(key, expireBalanceEntry(entry))
      expiredBalanceKeys.push(key)
    }
  }
  const balanceStorage = readStorage<CachedUtxoBalance>(STORAGE_KEY)
  let balanceChanged = false
  for (const [key, entry] of Object.entries(balanceStorage)) {
    if (!targetKey || key === targetKey) {
      const memEntry = memoryCache.get(key)
      if (
        memEntry &&
        (failedBalanceStorageKeys.has(key) ||
          memEntry.timestamp >= entry.timestamp)
      ) {
        balanceStorage[key] = memEntry
      } else {
        balanceStorage[key] = expireBalanceEntry(entry)
        memoryCache.set(key, balanceStorage[key])
      }
      expiredBalanceKeys.push(key)
      balanceChanged = true
    }
  }
  if (balanceChanged) {
    if (writeStorage(STORAGE_KEY, balanceStorage)) {
      for (const key of expiredBalanceKeys) {
        failedBalanceStorageKeys.delete(key)
      }
    } else {
      for (const key of expiredBalanceKeys) {
        failedBalanceStorageKeys.add(key)
      }
    }
  }

  const expireHistoryEntry = (entry: CachedUtxoHistory): CachedUtxoHistory => ({
    ...entry,
    expired: true,
  })

  const expiredHistoryKeys: string[] = []
  for (const [key, entry] of historyMemoryCache.entries()) {
    if (!targetKey || key === targetKey) {
      historyMemoryCache.set(key, expireHistoryEntry(entry))
      expiredHistoryKeys.push(key)
    }
  }
  const historyStorage = readStorage<CachedUtxoHistory>(HISTORY_STORAGE_KEY)
  let historyChanged = false
  for (const [key, entry] of Object.entries(historyStorage)) {
    if (!targetKey || key === targetKey) {
      const memEntry = historyMemoryCache.get(key)
      if (
        memEntry &&
        (failedHistoryStorageKeys.has(key) ||
          memEntry.timestamp >= entry.timestamp)
      ) {
        historyStorage[key] = memEntry
      } else {
        historyStorage[key] = expireHistoryEntry(entry)
        historyMemoryCache.set(key, historyStorage[key])
      }
      expiredHistoryKeys.push(key)
      historyChanged = true
    }
  }
  if (historyChanged) {
    if (writeStorage(HISTORY_STORAGE_KEY, historyStorage)) {
      for (const key of expiredHistoryKeys) {
        failedHistoryStorageKeys.delete(key)
      }
    } else {
      for (const key of expiredHistoryKeys) {
        failedHistoryStorageKeys.add(key)
      }
    }
  }
}

export const clearUtxoBalanceCache = () => {
  globalGeneration += 1
  memoryCache.clear()
  historyMemoryCache.clear()
  inFlightBalanceRequests.clear()
  failedBalanceStorageKeys.clear()
  failedHistoryStorageKeys.clear()
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(HISTORY_STORAGE_KEY)
    }
  } catch {
    // Ignore storage errors
  }
}
