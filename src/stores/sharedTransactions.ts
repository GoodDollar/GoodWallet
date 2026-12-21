/**
 * Private transfers this account shared (GCACL read access granted to a viewer), kept in `localStorage` per chain +
 * account so the "Shared by you" list survives a reload. Only public, non-secret fields are stored (hash, viewer,
 * token, permit transaction, time): the transfer amount, which is encrypted on-chain, is never written to storage.
 */
import { useSyncExternalStore } from "react"

export const SHARED_TRANSACTIONS_PREFIX = "bubble:shares:"
export const SHARED_TRANSACTIONS_LIMIT = 100

export type SharedTransactionRecord = {
  txHash: string
  /** Wallet that was granted read access. */
  viewer: string
  tokenSymbol: string
  /** The `GCACL.permit` transaction (absent when the viewer already had access). */
  permitTxHash?: string
  alreadyPermitted?: boolean
  note?: string
  /** Milliseconds since epoch. */
  createdAt: number
}

export const sharedTransactionsKey = (chainId: number, account: string) =>
  `${SHARED_TRANSACTIONS_PREFIX}${chainId}:${account.toLowerCase()}`

const isRecord = (value: unknown): value is SharedTransactionRecord => {
  if (!value || typeof value !== "object") return false
  const record = value as Record<string, unknown>
  return (
    typeof record.txHash === "string" &&
    record.txHash.length > 0 &&
    typeof record.viewer === "string" &&
    record.viewer.length > 0 &&
    typeof record.tokenSymbol === "string" &&
    typeof record.createdAt === "number" &&
    (record.permitTxHash === undefined ||
      typeof record.permitTxHash === "string") &&
    (record.note === undefined || typeof record.note === "string")
  )
}

/** Keeps only the known fields, so nothing unexpected is ever written to storage. */
const pickRecord = (
  record: SharedTransactionRecord,
): SharedTransactionRecord => ({
  txHash: record.txHash,
  viewer: record.viewer,
  tokenSymbol: record.tokenSymbol,
  ...(record.permitTxHash !== undefined && {
    permitTxHash: record.permitTxHash,
  }),
  ...(record.alreadyPermitted && { alreadyPermitted: true }),
  ...(record.note !== undefined && { note: record.note }),
  createdAt: record.createdAt,
})

/** Parses a stored list; corrupt data or invalid entries are dropped instead of throwing. */
export const parseSharedTransactions = (
  raw: string | null | undefined,
): SharedTransactionRecord[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isRecord).map(pickRecord) : []
  } catch {
    return []
  }
}

const sameShare = (a: SharedTransactionRecord, b: SharedTransactionRecord) =>
  a.txHash.toLowerCase() === b.txHash.toLowerCase() &&
  a.viewer.toLowerCase() === b.viewer.toLowerCase()

/** Adds `record`, replacing an earlier share of the same tx with the same viewer. Newest first, capped. */
export const mergeSharedTransactions = (
  existing: readonly SharedTransactionRecord[],
  record: SharedTransactionRecord,
  limit = SHARED_TRANSACTIONS_LIMIT,
): SharedTransactionRecord[] =>
  [record, ...existing.filter((entry) => !sameShare(entry, record))]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, Math.max(0, limit))

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

const listeners = new Set<() => void>()
let version = 0
const notify = () => {
  version++
  for (const listener of listeners) listener()
}

export const loadSharedTransactions = (
  chainId: number,
  account: string,
): SharedTransactionRecord[] => {
  try {
    return parseSharedTransactions(
      storage()?.getItem(sharedTransactionsKey(chainId, account)),
    )
  } catch {
    return []
  }
}

/** Persists a share; returns the updated list. Without storage (SSR, blocked) it only lasts for this call. */
export const recordSharedTransaction = (
  chainId: number,
  account: string,
  record: SharedTransactionRecord,
): SharedTransactionRecord[] => {
  const merged = mergeSharedTransactions(
    loadSharedTransactions(chainId, account),
    pickRecord(record),
  )
  try {
    storage()?.setItem(
      sharedTransactionsKey(chainId, account),
      JSON.stringify(merged),
    )
  } catch {
    // Quota exceeded or storage blocked.
  }
  notify()
  return merged
}

export const clearSharedTransactions = (chainId: number, account: string) => {
  try {
    storage()?.removeItem(sharedTransactionsKey(chainId, account))
  } catch {
    // Nothing to clean up.
  }
  notify()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const EMPTY: SharedTransactionRecord[] = []
const cache = new Map<
  string,
  { version: number; list: SharedTransactionRecord[] }
>()

/** Live "Shared by you" list for `account` on `chainId` (empty while logged out or during SSR). */
export const useSharedTransactions = (
  chainId: number,
  account: string | undefined,
): SharedTransactionRecord[] =>
  useSyncExternalStore(
    subscribe,
    () => {
      if (!account) return EMPTY
      const key = sharedTransactionsKey(chainId, account)
      const cached = cache.get(key)
      if (cached && cached.version === version) return cached.list
      const list = loadSharedTransactions(chainId, account)
      cache.set(key, { version, list })
      return list
    },
    () => EMPTY,
  )
