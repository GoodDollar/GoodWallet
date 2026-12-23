import { FixedNumber } from "ethers"
import { afterEach, expect, it, vi } from "vitest"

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
import { amountsStore, refreshAmounts } from "./amountsStore"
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
