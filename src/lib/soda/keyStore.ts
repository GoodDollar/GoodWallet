/**
 * Session-scoped store for Bubble AES user keys.
 *
 * Keys live in memory and in `sessionStorage` (cleared when the tab closes), never in `localStorage`. They are keyed
 * by Bubble environment + chainId + account. Losing a key is harmless: the account re-derives the same key from the
 * Bubble proxy with one signature ("Unlock private balance").
 */

const PREFIX = "bubble:aesKey:"

const storageKey = (environment: string, chainId: number, address: string) =>
  `${PREFIX}${environment}:${chainId}:${address.toLowerCase()}`

const safeSessionStorage = (): Storage | null => {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage
  } catch {
    return null
  }
}

const memory = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0
/** Counts removals only (unlike `version`, which `set` bumps too): lets an in-flight unlock see it was cancelled. */
let clearEpoch = 0

const notify = () => {
  version++
  for (const listener of listeners) listener()
}

export type UserKeyStore = {
  get(chainId: number, address: string): string | null
  set(chainId: number, address: string, aesKeyHex: string): void
  remove(chainId: number, address: string): void
}

export const createSessionKeyStore = (environment: string): UserKeyStore => ({
  get(chainId, address) {
    const key = storageKey(environment, chainId, address)
    const cached = memory.get(key)
    if (cached) return cached
    try {
      const stored = safeSessionStorage()?.getItem(key) ?? null
      if (stored) memory.set(key, stored)
      return stored
    } catch {
      return null
    }
  },
  set(chainId, address, aesKeyHex) {
    const key = storageKey(environment, chainId, address)
    memory.set(key, aesKeyHex)
    try {
      safeSessionStorage()?.setItem(key, aesKeyHex)
    } catch {
      // Storage can be blocked; the key then lasts for this page only.
    }
    notify()
  },
  remove(chainId, address) {
    const key = storageKey(environment, chainId, address)
    memory.delete(key)
    try {
      safeSessionStorage()?.removeItem(key)
    } catch {
      // Nothing to clean up.
    }
    clearEpoch++
    notify()
  },
})

/** Forgets every Bubble key (memory + sessionStorage). Called on logout. */
export const clearBubbleKeys = () => {
  memory.clear()
  const storage = safeSessionStorage()
  if (storage) {
    try {
      const keys: string[] = []
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index)
        if (key?.startsWith(PREFIX)) keys.push(key)
      }
      for (const key of keys) storage.removeItem(key)
    } catch {
      // Ignore blocked storage.
    }
  }
  clearEpoch++
  notify()
}

/** For `useSyncExternalStore`: re-render when a key is added or removed. */
export const subscribeBubbleKeys = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getBubbleKeysVersion = () => version

/**
 * Changes every time a key is removed or all keys are cleared (logout). An unlock reads it before its first await
 * and again before storing the key: a different value means the keys were cleared meanwhile and the key it fetched
 * must not be stored.
 */
export const getBubbleKeyEpoch = () => clearEpoch
