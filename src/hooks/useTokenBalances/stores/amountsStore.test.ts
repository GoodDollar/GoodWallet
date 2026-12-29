import { FixedNumber } from "ethers"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ChainFamily } from "@/chain/types"
import type { Addresses } from "@/login/types"
import type { Tokens } from "@/tokens/types"

const getAmounts = vi.hoisted(() => vi.fn())
vi.mock("@/chain/provider/provider", () => ({
  getChainProviderForFamily: () => ({ isValidAddress: () => true }),
  getChainProvider: (chainId: number) => ({
    family: chainId === 20000000000001 ? "BTC" : "EVM",
    getAmounts,
  }),
}))
vi.mock("@/login/context/SessionContext/storage", async () => {
  const { proxy } = await import("valtio")
  return {
    sessionState: proxy({ addresses: undefined as Addresses | undefined }),
  }
})
vi.mock("./tokensStore", async () => {
  const { proxy } = await import("valtio")
  return { tokensStore: proxy({ tokens: undefined as Tokens | undefined }) }
})
vi.mock("./focusStore", () => ({ focusStore: { isWalletInFocus: false } }))
vi.mock("./inactivityStore", () => ({ inactivityStore: { isActive: false } }))
vi.mock("./pricesStore", async () => {
  const { proxy } = await import("valtio")
  return { pricesStore: proxy({ prices: undefined }) }
})

import { sessionState } from "@/login/context/SessionContext/storage"

import { NormalizedAddressMap } from "../NormalizedAddressMap"
import {
  amountsStore,
  refreshAmounts,
  type TokensOfChain,
} from "./amountsStore"
import { balancesStore } from "./balancesStore"
import { tokensStore } from "./tokensStore"

const TOKEN = "0x1111111111111111111111111111111111111111"
const tokens = new Map([
  [122, new Map()],
  [20000000000001, new Map()],
]) as unknown as Tokens
const addresses = (evm: string, btc: string): Addresses =>
  new Map([
    ["EVM", evm],
    ["BTC", btc],
  ])
const accountA = addresses("0xaaaa", "btc-a")
const accountB = addresses("0xbbbb", "btc-b")
const result = (n: number, family: ChainFamily = "EVM") =>
  new NormalizedAddressMap<string, FixedNumber>(family, [
    [TOKEN, FixedNumber.fromValue(n)],
  ])
const amount = (chain = 122) =>
  Number(amountsStore.amounts.get(chain)?.get(TOKEN)?.toString())

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((r, j) => {
    resolve = r
    reject = j
  })
  return { promise, resolve, reject }
}

afterEach(async () => {
  sessionState.addresses = undefined
  tokensStore.tokens = undefined
  await Promise.resolve()
  getAmounts.mockReset()
  vi.restoreAllMocks()
})

it("clears all wallet families on direct account change and ignores old failures/results", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  getAmounts.mockImplementation(async (chain: number) =>
    result(10, chain === 20000000000001 ? "BTC" : "EVM"),
  )
  tokensStore.tokens = tokens
  sessionState.addresses = accountA
  await vi.waitFor(() => expect(amountsStore.isValidating).toBe(false))
  await vi.waitFor(() => expect(balancesStore.balances.byChain.size).toBe(2))
  expect(amount()).toBe(10)
  expect(amountsStore.amounts.size).toBe(2)
  expect(balancesStore.balances.byChain.size).toBe(2)

  const late = deferred<ReturnType<typeof result>>()
  getAmounts.mockReturnValue(late.promise)
  const older = refreshAmounts(tokens, accountA, 122)
  const evmB = deferred<ReturnType<typeof result>>()
  const btcB = deferred<ReturnType<typeof result>>()
  getAmounts.mockImplementation((chain: number) =>
    chain === 122 ? evmB.promise : btcB.promise,
  )
  sessionState.addresses = accountB
  expect(amountsStore.amounts.size).toBe(0)
  expect(balancesStore.balances.byChain.size).toBe(0)
  expect(amountsStore.isLoading).toBe(true)
  expect(amountsStore.isValidating).toBe(true)

  // A stale React callback must not reinitialize A.
  await refreshAmounts(tokens, accountA, 122)
  late.resolve(result(99))
  await older
  expect(amountsStore.amounts.size).toBe(0)
  expect(amountsStore.isValidating).toBe(true)

  evmB.reject(new Error("B RPC unavailable"))
  btcB.resolve(result(20, "BTC"))
  await vi.waitFor(() => expect(amountsStore.isValidating).toBe(false))
  expect(amountsStore.amounts.has(122)).toBe(false)
  expect(amount(20000000000001)).toBe(20)
  expect(amountsStore.isLoading).toBe(false)
})

it("keeps same-wallet successful values on failure and ignores superseded chain requests", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  getAmounts.mockImplementation(async () => result(10))
  tokensStore.tokens = tokens
  sessionState.addresses = accountA
  await vi.waitFor(() => expect(amountsStore.isValidating).toBe(false))

  const older = deferred<ReturnType<typeof result>>()
  const newer = deferred<ReturnType<typeof result>>()
  getAmounts
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise)
  const first = refreshAmounts(tokens, accountA, 122)
  const second = refreshAmounts(tokens, accountA, 122)
  older.resolve(result(99))
  await first
  expect(amount()).toBe(10)
  expect(amountsStore.isValidating).toBe(true)
  newer.resolve(result(20))
  await second
  expect(amount()).toBe(20)
  expect(amountsStore.isValidating).toBe(false)

  getAmounts.mockRejectedValueOnce(new Error("same wallet transient failure"))
  await refreshAmounts(tokens, accountA, 122)
  expect(amount()).toBe(20)
  expect(amountsStore.isValidating).toBe(false)
})

const makeAddresses = (evmAddress: string): Addresses => {
  const map = new Map<"EVM", string>()
  map.set("EVM", evmAddress)
  return map
}

const makeTokens = (chainIds: number[]): Tokens => {
  const map = new Map<number, TokensOfChain>()
  for (const chainId of chainIds) {
    map.set(chainId, new Map() as unknown as TokensOfChain)
  }
  return map as unknown as Tokens
}

describe("amountsStore - late async response guard", () => {
  beforeEach(async () => {
    getAmounts.mockReset()
    sessionState.addresses = undefined
    tokensStore.tokens = undefined
    await refreshAmounts(undefined, undefined, "all")
    amountsStore.amounts.clear()
    amountsStore.isLoading = true
    amountsStore.isValidating = false
  })

  it("guards against late async responses from Account A overwriting Account B balances (all chains)", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const accountB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)
    const addressesB = makeAddresses(accountB)

    const amountsA = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("100.0"),
      ],
    ])
    const amountsB = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("200.0"),
      ],
    ])

    let resolveA: (val: unknown) => void = () => {}
    const delayedPromiseA = new Promise((resolve) => {
      resolveA = resolve
    })

    // Account A triggers refresh; its provider call hangs
    sessionState.addresses = addressesA
    getAmounts.mockImplementationOnce(() => delayedPromiseA)
    const refreshPromiseA = refreshAmounts(tokens, addressesA, "all")

    // Account B logs in and triggers refresh, resolving immediately
    sessionState.addresses = addressesB
    getAmounts.mockResolvedValueOnce(amountsB)
    await refreshAmounts(tokens, addressesB, "all")

    // Account B's balances are now present
    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)
    expect(amountsStore.isLoading).toBe(false)
    expect(amountsStore.isValidating).toBe(false)

    // Now Account A's delayed response finally resolves
    resolveA(amountsA)
    await refreshPromiseA

    // Account A's late response must NOT overwrite Account B's balances
    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)
    expect(amountsStore.amounts.get(42220)).not.toEqual(amountsA)
  })

  it("guards against late async responses for single chain refresh", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const accountB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)
    const addressesB = makeAddresses(accountB)

    const amountsA = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("100.0"),
      ],
    ])
    const amountsB = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("500.0"),
      ],
    ])

    let resolveA: (val: unknown) => void = () => {}
    const delayedPromiseA = new Promise((resolve) => {
      resolveA = resolve
    })

    sessionState.addresses = addressesA
    getAmounts.mockImplementationOnce(() => delayedPromiseA)
    const refreshPromiseA = refreshAmounts(tokens, addressesA, 42220)

    sessionState.addresses = addressesB
    getAmounts.mockResolvedValueOnce(amountsB)
    await refreshAmounts(tokens, addressesB, 42220)

    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)

    resolveA(amountsA)
    await refreshPromiseA

    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)
    expect(amountsStore.amounts.get(42220)).not.toEqual(amountsA)
  })

  it("allows concurrent refreshes on different chains to both land without dropping each other", async () => {
    const account = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const addresses = makeAddresses(account)
    sessionState.addresses = addresses
    const tokens = makeTokens([42220, 122])

    const amountsCelo = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("100.0"),
      ],
    ])
    const amountsFuse = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x2222222222222222222222222222222222222222",
        FixedNumber.fromString("200.0"),
      ],
    ])

    let resolveCelo!: (val: unknown) => void
    const delayedCelo = new Promise((resolve) => {
      resolveCelo = resolve
    })

    // Chain 42220 refresh starts and hangs
    getAmounts.mockImplementationOnce(() => delayedCelo)
    const refreshCelo = refreshAmounts(tokens, addresses, 42220)

    // Chain 122 refresh starts and finishes immediately
    getAmounts.mockResolvedValueOnce(amountsFuse)
    await refreshAmounts(tokens, addresses, 122)

    // Chain 122 should have landed
    expect(amountsStore.amounts.get(122)).toEqual(amountsFuse)

    // Now chain 42220 completes
    resolveCelo(amountsCelo)
    await refreshCelo

    // Both chains must be present; chain 42220 must not have been dropped by chain 122's refresh
    expect(amountsStore.amounts.get(42220)).toEqual(amountsCelo)
    expect(amountsStore.amounts.get(122)).toEqual(amountsFuse)
  })

  it("clears amounts when addresses are undefined", async () => {
    amountsStore.amounts.set(42220, new NormalizedAddressMap("EVM"))
    tokensStore.tokens = undefined
    await refreshAmounts(undefined, undefined, "all")
    expect(amountsStore.amounts.size).toBe(0)
    expect(amountsStore.isLoading).toBe(true)
  })

  it("ignores late single-chain mutate callbacks from Account A after switching to Account B (B7)", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const accountB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)
    const addressesB = makeAddresses(accountB)

    const amountsA = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("100.0"),
      ],
    ])
    const amountsB = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("200.0"),
      ],
    ])

    // Account A is active initially
    sessionState.addresses = addressesA
    await new Promise((r) => setTimeout(r, 10))
    getAmounts.mockResolvedValueOnce(amountsA)
    await refreshAmounts(tokens, addressesA, "all")
    expect(amountsStore.amounts.get(42220)).toEqual(amountsA)

    // User switches to Account B
    sessionState.addresses = addressesB
    await new Promise((r) => setTimeout(r, 10))
    getAmounts.mockResolvedValueOnce(amountsB)
    await refreshAmounts(tokens, addressesB, "all")
    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)

    // Account A's late mutate callback fires for chain 42220 with stale addressesA
    await refreshAmounts(tokens, addressesA, 42220)

    // Account B's balances must NOT be overwritten by Account A's late callback
    expect(amountsStore.amounts.get(42220)).toEqual(amountsB)
    expect(amountsStore.amounts.get(42220)).not.toEqual(amountsA)

    // Cleanup sessionState for subsequent tests
    sessionState.addresses = undefined
  })

  it("does not prematurely clear loading state when stale in-flight request resolves (B10)", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const accountB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)
    const addressesB = makeAddresses(accountB)

    let resolveA!: (val: unknown) => void
    const delayedA = new Promise((resolve) => {
      resolveA = resolve
    })
    let resolveB!: (val: unknown) => void
    const delayedB = new Promise((resolve) => {
      resolveB = resolve
    })

    // Account A starts refresh and hangs
    sessionState.addresses = addressesA
    getAmounts.mockImplementationOnce(() => delayedA)
    const refreshA = refreshAmounts(tokens, addressesA, "all")

    // Account B logs in while A is in flight; B's refresh also starts and hangs
    sessionState.addresses = addressesB
    getAmounts.mockImplementationOnce(() => delayedB)
    const refreshB = refreshAmounts(tokens, addressesB, "all")

    expect(amountsStore.isValidating).toBe(true)

    // Account A's stale fetch resolves
    resolveA(new NormalizedAddressMap<string, FixedNumber>("EVM"))
    await refreshA

    // Account B is still in flight, so isValidating must remain true
    expect(amountsStore.isValidating).toBe(true)

    // Account B resolves
    resolveB(new NormalizedAddressMap<string, FixedNumber>("EVM"))
    await refreshB

    expect(amountsStore.isValidating).toBe(false)
  })

  it("clears cached amounts on account change (B12)", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const accountB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)
    const addressesB = makeAddresses(accountB)

    const amountsA = new NormalizedAddressMap<string, FixedNumber>("EVM", [
      [
        "0x1111111111111111111111111111111111111111",
        FixedNumber.fromString("100.0"),
      ],
    ])

    sessionState.addresses = addressesA
    getAmounts.mockResolvedValueOnce(amountsA)
    await refreshAmounts(tokens, addressesA, "all")
    expect(amountsStore.amounts.get(42220)).toEqual(amountsA)

    // When switching to Account B, cached amounts must be cleared immediately
    sessionState.addresses = addressesB
    let resolveB!: (val: unknown) => void
    const delayedB = new Promise((resolve) => {
      resolveB = resolve
    })
    getAmounts.mockImplementationOnce(() => delayedB)

    const refreshB = refreshAmounts(tokens, addressesB, "all")

    // Before B resolves, old amounts must already be cleared
    expect(amountsStore.amounts.get(42220)).toBeUndefined()

    resolveB(new NormalizedAddressMap<string, FixedNumber>("EVM"))
    await refreshB
  })

  it("ignores refresh callbacks from ended sessions (when session has ended / logged out)", async () => {
    const accountA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    const tokens = makeTokens([42220])
    const addressesA = makeAddresses(accountA)

    // User is logged out (ended session)
    sessionState.addresses = undefined

    // A late claim or mutation callback fires with addressesA
    await refreshAmounts(tokens, addressesA, 42220)

    // No RPC call should be made and no amounts stored
    expect(getAmounts).not.toHaveBeenCalled()
    expect(amountsStore.amounts.get(42220)).toBeUndefined()
  })
})

it("does not fetch chains an external EVM wallet cannot use", async () => {
  const evmOnly: Addresses = new Map([["EVM", "0xaaaa"]])
  getAmounts.mockResolvedValue(result(10))
  sessionState.addresses = evmOnly
  await refreshAmounts(tokens, evmOnly, "all")
  expect(getAmounts).toHaveBeenCalledTimes(1)
  expect(getAmounts).toHaveBeenCalledWith(122, expect.anything(), "0xaaaa")
  expect(amountsStore.amounts.has(20000000000001)).toBe(false)
  await refreshAmounts(tokens, evmOnly, 20000000000001)
  expect(getAmounts).toHaveBeenCalledTimes(1)
})
