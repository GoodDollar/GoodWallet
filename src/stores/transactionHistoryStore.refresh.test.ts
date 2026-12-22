import { beforeEach, describe, expect, it, vi } from "vitest"

const { getTransactionsMock } = vi.hoisted(() => ({
  getTransactionsMock: vi.fn(),
}))

vi.mock("@/chain/chains", () => ({
  getAvailableChainIds: () => [1],
}))

vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: () => ({
    family: "EVM",
    getTransactions: getTransactionsMock,
  }),
}))

import type { Addresses } from "@/login"

import { activityHistoryStore } from "./transactionHistoryStore"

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
