/**
 * Activity entries only this device knows about: Bubble private sends (the indexer does not return confidential
 * transfers, the amount is encrypted on-chain) and Shield / Unshield operations. Kept in `localStorage` per chain +
 * account so they survive a reload or a new login.
 *
 * Amounts are never written to storage: every persisted entry is private, so `serializeLocalActivity` stores an
 * empty `amount` (redacted) and keeps only non-sensitive metadata (chain, hash, timestamp, addresses, token, method,
 * direction, gas, private flag). The plaintext amount only lives in memory for the current page. After a reload,
 * Shield / Unshield amounts come back from the indexer (they are public on-chain); a private send's amount stays
 * hidden and the Activity tab shows it as such.
 */
import { type Tx, TxDirection } from "@/hooks/useLedger/types"

export const LOCAL_ACTIVITY_PREFIX = "activity:local:"
export const LOCAL_ACTIVITY_LIMIT = 200

/** Canonical `Tx.method` values for Bubble operations; the Activity tab translates them. */
export const SHIELDED_METHOD = "Shielded"
export const UNSHIELDED_METHOD = "Unshielded"
export const PRIVATE_SENT_METHOD = "PrivateSent"

/**
 * A shield or unshield. It is listed with the private entries, but its amount is public on-chain: only a private
 * transfer's amount is encrypted.
 */
export const isShieldOperation = (method: string | undefined): boolean =>
  method === SHIELDED_METHOD || method === UNSHIELDED_METHOD

/** What a persisted entry stores instead of its amount. */
export const REDACTED_AMOUNT = ""

export const localActivityKey = (chainId: number, account: string) =>
  `${LOCAL_ACTIVITY_PREFIX}${chainId}:${account.toLowerCase()}`

/** The wallet whose history the entry belongs to: the sender of outgoing entries, the receiver of incoming ones. */
export const localActivityOwner = (
  tx: Pick<Tx, "from" | "to" | "txDirection">,
) => (tx.txDirection === TxDirection.INCOMING ? tx.to : tx.from)

const isTx = (value: unknown): value is Tx => {
  if (!value || typeof value !== "object") return false
  const tx = value as Record<string, unknown>
  return (
    typeof tx.chainId === "number" &&
    typeof tx.hash === "string" &&
    tx.hash.length > 0 &&
    typeof tx.amount === "string" &&
    typeof tx.timestamp === "number" &&
    typeof tx.from === "string" &&
    typeof tx.to === "string" &&
    typeof tx.tokenAddress === "string" &&
    (tx.txDirection === TxDirection.INCOMING ||
      tx.txDirection === TxDirection.OUTGOING)
  )
}

/**
 * Keeps only the known, non-sensitive `Tx` fields, so nothing unexpected is ever written to storage. The amount is
 * always redacted: entries kept here are private (a private send or a shield operation).
 */
const pickTx = (tx: Tx): Tx => ({
  chainId: tx.chainId,
  hash: tx.hash,
  amount: REDACTED_AMOUNT,
  timestamp: tx.timestamp,
  from: tx.from,
  to: tx.to,
  ...(tx.gas !== undefined && { gas: tx.gas }),
  tokenAddress: tx.tokenAddress,
  ...(tx.method !== undefined && { method: tx.method }),
  txDirection: tx.txDirection,
  ...(tx.isPrivate && { isPrivate: true }),
})

/** Parses a stored list; corrupt data or invalid entries are dropped instead of throwing. */
export const parseLocalActivity = (raw: string | null | undefined): Tx[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter(isTx).map(pickTx) : []
  } catch {
    return []
  }
}

/** The storage form of `txs`: known fields only, amounts redacted. */
export const serializeLocalActivity = (txs: readonly Tx[]) =>
  JSON.stringify(txs.map(pickTx))

/**
 * Merges `incoming` into `existing`, de-duplicated by hash (case-insensitive). On a duplicate the incoming entry
 * wins, but a private flag is never lost. Newest first, capped to `limit` entries.
 */
export const mergeLocalActivity = (
  existing: readonly Tx[],
  incoming: readonly Tx[],
  limit = LOCAL_ACTIVITY_LIMIT,
): Tx[] => {
  const byHash = new Map<string, Tx>()
  for (const tx of [...existing, ...incoming]) {
    const key = tx.hash.toLowerCase()
    const previous = byHash.get(key)
    byHash.set(
      key,
      previous?.isPrivate && !tx.isPrivate ? { ...tx, isPrivate: true } : tx,
    )
  }
  return Array.from(byHash.values())
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, Math.max(0, limit))
}

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

/** The stored entries of `account` on `chainId` (amounts redacted). */
export const loadLocalActivity = (chainId: number, account: string): Tx[] => {
  try {
    return parseLocalActivity(
      storage()?.getItem(localActivityKey(chainId, account)),
    ).filter((tx) => tx.chainId === chainId)
  } catch {
    return []
  }
}

/** Persists `tx` (amount redacted) under its owner's key. No-op without storage (SSR, tests, blocked storage). */
export const saveLocalActivity = (tx: Tx) => {
  const owner = localActivityOwner(tx)
  const store = storage()
  if (!owner || !store) return
  const key = localActivityKey(tx.chainId, owner)
  try {
    const merged = mergeLocalActivity(parseLocalActivity(store.getItem(key)), [
      tx,
    ])
    store.setItem(key, serializeLocalActivity(merged))
  } catch {
    // Quota exceeded or storage blocked: the entry lasts for this page only.
  }
}

/**
 * Removes the entry with `tx`'s hash from its owner's stored list: for an entry recorded at broadcast whose
 * transaction turned out not to have happened (replaced, reverted, moved nothing). No-op without storage.
 */
export const removeLocalActivity = (
  tx: Pick<Tx, "chainId" | "hash" | "from" | "to" | "txDirection">,
) => {
  const owner = localActivityOwner(tx)
  const store = storage()
  if (!owner || !store) return
  const key = localActivityKey(tx.chainId, owner)
  try {
    const existing = parseLocalActivity(store.getItem(key))
    const needle = tx.hash.toLowerCase()
    const kept = existing.filter((entry) => entry.hash.toLowerCase() !== needle)
    if (kept.length === existing.length) return
    if (kept.length) store.setItem(key, serializeLocalActivity(kept))
    else store.removeItem(key)
  } catch {
    // Storage blocked: nothing was readable, so there is nothing to remove.
  }
}
