import { expect, it, vi } from "vitest"

const readEntitlement = vi.hoisted(() => vi.fn())
const getTx = vi.hoisted(() => vi.fn())

vi.mock("ethers", () => ({
  Contract: class {
    "checkEntitlement(address)"(root: Address) {
      return readEntitlement(root)
    }
    paused = async () => false
    currentDay = async () => BigInt(1)
    periodStart = async () => BigInt(100)
    getDailyStats = async () => [BigInt(10), BigInt(20)]
    dailyCyclePool = async () => BigInt(1000)
  },
}))
vi.mock("ethers-multicall-provider", () => ({
  MulticallWrapper: { wrap: (provider: unknown) => provider },
}))
vi.mock("@/config", () => ({
  config: { g$claim: { contracts: "production" } },
}))
vi.mock("@/ethers-utils", () => ({
  encodeMethodCall: async () => ({
    contractAddress: "0xcontract",
    data: "0xclaim",
  }),
  getEthersProvider: () => ({}),
}))
vi.mock("@/login/context/SessionContext/storage", async () => {
  const { proxy } = await import("valtio")
  return {
    sessionState: proxy({
      addresses: undefined as Map<string, string> | undefined,
    }),
  }
})
vi.mock("./identityStore", async () => {
  const { proxy } = await import("valtio")
  const identity = { isLoading: false, isError: true }
  return {
    identityStore: proxy({ 122: identity, 42220: identity, 50: identity }),
  }
})
vi.mock("./utils", () => ({ getTx }))
vi.mock("../config", () => ({ configureContracts: vi.fn() }))
vi.mock("../contracts/pool", () => ({
  getG$ContractAddress: () => "0xcontract",
}))
vi.mock("../utils", () => ({ formatG$: (value: bigint) => value.toString() }))

import type { Address } from "viem"

import { sessionState } from "@/login/context/SessionContext/storage"

import { identityStore } from "./identityStore"
import { claimUBIStore, refreshUbiStore } from "./ubiStore"

const ROOT_A: Address = "0x1111111111111111111111111111111111111111"
const ROOT_B: Address = "0x2222222222222222222222222222222222222222"
const ACCOUNT = "0x3333333333333333333333333333333333333333"
const validIdentity = (root: Address) => ({
  isLoading: false as const,
  isError: false as const,
  isWhitelisted: true,
  whitelistedRoot: root,
  whitelistedOnChainOrDefault: 122,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

it("invalidates a previous identity's entitlement even when its request completes last", async () => {
  const first = deferred<bigint>()
  const second = deferred<bigint>()
  readEntitlement.mockReset()
  readEntitlement.mockImplementation((root: Address) =>
    root === ROOT_A ? first.promise : second.promise,
  )
  getTx.mockReset()
  getTx.mockResolvedValue({
    gasLimit: BigInt(21000),
    chainId: 122,
    to: "0xcontract",
    data: "0xclaim",
  })

  identityStore[122] = validIdentity(ROOT_A)
  sessionState.addresses = new Map([["EVM", ACCOUNT]])
  await vi.waitFor(() => expect(readEntitlement).toHaveBeenCalledWith(ROOT_A))

  identityStore[122] = validIdentity(ROOT_B)
  await vi.waitFor(() => expect(readEntitlement).toHaveBeenCalledWith(ROOT_B))
  second.resolve(BigInt(241))
  await vi.waitFor(() =>
    expect(claimUBIStore[122]).toMatchObject({
      status: "can_claim",
      claimAmount: 241,
    }),
  )
  first.resolve(BigInt(999))
  await first.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(claimUBIStore[122]).toMatchObject({
    status: "can_claim",
    claimAmount: 241,
  })
  expect(getTx).toHaveBeenCalledTimes(1)

  // Change root and then revoke whitelist while the gas estimate is still in
  // flight. A late successful estimate must not revive the claim button.
  const gas = deferred<object>()
  getTx.mockReturnValue(gas.promise)
  readEntitlement.mockResolvedValue(BigInt(123))
  identityStore[122] = validIdentity(ROOT_A)
  await vi.waitFor(() => expect(getTx).toHaveBeenCalledTimes(2))
  expect(claimUBIStore[122].status).toBe("idle")
  identityStore[122] = { ...validIdentity(ROOT_A), isWhitelisted: false }
  await vi.waitFor(() =>
    expect(claimUBIStore[122]).toMatchObject({
      status: "error",
      error: "Not whitelisted",
    }),
  )
  gas.resolve({
    gasLimit: BigInt(21000),
    chainId: 122,
    to: "0xcontract",
    data: "0xclaim",
  })
  await gas.promise
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(claimUBIStore[122]).toMatchObject({
    status: "error",
    error: "Not whitelisted",
  })
})

it("queues one explicit refresh behind an obsolete same-address entitlement", async () => {
  sessionState.addresses = undefined
  await new Promise((resolve) => setTimeout(resolve, 0))
  const before = deferred<bigint>()
  const after = deferred<bigint>()
  readEntitlement.mockReset()
  readEntitlement
    .mockReturnValueOnce(before.promise)
    .mockReturnValue(after.promise)
  identityStore[122] = validIdentity(ROOT_A)
  await new Promise((resolve) => setTimeout(resolve, 0))
  sessionState.addresses = new Map([["EVM", ACCOUNT]])
  await vi.waitFor(() => expect(readEntitlement).toHaveBeenCalledTimes(1))
  refreshUbiStore(122)
  refreshUbiStore(122)
  refreshUbiStore(122, false)
  before.resolve(BigInt(123))
  await vi.waitFor(() => expect(readEntitlement).toHaveBeenCalledTimes(2))
  expect(claimUBIStore[122].status).toBe("idle")
  after.resolve(BigInt(0))
  await vi.waitFor(() => expect(claimUBIStore[122].status).toBe("has_claimed"))
  expect(readEntitlement).toHaveBeenCalledTimes(2)
})

it("coalesces routine claim refreshes without clearing the currently visible result", async () => {
  sessionState.addresses = undefined
  await new Promise((resolve) => setTimeout(resolve, 0))
  readEntitlement.mockReset()
  readEntitlement.mockResolvedValue(BigInt(0))
  identityStore[122] = validIdentity(ROOT_A)
  await new Promise((resolve) => setTimeout(resolve, 0))
  sessionState.addresses = new Map([["EVM", ACCOUNT]])
  await vi.waitFor(() => expect(claimUBIStore[122].status).toBe("has_claimed"))
  const before = deferred<bigint>()
  const after = deferred<bigint>()
  readEntitlement.mockReset()
  readEntitlement
    .mockReturnValueOnce(before.promise)
    .mockReturnValue(after.promise)
  refreshUbiStore(122, false)
  refreshUbiStore(122, false)
  refreshUbiStore(122, false)
  expect(claimUBIStore[122].status).toBe("has_claimed")
  expect(readEntitlement).toHaveBeenCalledTimes(1)

  before.resolve(BigInt(999))
  await vi.waitFor(() => expect(readEntitlement).toHaveBeenCalledTimes(2))
  expect(claimUBIStore[122].status).toBe("has_claimed")

  // Identical automatic identity-store notifications must not invalidate
  // or keep queuing the fresh read.
  identityStore[122] = validIdentity(ROOT_A)
  await new Promise((resolve) => setTimeout(resolve, 0))
  after.resolve(BigInt(0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(claimUBIStore[122].status).toBe("has_claimed")
  expect(readEntitlement).toHaveBeenCalledTimes(2)
})
