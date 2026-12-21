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
  unwrapRequestId: Hex
  /** Hash of the `unwrap` transaction. */
  hash: Hex
  createdAt: number
}

const PREFIX = "bubble:pendingUnwraps:"
const EMPTY: readonly PendingUnwrap[] = Object.freeze([])

const storageKey = (chainId: number, account: string) =>
  `${PREFIX}${chainId}:${account.toLowerCase()}`

const listeners = new Set<() => void>()
const cache = new Map<string, readonly PendingUnwrap[]>()

const read = (key: string): readonly PendingUnwrap[] => {
  const cached = cache.get(key)
  if (cached) return cached
  let value: readonly PendingUnwrap[] = EMPTY
  try {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) value = parsed as PendingUnwrap[]
    }
  } catch {
    // Corrupt or blocked storage: treat as empty.
  }
  cache.set(key, value)
  return value
}

const write = (key: string, value: readonly PendingUnwrap[]) => {
  cache.set(key, value)
  try {
    if (value.length) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {
    // Storage blocked: the list lasts for this page only.
  }
  for (const listener of listeners) listener()
}

export const addPendingUnwrap = (
  chainId: number,
  account: string,
  entry: PendingUnwrap,
) => {
  const key = storageKey(chainId, account)
  const current = read(key)
  if (current.some((p) => p.unwrapRequestId === entry.unwrapRequestId)) return
  write(key, [...current, entry])
}

export const removePendingUnwrap = (
  chainId: number,
  account: string,
  unwrapRequestId: Hex,
) => {
  const key = storageKey(chainId, account)
  write(
    key,
    read(key).filter((p) => p.unwrapRequestId !== unwrapRequestId),
  )
}

const subscribe = (listener: () => void) => {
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
    () => (account ? read(storageKey(chainId, account)) : EMPTY),
    [chainId, account],
  )
  const all = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY)
  return confidential
    ? all.filter(
        (p) => p.confidential.toLowerCase() === confidential.toLowerCase(),
      )
    : all
}
