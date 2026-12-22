import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  clearBubbleKeys,
  createSessionKeyStore,
  getBubbleKeyEpoch,
  getBubbleKeysVersion,
  subscribeBubbleKeys,
} from "./keyStore"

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

const ENV = "proxy.bubble.sodalabs.xyz"
const ADDR = "0xAbCdEf0000000000000000000000000000000001"
const KEY_A = "00112233445566778899aabbccddeeff"
const KEY_B = "ffeeddccbbaa99887766554433221100"

let session: MemoryStorage
let local: MemoryStorage

beforeEach(() => {
  session = new MemoryStorage()
  local = new MemoryStorage()
  vi.stubGlobal("sessionStorage", session)
  vi.stubGlobal("localStorage", local)
  clearBubbleKeys()
})

afterEach(() => {
  clearBubbleKeys()
  vi.unstubAllGlobals()
})

describe("createSessionKeyStore", () => {
  it("stores in sessionStorage, never in localStorage", () => {
    const store = createSessionKeyStore(ENV)
    const localSet = vi.spyOn(local, "setItem")
    store.set(42220, ADDR, KEY_A)
    expect(store.get(42220, ADDR)).toBe(KEY_A)
    expect(session.length).toBe(1)
    expect(
      session.getItem(`bubble:aesKey:${ENV}:42220:${ADDR.toLowerCase()}`),
    ).toBe(KEY_A)
    expect(local.length).toBe(0)
    expect(localSet).not.toHaveBeenCalled()
  })

  it("keys per environment + chain + address (address case-insensitive)", () => {
    const store = createSessionKeyStore(ENV)
    store.set(42220, ADDR, KEY_A)
    expect(store.get(42220, ADDR.toLowerCase())).toBe(KEY_A)
    expect(store.get(42220, ADDR.toUpperCase().replace("0X", "0x"))).toBe(KEY_A)
    expect(store.get(1, ADDR)).toBeNull()
    expect(
      store.get(42220, "0x0000000000000000000000000000000000000002"),
    ).toBeNull()
    expect(createSessionKeyStore("other.env").get(42220, ADDR)).toBeNull()

    store.set(1, ADDR, KEY_B)
    expect(store.get(1, ADDR)).toBe(KEY_B)
    expect(store.get(42220, ADDR)).toBe(KEY_A)
  })

  it("rehydrates from sessionStorage (e.g. after a reload)", () => {
    session.setItem(`bubble:aesKey:${ENV}:42220:${ADDR.toLowerCase()}`, KEY_B)
    expect(createSessionKeyStore(ENV).get(42220, ADDR)).toBe(KEY_B)
  })

  it("remove deletes from memory and sessionStorage only for that account", () => {
    const store = createSessionKeyStore(ENV)
    store.set(42220, ADDR, KEY_A)
    store.set(1, ADDR, KEY_B)
    store.remove(42220, ADDR)
    expect(store.get(42220, ADDR)).toBeNull()
    expect(store.get(1, ADDR)).toBe(KEY_B)
    expect(session.length).toBe(1)
  })

  it("works in memory when sessionStorage is unavailable", () => {
    vi.stubGlobal("sessionStorage", undefined)
    const store = createSessionKeyStore(ENV)
    store.set(42220, ADDR, KEY_A)
    expect(store.get(42220, ADDR)).toBe(KEY_A)
    expect(local.length).toBe(0)
    store.remove(42220, ADDR)
    expect(store.get(42220, ADDR)).toBeNull()
  })

  it("survives a storage that throws", () => {
    const throwing = new MemoryStorage()
    vi.spyOn(throwing, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded")
    })
    vi.spyOn(throwing, "getItem").mockImplementation(() => {
      throw new Error("SecurityError")
    })
    vi.stubGlobal("sessionStorage", throwing)
    const store = createSessionKeyStore(ENV)
    expect(() => store.set(42220, ADDR, KEY_A)).not.toThrow()
    expect(store.get(42220, ADDR)).toBe(KEY_A)
    expect(createSessionKeyStore(ENV).get(1, ADDR)).toBeNull()
  })
})

describe("clearBubbleKeys", () => {
  it("removes every Bubble key and leaves unrelated session entries", () => {
    const store = createSessionKeyStore(ENV)
    store.set(42220, ADDR, KEY_A)
    store.set(1, ADDR, KEY_B)
    session.setItem("unrelated", "keep")
    clearBubbleKeys()
    expect(store.get(42220, ADDR)).toBeNull()
    expect(store.get(1, ADDR)).toBeNull()
    expect(session.length).toBe(1)
    expect(session.getItem("unrelated")).toBe("keep")
  })
})

describe("subscription", () => {
  it("notifies and bumps the version on set/remove/clear", () => {
    const store = createSessionKeyStore(ENV)
    const listener = vi.fn()
    const unsubscribe = subscribeBubbleKeys(listener)
    const v0 = getBubbleKeysVersion()
    store.set(42220, ADDR, KEY_A)
    store.remove(42220, ADDR)
    clearBubbleKeys()
    expect(listener).toHaveBeenCalledTimes(3)
    expect(getBubbleKeysVersion()).toBe(v0 + 3)
    unsubscribe()
    store.set(42220, ADDR, KEY_A)
    expect(listener).toHaveBeenCalledTimes(3)
  })
})

describe("getBubbleKeyEpoch", () => {
  it("changes when a key is removed or all keys are cleared, never when one is stored", () => {
    const store = createSessionKeyStore(ENV)
    const e0 = getBubbleKeyEpoch()
    store.set(42220, ADDR, KEY_A)
    store.get(42220, ADDR)
    expect(getBubbleKeyEpoch()).toBe(e0)

    store.remove(42220, ADDR)
    const e1 = getBubbleKeyEpoch()
    expect(e1).not.toBe(e0)

    // Logout with nothing stored still counts: an unlock in flight has not stored its key yet.
    clearBubbleKeys()
    expect(getBubbleKeyEpoch()).not.toBe(e1)
  })
})
