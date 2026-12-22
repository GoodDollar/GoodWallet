/**
 * The claim record of an unshield must exist from the moment its request is confirmed (a reload during the payout
 * wait must not lose a parked payout), and must only go away on proof that nothing is left to claim.
 */
import { getAddress, type Hash, type Hex, pad } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  StepReporter,
  UnshieldOptions,
  UnshieldResult,
  UnwrapRequestInfo,
} from "./client"
import { CELO_BUBBLE } from "./config"
import type { PendingUnwrap } from "./pendingUnwraps"

const TOKEN = CELO_BUBBLE.tokens[0] // cG$ / G$
const OTHER_TOKEN = CELO_BUBBLE.tokens[1]
const HASH = pad("0xa1", { size: 32 }) as Hash
const REQUEST_ID = pad("0x1234", { size: 32 }) as Hex
const OTHER_REQUEST_ID = pad("0x5678", { size: 32 }) as Hex
const REQUEST: UnwrapRequestInfo = { hash: HASH, unwrapRequestId: REQUEST_ID }
const REQUEST_BLOCK = 4_200n

/** A fresh account per test: `pendingUnwraps` caches its lists per chain + account for the life of the module. */
let accountSeed = 0
let account = getAddress(pad("0x01", { size: 20 }))

let storage: Map<string, string>

/** What is in `localStorage` for the test account: what a reloaded page would find. */
const stored = (): PendingUnwrap[] =>
  JSON.parse(
    storage.get(
      `bubble:pendingUnwraps:${TOKEN.chainId}:${account.toLowerCase()}`,
    ) ?? "[]",
  ) as PendingUnwrap[]

/** Modules loaded fresh, as after a page reload; `localStorage` is all that carries over. */
const load = async () => {
  vi.resetModules()
  return {
    ...(await import("./unshieldRecovery")),
    ...(await import("./pendingUnwraps")),
  }
}

beforeEach(() => {
  accountSeed += 1
  account = getAddress(pad(`0x${accountSeed.toString(16)}`, { size: 20 }))
  storage = new Map()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  })
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// unshieldWithRecovery
// ---------------------------------------------------------------------------

/**
 * A client whose `unshield` confirms the request (reporting it like `SodaClient` does) and then waits for the payout
 * until the test settles it.
 */
const unshieldingClient = ({ reportRequest = true } = {}) => {
  let settle: (result: UnshieldResult) => void = () => {}
  let fail: (error: unknown) => void = () => {}
  const unshield = vi.fn(
    (_token: unknown, _amount: bigint, options: UnshieldOptions) => {
      if (reportRequest) options.onRequestSubmitted?.(REQUEST)
      return new Promise<UnshieldResult>((resolve, reject) => {
        settle = resolve
        fail = reject
      })
    },
  )
  return {
    client: { account, unshield: unshield as never },
    unshield,
    settle: (result: Omit<UnshieldResult, "hash">) =>
      settle({ hash: HASH, ...result }),
    fail: (error: unknown) => fail(error),
  }
}

describe("unshieldWithRecovery", () => {
  it("saves the claim record as soon as the request is confirmed, while the payout wait is still running", async () => {
    const { unshieldWithRecovery } = await load()
    const { client, settle } = unshieldingClient()

    const result = unshieldWithRecovery(client, TOKEN, 25n)
    let settled = false
    void result.then(() => {
      settled = true
    })
    await Promise.resolve()

    // Still waiting for the MPC payout, and the record is already in storage.
    expect(settled).toBe(false)
    expect(stored()).toEqual([
      {
        confidential: TOKEN.confidential,
        unwrapRequestId: REQUEST_ID,
        hash: HASH,
        createdAt: expect.any(Number),
      },
    ])

    settle({ status: "parked", paidAmount: 25n, unwrapRequestId: REQUEST_ID })
    await result
  })

  it("a reload during the payout wait still finds the record", async () => {
    const { unshieldWithRecovery } = await load()
    const { client } = unshieldingClient()
    // Never settles: the page is reloaded mid-wait.
    void unshieldWithRecovery(client, TOKEN, 25n)
    await Promise.resolve()

    // The reloaded page has no memory of the unshield; saving the same request again changes nothing.
    const reloaded = await load()
    reloaded.addPendingUnwrap(TOKEN.chainId, account, {
      confidential: TOKEN.confidential,
      unwrapRequestId: REQUEST_ID,
      hash: HASH,
      createdAt: 0,
    })
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).toMatchObject(REQUEST)
    expect(stored()[0].createdAt).toBeGreaterThan(0)
  })

  it.each([
    ["success", 25n],
    ["claimed", 25n],
    // Finalized with nothing to pay: there is nothing to claim either.
    ["failed", 0n],
  ] as const)("removes the record once the payout is settled (%s)", async (status, paidAmount) => {
    const { unshieldWithRecovery } = await load()
    const { client, settle } = unshieldingClient()

    const result = unshieldWithRecovery(client, TOKEN, 25n)
    await Promise.resolve()
    expect(stored()).toHaveLength(1)

    settle({ status, paidAmount, unwrapRequestId: REQUEST_ID })
    await expect(result).resolves.toMatchObject({ status, hash: HASH })
    expect(stored()).toEqual([])
  })

  it.each([
    ["parked", 25n],
    ["timeout", null],
  ] as const)("keeps the record when the payout is %s", async (status, paidAmount) => {
    const { unshieldWithRecovery } = await load()
    const { client, settle } = unshieldingClient()

    const result = unshieldWithRecovery(client, TOKEN, 25n)
    await Promise.resolve()
    settle({ status, paidAmount, unwrapRequestId: REQUEST_ID })

    await expect(result).resolves.toMatchObject({ status })
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).toMatchObject(REQUEST)
  })

  it("keeps the record when the wait fails after the request was confirmed", async () => {
    const { unshieldWithRecovery } = await load()
    const { client, fail } = unshieldingClient()

    const result = unshieldWithRecovery(client, TOKEN, 25n)
    await Promise.resolve()
    fail(new Error("rpc down"))

    await expect(result).rejects.toThrow("rpc down")
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).toMatchObject(REQUEST)
  })

  it("still saves a parked payout if the early report never came", async () => {
    const { unshieldWithRecovery } = await load()
    const { client, settle } = unshieldingClient({ reportRequest: false })

    const result = unshieldWithRecovery(client, TOKEN, 25n)
    await Promise.resolve()
    expect(stored()).toEqual([])

    settle({ status: "parked", paidAmount: 25n, unwrapRequestId: REQUEST_ID })
    await result
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).toMatchObject(REQUEST)
  })

  it("saves nothing when no request id is known (failed before the request, or no request event)", async () => {
    const { unshieldWithRecovery } = await load()
    const rejected = unshieldingClient({ reportRequest: false })
    const failing = unshieldWithRecovery(rejected.client, TOKEN, 25n)
    rejected.fail(new Error("user rejected"))
    await expect(failing).rejects.toThrow("user rejected")
    expect(stored()).toEqual([])

    const noEvent = unshieldingClient({ reportRequest: false })
    const result = unshieldWithRecovery(noEvent.client, TOKEN, 25n)
    noEvent.settle({ status: "timeout", paidAmount: null })
    await expect(result).resolves.toMatchObject({ status: "timeout" })
    expect(stored()).toEqual([])
  })

  it("only removes its own request, and passes the step reporter through", async () => {
    const { unshieldWithRecovery, addPendingUnwrap } = await load()
    const earlier: PendingUnwrap = {
      confidential: TOKEN.confidential,
      unwrapRequestId: OTHER_REQUEST_ID,
      hash: pad("0xb2", { size: 32 }),
      createdAt: 1,
    }
    addPendingUnwrap(TOKEN.chainId, account, earlier)
    const { client, unshield, settle } = unshieldingClient()
    const onStep: StepReporter = vi.fn()

    const result = unshieldWithRecovery(client, TOKEN, 25n, onStep)
    await Promise.resolve()
    expect(stored()).toHaveLength(2)
    settle({ status: "success", paidAmount: 25n, unwrapRequestId: REQUEST_ID })
    await result

    expect(stored()).toEqual([earlier])
    expect(unshield).toHaveBeenCalledWith(
      TOKEN,
      25n,
      expect.objectContaining({ onStep }),
    )
  })
})

// ---------------------------------------------------------------------------
// claimPendingUnwrap / isUnwrapSettled
// ---------------------------------------------------------------------------

const ENTRY: PendingUnwrap = {
  confidential: TOKEN.confidential,
  unwrapRequestId: REQUEST_ID,
  hash: HASH,
  createdAt: 1,
}

type SettlementEvent = "UnwrapFinalized" | "UnwrapClaimed"

const eventLog = (
  unwrapRequestId: Hex = REQUEST_ID,
  address: string = TOKEN.confidential,
) => ({ address, args: { unwrapRequestId } })

/** A client for one saved entry: whether its claim would succeed, and which settlement events the chain has. */
const claimingClient = ({
  canClaim = false,
  events = {},
}: {
  canClaim?: boolean
  events?: Partial<Record<SettlementEvent, unknown[]>>
} = {}) => {
  const publicClient = {
    getTransactionReceipt: vi.fn(async () => ({ blockNumber: REQUEST_BLOCK })),
    getContractEvents: vi.fn(
      async ({ eventName }: { eventName: SettlementEvent }) =>
        events[eventName] ?? [],
    ),
  }
  const canClaimUnwrapped = vi.fn(async () => canClaim)
  const claimUnwrapped = vi.fn(async () => pad("0xc3", { size: 32 }) as Hash)
  return {
    client: {
      account,
      publicClient: publicClient as never,
      canClaimUnwrapped,
      claimUnwrapped,
    },
    publicClient,
    canClaimUnwrapped,
    claimUnwrapped,
  }
}

describe("claimPendingUnwrap", () => {
  const loadWithEntry = async () => {
    const modules = await load()
    modules.addPendingUnwrap(TOKEN.chainId, account, ENTRY)
    expect(stored()).toHaveLength(1)
    return modules
  }

  it("claims a parked payout and removes its record", async () => {
    const { claimPendingUnwrap } = await loadWithEntry()
    const { client, claimUnwrapped, publicClient } = claimingClient({
      canClaim: true,
    })
    const onStep: StepReporter = vi.fn()

    await expect(
      claimPendingUnwrap(client, TOKEN, ENTRY, onStep),
    ).resolves.toBe("claimed")

    expect(claimUnwrapped).toHaveBeenCalledWith(TOKEN, REQUEST_ID, onStep)
    expect(publicClient.getContractEvents).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it("keeps the record when the claim transaction fails", async () => {
    const { claimPendingUnwrap } = await loadWithEntry()
    const { client, claimUnwrapped } = claimingClient({ canClaim: true })
    claimUnwrapped.mockRejectedValueOnce(new Error("confirmation timed out"))

    await expect(claimPendingUnwrap(client, TOKEN, ENTRY)).rejects.toThrow(
      "confirmation timed out",
    )
    expect(stored()).toHaveLength(1)
  })

  it.each([
    ["finalized (paid out directly)", "UnwrapFinalized"],
    ["claimed already", "UnwrapClaimed"],
  ] as const)("prunes a stale record the chain shows as %s, without sending a claim", async (_name, eventName) => {
    const { claimPendingUnwrap } = await loadWithEntry()
    const { client, claimUnwrapped, publicClient } = claimingClient({
      events: { [eventName]: [eventLog()] },
    })

    await expect(claimPendingUnwrap(client, TOKEN, ENTRY)).resolves.toBe(
      "settled",
    )

    expect(claimUnwrapped).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
    // Looked up for this request on this wrapper, from the block of the request.
    expect(publicClient.getTransactionReceipt).toHaveBeenCalledWith({
      hash: HASH,
    })
    expect(publicClient.getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        address: TOKEN.confidential,
        eventName,
        args: { unwrapRequestId: REQUEST_ID },
        fromBlock: REQUEST_BLOCK,
      }),
    )
  })

  it("keeps a record that is not claimable now but not settled either (still releasing, or parked and held)", async () => {
    const { claimPendingUnwrap } = await loadWithEntry()
    const { client, claimUnwrapped } = claimingClient()

    await expect(claimPendingUnwrap(client, TOKEN, ENTRY)).resolves.toBe(
      "notReady",
    )
    expect(claimUnwrapped).not.toHaveBeenCalled()
    expect(stored()).toHaveLength(1)
  })

  it.each([
    [
      "the request receipt cannot be read",
      (c: ReturnType<typeof claimingClient>) =>
        c.publicClient.getTransactionReceipt.mockRejectedValue(
          new Error("not found"),
        ),
    ],
    [
      "the event query fails",
      (c: ReturnType<typeof claimingClient>) =>
        c.publicClient.getContractEvents.mockRejectedValue(
          new Error("block range too large"),
        ),
    ],
  ])("keeps the record when %s", async (_name, breakChain) => {
    const { claimPendingUnwrap } = await loadWithEntry()
    const mocked = claimingClient({
      events: { UnwrapFinalized: [eventLog()] },
    })
    breakChain(mocked)

    await expect(claimPendingUnwrap(mocked.client, TOKEN, ENTRY)).resolves.toBe(
      "notReady",
    )
    expect(stored()).toHaveLength(1)
  })

  it.each([
    ["another request", eventLog(OTHER_REQUEST_ID)],
    ["another contract", eventLog(REQUEST_ID, OTHER_TOKEN.confidential)],
  ])("does not take an event of %s as proof", async (_name, log) => {
    const { claimPendingUnwrap, isUnwrapSettled } = await loadWithEntry()
    const { client } = claimingClient({
      events: { UnwrapFinalized: [log], UnwrapClaimed: [log] },
    })

    await expect(isUnwrapSettled(client, TOKEN, ENTRY)).resolves.toBe(false)
    await expect(claimPendingUnwrap(client, TOKEN, ENTRY)).resolves.toBe(
      "notReady",
    )
    expect(stored()).toHaveLength(1)
  })
})
