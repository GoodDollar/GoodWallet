import type { Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type * as PendingUnwrapsModule from "./pendingUnwraps"
import type { PendingUnwrap } from "./pendingUnwraps"

/** One `localStorage` shared by every "tab"; each tab is a fresh import of the module with its own cache. */
class MemoryStorage implements Storage {
  #map = new Map<string, string>()
  get length() {
    return this.#map.size
  }
  clear() {
    this.#map.clear()
  }
  getItem(key: string) {
    return this.#map.has(key) ? (this.#map.get(key) as string) : null
  }
  key(index: number) {
    return Array.from(this.#map.keys())[index] ?? null
  }
  removeItem(key: string) {
    this.#map.delete(key)
  }
  setItem(key: string, value: string) {
    this.#map.set(key, String(value))
  }
}

const CHAIN = 42220
const ACCOUNT = "0xAbCdEf0000000000000000000000000000000001"
const KEY = `bubble:pendingUnwraps:${CHAIN}:${ACCOUNT.toLowerCase()}`

const entry = (n: number): PendingUnwrap & { unwrapRequestId: Hex } => ({
  confidential: "0x9b58A8555F347E1815ad1Baebf7F7b45a27d9bc6",
  unwrapRequestId: `0x${n.toString(16).padStart(64, "0")}` as Hex,
  hash: `0x${(n + 100).toString(16).padStart(64, "0")}` as Hex,
  createdAt: 1_700_000_000_000 + n,
})

let storage: MemoryStorage
let window: EventTarget

/** A separate tab: its own module instance (and cache) and its own window, over the shared storage. */
const openTab = async () => {
  window = new EventTarget()
  vi.stubGlobal("window", window)
  vi.resetModules()
  const tab: typeof PendingUnwrapsModule = await import("./pendingUnwraps")
  return { ...tab, window }
}

/** What the browser does in every other tab after a `localStorage` write. */
const storageEvent = (target: EventTarget, key: string | null) =>
  target.dispatchEvent(Object.assign(new Event("storage"), { key }))

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal("localStorage", storage)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("pendingUnwraps", () => {
  it("adds and removes entries, persisting them per chain and account", async () => {
    const tab = await openTab()
    tab.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    tab.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([entry(1)])
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([entry(1)])

    tab.removePendingUnwrap(CHAIN, ACCOUNT, entry(1).unwrapRequestId)
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])
    expect(storage.getItem(KEY)).toBeNull()
  })

  it("upgrades a provisional entry (hash only) in place, and removes one by its hash", async () => {
    const tab = await openTab()
    const { unwrapRequestId: _, ...provisional } = entry(1)
    tab.addPendingUnwrap(CHAIN, ACCOUNT, provisional)
    tab.addPendingUnwrap(CHAIN, ACCOUNT, provisional)
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([provisional])

    tab.addPendingUnwrap(CHAIN, ACCOUNT, entry(1), provisional.hash)
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([entry(1)])

    tab.addPendingUnwrap(CHAIN, ACCOUNT, provisional)
    tab.removePendingUnwrap(CHAIN, ACCOUNT, tab.pendingUnwrapId(provisional))
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([entry(1)])
  })

  it("never overwrites an entry another tab added after this tab cached the list", async () => {
    const a = await openTab()
    const b = await openTab()
    a.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    // Both tabs have the list cached now.
    expect(b.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([entry(1)])

    a.addPendingUnwrap(CHAIN, ACCOUNT, entry(2))
    b.addPendingUnwrap(CHAIN, ACCOUNT, entry(3))
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([
      entry(1),
      entry(2),
      entry(3),
    ])

    a.removePendingUnwrap(CHAIN, ACCOUNT, entry(3).unwrapRequestId)
    b.removePendingUnwrap(CHAIN, ACCOUNT, entry(1).unwrapRequestId)
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([entry(2)])
  })

  it("re-reads and notifies subscribers when another tab changes the list", async () => {
    const a = await openTab()
    const b = await openTab()
    expect(b.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])
    const listener = vi.fn()
    const unsubscribe = b.subscribePendingUnwraps(listener)

    a.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    // Without the event, b still serves its cached snapshot.
    expect(b.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])

    storageEvent(b.window, KEY)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(b.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([entry(1)])

    storageEvent(b.window, "unrelated")
    expect(listener).toHaveBeenCalledTimes(1)

    // `localStorage.clear()` elsewhere reports a null key.
    storage.clear()
    storageEvent(b.window, null)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(b.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])
    unsubscribe()
  })

  it("keeps the same snapshot until the list changes", async () => {
    const tab = await openTab()
    tab.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    const first = tab.readPendingUnwraps(CHAIN, ACCOUNT)
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toBe(first)
  })

  it("treats unparsable storage as empty", async () => {
    storage.setItem(KEY, "{not json")
    const tab = await openTab()
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])
    tab.addPendingUnwrap(CHAIN, ACCOUNT, entry(1))
    expect(JSON.parse(storage.getItem(KEY) ?? "")).toEqual([entry(1)])
  })

  it("drops malformed entries and keeps the valid ones", async () => {
    storage.setItem(
      KEY,
      JSON.stringify([
        entry(1),
        null,
        "0x1234",
        { ...entry(2), createdAt: "yesterday" },
        { confidential: entry(3).confidential, hash: entry(3).hash },
        entry(4),
      ]),
    )
    const tab = await openTab()
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([entry(1), entry(4)])
  })

  it("treats a non-array value as empty", async () => {
    storage.setItem(KEY, JSON.stringify({ entries: [entry(1)] }))
    const tab = await openTab()
    expect(tab.readPendingUnwraps(CHAIN, ACCOUNT)).toEqual([])
  })
})
