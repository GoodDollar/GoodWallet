import { type State, unstable_serialize } from "swr"
import { cache } from "swr/_internal"
import { describe, expect, it, vi } from "vitest"

// The hooks' dependencies reach the chain config and session; only the cache refresh is under test.
vi.mock("@/login", () => ({ useSessionContext: () => ({}) }))
vi.mock("./client", () => ({ getSodaClient: vi.fn() }))
vi.mock("./unlock", () => ({ unlockBubbleClient: vi.fn() }))

import type { SodaTokenBalance } from "./balances"
import { refreshSodaBalances } from "./useSodaBalances"

describe("refreshSodaBalances", () => {
  it("keeps the cached balances while they are revalidated", async () => {
    const balances = new Map<string, SodaTokenBalance>()
    const key = ["sodaBalances", 42220, "0xabc", true, 1]
    // What `useSWR` leaves in the default cache for a loaded key (`_k` is the key the filter is matched against).
    cache.set(unstable_serialize(key), { data: balances, _k: key } as State)

    await refreshSodaBalances()

    expect(cache.get(unstable_serialize(key))?.data).toBe(balances)
  })
})
