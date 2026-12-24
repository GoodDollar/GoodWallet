import { expect, it, vi } from "vitest"

const readRoot = vi.hoisted(() => vi.fn())
vi.mock("ethers", () => ({
  Contract: class {
    getWhitelistedRoot() {
      return readRoot()
    }
    getWhitelistedOnChainId = async () => BigInt(122)
  },
}))
vi.mock("ethers-multicall-provider", () => ({
  MulticallWrapper: { wrap: (provider: unknown) => provider },
}))
vi.mock("@/config", () => ({
  config: { g$claim: { contracts: "production" } },
}))
vi.mock("@/ethers-utils", () => ({ getEthersProvider: () => ({}) }))
vi.mock("@/login/context/SessionContext/storage", async () => {
  const { proxy } = await import("valtio")
  return {
    sessionState: proxy({
      addresses: undefined as Map<string, string> | undefined,
    }),
  }
})
vi.mock("../config", () => ({ configureContracts: vi.fn() }))
vi.mock("../contracts/pool", () => ({
  getG$ContractAddress: () => "0xcontract",
}))
vi.mock("./utils", () => ({
  loadingState: { isLoading: true, isError: false },
  errorState: { isLoading: false, isError: true },
}))

import { sessionState } from "@/login/context/SessionContext/storage"

import { identityStore, refreshIdentityStore } from "./identityStore"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

it("queues a single post-sync identity refresh and never publishes the stale root", async () => {
  const before = deferred<string>()
  const after = deferred<string>()
  readRoot.mockReturnValue(before.promise)
  sessionState.addresses = new Map([
    ["EVM", "0x3333333333333333333333333333333333333333"],
  ])
  await vi.waitFor(() => expect(readRoot).toHaveBeenCalledTimes(3))
  refreshIdentityStore()
  refreshIdentityStore()
  readRoot.mockReturnValue(after.promise)
  before.resolve("0x1111111111111111111111111111111111111111")
  await vi.waitFor(() => expect(readRoot).toHaveBeenCalledTimes(6))
  expect(identityStore[122].isLoading).toBe(true)
  after.resolve("0x2222222222222222222222222222222222222222")
  await vi.waitFor(() =>
    expect(identityStore[122]).toMatchObject({
      isWhitelisted: true,
      whitelistedRoot: "0x2222222222222222222222222222222222222222",
    }),
  )
  expect(readRoot).toHaveBeenCalledTimes(6)
})

it("coalesces routine refreshes while preserving the last visible whitelist state", async () => {
  sessionState.addresses = undefined
  await new Promise((resolve) => setTimeout(resolve, 0))
  readRoot.mockReset()
  readRoot.mockResolvedValue("0x2222222222222222222222222222222222222222")
  sessionState.addresses = new Map([
    ["EVM", "0x3333333333333333333333333333333333333333"],
  ])
  await vi.waitFor(() =>
    expect(identityStore[122]).toMatchObject({
      isWhitelisted: true,
      whitelistedRoot: "0x2222222222222222222222222222222222222222",
    }),
  )
  readRoot.mockClear()
  const before = deferred<string>()
  const after = deferred<string>()
  readRoot.mockReturnValue(before.promise)

  refreshIdentityStore(false)
  refreshIdentityStore(false)
  refreshIdentityStore(false)
  expect(readRoot).toHaveBeenCalledTimes(3)
  expect(identityStore[122]).toMatchObject({
    isLoading: false,
    whitelistedRoot: "0x2222222222222222222222222222222222222222",
  })

  readRoot.mockReturnValue(after.promise)
  before.resolve("0x1111111111111111111111111111111111111111")
  await vi.waitFor(() => expect(readRoot).toHaveBeenCalledTimes(6))
  expect(identityStore[122]).toMatchObject({
    isLoading: false,
    whitelistedRoot: "0x2222222222222222222222222222222222222222",
  })

  after.resolve("0x0000000000000000000000000000000000000000")
  await vi.waitFor(() =>
    expect(identityStore[122]).toMatchObject({
      isLoading: false,
      isWhitelisted: false,
    }),
  )
  expect(readRoot).toHaveBeenCalledTimes(6)
})
