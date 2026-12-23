import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  useSWRImmutable: vi.fn(),
  tokenId: { chainId: 42220 } as { chainId: number } | undefined,
}))

vi.mock("swr", () => ({ default: vi.fn() }))
vi.mock("swr/immutable", () => ({ default: mocks.useSWRImmutable }))
vi.mock("ethers-utils", () => ({}))
vi.mock("@/chain/provider/EVM/viemClients", () => ({}))
vi.mock("@/chain/provider/provider", () => ({}))
vi.mock("@/lib/soda/useSodaBalances", () => ({}))
vi.mock("@/login", () => ({}))
vi.mock("@/stores/transactionHistoryStore", () => ({}))
vi.mock("@/tokens/utils", () => ({}))
vi.mock("./form", () => ({
  useFormSnapshot: () => ({ tokenId: mocks.tokenId }),
}))
vi.mock("./transaction", () => ({}))

import { useBroadcastOptions } from "./evmTransaction"

beforeEach(() => {
  mocks.useSWRImmutable.mockReset().mockReturnValue({ data: undefined })
  mocks.tokenId = { chainId: 42220 }
})

/** The SWR key of the fee query; `null` means SWR does not fetch. */
const feeQueryKey = () => mocks.useSWRImmutable.mock.calls[0][0]

describe("useBroadcastOptions", () => {
  it("queries the selected chain's fees by default", () => {
    useBroadcastOptions()

    expect(mocks.useSWRImmutable).toHaveBeenCalledTimes(1)
    expect(feeQueryKey()).toEqual([42220, "estimateTypeAndFees"])
  })

  it("disables the fee query when not enabled", () => {
    useBroadcastOptions(false)

    expect(mocks.useSWRImmutable).toHaveBeenCalledTimes(1)
    expect(feeQueryKey()).toBeNull()
  })

  it("disables the fee query while no token is selected", () => {
    mocks.tokenId = undefined

    useBroadcastOptions(true)

    expect(feeQueryKey()).toBeNull()
  })
})
