import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { getTransactionsMock, flag } = vi.hoisted(() => ({
  getTransactionsMock: vi.fn(),
  // Bubble privacy is off by default (CI never sets the flag): turned on per test through the getter below.
  flag: { enabled: false },
}))

vi.mock("@/lib/soda/flags", () => ({
  get BUBBLE_PRIVACY_ENABLED() {
    return flag.enabled
  },
}))

vi.mock("@/chain/chains", () => ({
  AVAILABLE_CHAINS_IDS: [1],
}))

vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: () => ({
    family: "EVM",
    getTransactions: getTransactionsMock,
  }),
}))

import { type Tx, TxDirection } from "@/hooks/useLedger/types"
import type { Addresses } from "@/login"

import {
  loadLocalActivity,
  localActivityKey,
  PRIVATE_SENT_METHOD,
} from "./localActivity"
import {
  activityHistoryStore,
  resetActivityHistory,
} from "./transactionHistoryStore"

const addresses = new Map([["EVM", "0x123"]]) as unknown as Addresses

describe("activityHistoryStore.refreshHistory", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
    getTransactionsMock.mockReset().mockResolvedValue([])
  })

  it("throttles normal refreshHistory calls to 10 minutes, but force=true bypasses the throttle", async () => {
    // Advance time past initial 0 timestamp
    vi.advanceTimersByTime(11 * 60 * 1000)

    await activityHistoryStore.refreshHistory(addresses)
    expect(getTransactionsMock).toHaveBeenCalledTimes(1)

    // Non-forced call within 10 minutes is skipped
    vi.advanceTimersByTime(60 * 1000)
    await activityHistoryStore.refreshHistory(addresses)
    expect(getTransactionsMock).toHaveBeenCalledTimes(1)

    // Forced call within 10 minutes runs immediately
    await activityHistoryStore.refreshHistory(addresses, true)
    expect(getTransactionsMock).toHaveBeenCalledTimes(2)
  })

  it("ignores superseded in-flight refresh results when a forced refresh starts concurrently", async () => {
    let resolveStale!: (value: unknown[]) => void
    const stalePromise = new Promise<unknown[]>((resolve) => {
      resolveStale = resolve
    })

    getTransactionsMock
      .mockReturnValueOnce(stalePromise)
      .mockResolvedValueOnce([{ hash: "tx-fresh", timestamp: 200 }])

    const oldRefresh = activityHistoryStore.refreshHistory(addresses, true)
    const forcedRefresh = activityHistoryStore.refreshHistory(addresses, true)
    await forcedRefresh

    resolveStale([{ hash: "tx-stale", timestamp: 100 }])
    await oldRefresh

    expect(activityHistoryStore.perChain.get(1)?.map((tx) => tx.hash)).toEqual([
      "tx-fresh",
    ])
    expect(activityHistoryStore.isLoading).toBe(false)
  })
})

describe("resetActivityHistory", () => {
  const accountA = new Map([["EVM", "0xaaa"]]) as unknown as Addresses
  const accountB = new Map([["EVM", "0xbbb"]]) as unknown as Addresses
  const tx = (hash: string, timestamp: number) =>
    ({ hash, chainId: 1, timestamp }) as unknown as Tx

  beforeEach(() => {
    getTransactionsMock.mockReset().mockResolvedValue([])
  })

  it("clears account A's local and indexed rows so account B never sees them", async () => {
    getTransactionsMock.mockResolvedValueOnce([tx("a-indexed", 100)])
    await activityHistoryStore.refreshHistory(accountA, true)
    activityHistoryStore.addPropagatingTx(tx("a-local", 200))
    expect(activityHistoryStore.perChain.get(1)?.map((t) => t.hash)).toEqual([
      "a-local",
      "a-indexed",
    ])

    resetActivityHistory()
    expect(activityHistoryStore.perChain.size).toBe(0)

    // Not forced: the reset also lifts the refresh throttle for the next account.
    getTransactionsMock.mockResolvedValueOnce([tx("b-indexed", 300)])
    await activityHistoryStore.refreshHistory(accountB)
    expect(activityHistoryStore.perChain.get(1)?.map((t) => t.hash)).toEqual([
      "b-indexed",
    ])
  })

  it("discards a refresh for account A that resolves after the reset", async () => {
    let resolveA!: (value: unknown[]) => void
    getTransactionsMock.mockReturnValueOnce(
      new Promise<unknown[]>((resolve) => {
        resolveA = resolve
      }),
    )
    const refreshA = activityHistoryStore.refreshHistory(accountA, true)
    resetActivityHistory()
    expect(activityHistoryStore.isLoading).toBe(false)

    resolveA([tx("a-late", 100)])
    await refreshA
    expect(activityHistoryStore.perChain.size).toBe(0)
    expect(activityHistoryStore.isLoading).toBe(false)
  })
})

describe("activityHistoryStore.removePropagatingTx", () => {
  // The store is chain-agnostic; this is the one chain the mocked chain list refreshes.
  const CHAIN_ID = 1
  const ME = "0x00000000000000000000000000000000000000a1"
  const myAddresses = new Map([["EVM", ME]]) as unknown as Addresses

  const privateSend = (hash: string, overrides: Partial<Tx> = {}): Tx => ({
    chainId: CHAIN_ID,
    hash,
    amount: "12.5",
    timestamp: 100,
    from: ME,
    to: "0x00000000000000000000000000000000000000b2",
    tokenAddress: "0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a",
    method: PRIVATE_SENT_METHOD,
    txDirection: TxDirection.OUTGOING,
    isPrivate: true,
    ...overrides,
  })
  const hashes = () =>
    activityHistoryStore.perChain.get(CHAIN_ID)?.map((tx) => tx.hash) ?? []

  let items: Map<string, string>

  beforeEach(() => {
    flag.enabled = true
    items = new Map()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    })
    getTransactionsMock.mockReset().mockResolvedValue([])
    activityHistoryStore.perChain.clear()
  })

  afterEach(() => {
    for (const hash of hashes()) {
      activityHistoryStore.removePropagatingTx(privateSend(hash))
    }
    flag.enabled = false
    vi.unstubAllGlobals()
  })

  it("drops the row that was recorded for the hash and keeps the others", () => {
    activityHistoryStore.addPropagatingTx(privateSend("0xAAA"))
    activityHistoryStore.addPropagatingTx(
      privateSend("0xbbb", { timestamp: 200 }),
    )
    expect(hashes()).toEqual(["0xbbb", "0xAAA"])

    activityHistoryStore.removePropagatingTx(privateSend("0xaaa"))

    expect(hashes()).toEqual(["0xbbb"])
  })

  it("removes it from this device's stored private activity too", () => {
    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))
    expect(loadLocalActivity(CHAIN_ID, ME).map((entry) => entry.hash)).toEqual([
      "0xaaa",
    ])

    activityHistoryStore.removePropagatingTx(privateSend("0xaaa"))

    expect(loadLocalActivity(CHAIN_ID, ME)).toEqual([])
    expect(items.has(localActivityKey(CHAIN_ID, ME))).toBe(false)
  })

  it("does not come back on the next history refresh", async () => {
    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))
    activityHistoryStore.addPropagatingTx(
      privateSend("0xbbb", { timestamp: 200 }),
    )

    activityHistoryStore.removePropagatingTx(privateSend("0xaaa"))
    await activityHistoryStore.refreshHistory(myAddresses, true)

    expect(getTransactionsMock).toHaveBeenCalledWith(CHAIN_ID, ME)
    expect(hashes()).toEqual(["0xbbb"])
  })

  it("can be recorded again after it was removed", () => {
    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))
    activityHistoryStore.removePropagatingTx(privateSend("0xaaa"))

    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))

    expect(hashes()).toEqual(["0xaaa"])
  })

  it("is a no-op for a hash that was never recorded", () => {
    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))

    activityHistoryStore.removePropagatingTx(privateSend("0xmissing"))

    expect(hashes()).toEqual(["0xaaa"])
    expect(loadLocalActivity(CHAIN_ID, ME).map((entry) => entry.hash)).toEqual([
      "0xaaa",
    ])
  })

  it("with Bubble privacy off, drops the in-memory row and leaves storage alone", () => {
    flag.enabled = false
    items.set(localActivityKey(CHAIN_ID, ME), "untouched")
    activityHistoryStore.addPropagatingTx(privateSend("0xaaa"))

    activityHistoryStore.removePropagatingTx(privateSend("0xaaa"))

    expect(hashes()).toEqual([])
    expect(items.get(localActivityKey(CHAIN_ID, ME))).toBe("untouched")
  })
})
