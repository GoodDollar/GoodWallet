"use client"

/**
 * Unshield requests whose payout was parked (`UnwrapParked`) and not claimed yet, or that had not settled when we
 * stopped waiting. Kept in `localStorage` per chain + account so the user can claim them later with
 * `claimUnwrapped`. The ids are public on-chain data, so persisting them leaks nothing.
 */
import { useCallback, useSyncExternalStore } from "react"
import type { Hex } from "viem"

export type PendingUnwrap = {
  /** ERC-7984 wrapper the unwrap was requested on. */
  confidential: string
  /**
   * Absent on a provisional record: the `unwrap` transaction was broadcast but its receipt (which carries the id) was
   * not seen yet. `resolvePendingUnwrap` in ./unshieldRecovery fills it in from the receipt.
   */
  unwrapRequestId?: Hex
  /** Hash of the `unwrap` transaction. */
  hash: Hex
  createdAt: number
}

/** What identifies a record in its list: the request id, or the transaction hash while the id is not known yet. */
export const pendingUnwrapId = (
  entry: Pick<PendingUnwrap, "hash" | "unwrapRequestId">,
): Hex => entry.unwrapRequestId ?? entry.hash

const PREFIX = "bubble:pendingUnwraps:"
const EMPTY: readonly PendingUnwrap[] = Object.freeze([])

const storageKey = (chainId: number, account: string) =>
  `${PREFIX}${chainId}:${account.toLowerCase()}`

const listeners = new Set<() => void>()
const cache = new Map<string, readonly PendingUnwrap[]>()

const isPendingUnwrap = (value: unknown): value is PendingUnwrap => {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.confidential === "string" &&
    (entry.unwrapRequestId === undefined ||
      typeof entry.unwrapRequestId === "string") &&
    typeof entry.hash === "string" &&
    typeof entry.createdAt === "number"
  )
}

const read = (key: string): readonly PendingUnwrap[] => {
  const cached = cache.get(key)
  if (cached) return cached
  let value: readonly PendingUnwrap[] = EMPTY
  try {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      // Drop malformed entries (hand-edited or older formats) instead of trusting the cast.
      if (Array.isArray(parsed)) value = parsed.filter(isPendingUnwrap)
    }
  } catch {
    // Corrupt or blocked storage: treat as empty.
  }
  cache.set(key, value)
  return value
}

/** Reads `key` from storage, not the cache: another tab may have written it since. */
const readFresh = (key: string) => {
  cache.delete(key)
  return read(key)
}

const notify = () => {
  for (const listener of listeners) listener()
}

const write = (key: string, value: readonly PendingUnwrap[]) => {
  cache.set(key, value)
  try {
    if (value.length) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {
    // Storage blocked: the list lasts for this page only.
  }
  notify()
}

// Another tab changed a list: drop the cached copy so the next read sees it.
if (typeof window !== "undefined") {
  window.addEventListener("storage", ({ key }) => {
    if (key === null) cache.clear()
    else if (key.startsWith(PREFIX)) cache.delete(key)
    else return
    notify()
  })
}

/**
 * Saves `entry` unless a record with the same id exists. `replaces` (the id of a provisional record, i.e. its
 * hash) is removed in the same write, so upgrading a provisional record never leaves both.
 */
export const addPendingUnwrap = (
  chainId: number,
  account: string,
  entry: PendingUnwrap,
  replaces?: Hex,
) => {
  const key = storageKey(chainId, account)
  const current = readFresh(key)
  const kept = replaces
    ? current.filter((p) => pendingUnwrapId(p) !== replaces)
    : current
  const id = pendingUnwrapId(entry)
  const next = kept.some((p) => pendingUnwrapId(p) === id)
    ? kept
    : [...kept, entry]
  if (next !== current) write(key, next)
}

/** Removes the record whose `pendingUnwrapId` is `id`. */
export const removePendingUnwrap = (
  chainId: number,
  account: string,
  id: Hex,
) => {
  const key = storageKey(chainId, account)
  write(
    key,
    readFresh(key).filter((p) => pendingUnwrapId(p) !== id),
  )
}

/** Pending unwraps of `account` on `chainId`; the same array until the list changes (a `useSyncExternalStore` snapshot). */
export const readPendingUnwraps = (chainId: number, account: string) =>
  read(storageKey(chainId, account))

/** Calls `listener` whenever a pending-unwrap list changes, in this tab or another. Returns the unsubscribe. */
export const subscribePendingUnwraps = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Pending unwraps of `account` on `chainId`, optionally only those of one wrapper contract. */
export const usePendingUnwraps = (
  chainId: number,
  account: string | undefined,
  confidential?: string,
): readonly PendingUnwrap[] => {
  const getSnapshot = useCallback(
    () => (account ? readPendingUnwraps(chainId, account) : EMPTY),
    [chainId, account],
  )
  const all = useSyncExternalStore(
    subscribePendingUnwraps,
    getSnapshot,
    () => EMPTY,
  )
  return confidential
    ? all.filter(
        (p) => p.confidential.toLowerCase() === confidential.toLowerCase(),
      )
    : all
}
