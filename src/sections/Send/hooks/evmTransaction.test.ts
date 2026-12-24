import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  useSWR: vi.fn(),
  useSWRImmutable: vi.fn(),
  tokenId: { chainId: 42220 } as { chainId: number } | undefined,
  toAddress: "0x2222222222222222222222222222222222222222",
  amountUnits: 5n as bigint | undefined,
  keysVersion: 1,
  privateSend: {} as {
    isPrivateActive?: boolean
    bubbleToken?: { confidential: string }
    soda: { client?: { account: string; planPrivateSend: unknown } }
  },
}))

vi.mock("swr", () => ({ default: mocks.useSWR }))
vi.mock("swr/immutable", () => ({ default: mocks.useSWRImmutable }))
vi.mock("ethers-utils", () => ({}))
vi.mock("@/chain/provider/EVM/viemClients", () => ({}))
vi.mock("@/chain/provider/provider", () => ({}))
vi.mock("@/lib/soda/useSodaBalances", () => ({
  useBubbleKeysVersion: () => mocks.keysVersion,
}))
vi.mock("@/login", () => ({}))
vi.mock("@/stores/transactionHistoryStore", () => ({}))
vi.mock("@/tokens/utils", () => ({}))
vi.mock("./form", () => ({
  useFormSnapshot: () => ({
    tokenId: mocks.tokenId,
    toAddress: mocks.toAddress,
  }),
}))
vi.mock("./transaction", () => ({
  useAmountUnits: () => mocks.amountUnits,
  usePrivateSendState: () => mocks.privateSend,
}))

import { useBroadcastOptions, usePrivateSendPlan } from "./evmTransaction"

const ACCOUNT = "0x1111111111111111111111111111111111111111"
const OTHER_ACCOUNT = "0x3333333333333333333333333333333333333333"
const G_DOLLAR = { confidential: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
const CUSD = { confidential: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }

const planPrivateSend = vi.fn()

beforeEach(() => {
  mocks.useSWR.mockReset().mockReturnValue({ data: undefined })
  mocks.useSWRImmutable.mockReset().mockReturnValue({ data: undefined })
  mocks.tokenId = { chainId: 42220 }
  mocks.toAddress = "0x2222222222222222222222222222222222222222"
  mocks.amountUnits = 5n
  mocks.keysVersion = 1
  mocks.privateSend = {
    isPrivateActive: true,
    bubbleToken: G_DOLLAR,
    soda: { client: { account: ACCOUNT, planPrivateSend } },
  }
  planPrivateSend.mockReset()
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

describe("usePrivateSendPlan", () => {
  /**
   * Stands in for SWR with `keepPreviousData`: runs the hook once so its fetcher resolves a plan for the current
   * selection, then keeps handing that result back, whatever the key of a later render is.
   */
  const planCurrentSelectionAndKeepIt = async (plan: object) => {
    planPrivateSend.mockResolvedValue(plan)
    usePrivateSendPlan()
    const fetcher = mocks.useSWR.mock.calls[0][1] as () => Promise<unknown>
    const data = await fetcher()
    mocks.useSWR.mockReset().mockReturnValue({ data })
  }
  const planKey = () => mocks.useSWR.mock.calls.at(-1)?.[0]

  it("plans the current token, recipient and amount", async () => {
    const plan = { amount: 5n, deficit: 0n }
    await planCurrentSelectionAndKeepIt(plan)

    expect(planPrivateSend).toHaveBeenCalledWith(G_DOLLAR, mocks.toAddress, 5n)
    expect(usePrivateSendPlan().data).toBe(plan)
  })

  it("keeps the previous plan while an edited amount or recipient is re-planned", async () => {
    const plan = { amount: 5n, deficit: 0n }
    await planCurrentSelectionAndKeepIt(plan)

    mocks.amountUnits = 6n
    mocks.toAddress = "0x4444444444444444444444444444444444444444"

    // Callers compare `plan.amount` themselves; the fee preview keeps its steps meanwhile.
    expect(usePrivateSendPlan().data).toBe(plan)
  })

  it("never hands out another token's plan, even for the same amount and decimals", async () => {
    // G$ is fully covered privately: no shield, no approval.
    await planCurrentSelectionAndKeepIt({ amount: 5n, deficit: 0n })

    mocks.privateSend.bubbleToken = CUSD

    expect(usePrivateSendPlan().data).toBeUndefined()
    expect(planKey()).toEqual(
      expect.arrayContaining([expect.stringContaining(CUSD.confidential)]),
    )
  })

  it("never hands out another account's plan", async () => {
    await planCurrentSelectionAndKeepIt({ amount: 5n, deficit: 0n })

    mocks.privateSend.soda = {
      client: { account: OTHER_ACCOUNT, planPrivateSend },
    }

    expect(usePrivateSendPlan().data).toBeUndefined()
  })

  it("drops a plan made before the account was unlocked (or locked)", async () => {
    await planCurrentSelectionAndKeepIt({ amount: 5n, deficit: 5n })

    mocks.keysVersion = 2

    expect(usePrivateSendPlan().data).toBeUndefined()
  })

  it("does not plan, and returns nothing, when the send is not private", async () => {
    await planCurrentSelectionAndKeepIt({ amount: 5n, deficit: 0n })

    mocks.privateSend.isPrivateActive = false

    expect(usePrivateSendPlan().data).toBeUndefined()
    expect(planKey()).toBeNull()
  })
})
