/**
 * `waitForReceipt` and `confirmConfidentialTransfer`: the shared verdict on a broadcast confidential transfer, used
 * by the send path and by "Retry". A green receipt alone must never read as success.
 */
import {
  type Address,
  encodeEventTopics,
  getAddress,
  type Hash,
  type Log,
  pad,
  type TransactionReceipt,
  toHex,
  WaitForTransactionReceiptTimeoutError,
} from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CONFIDENTIAL_TOKEN_ABI } from "./abi"
import type { PrivateSendPhase } from "./client"
import { type BubbleToken, CELO_BUBBLE } from "./config"
import {
  type ConfirmConfidentialTransferParams,
  confirmConfidentialTransfer,
  RECEIPT_POLL_INTERVAL_MS,
  RECEIPT_TIMEOUT_MS,
  receiptFee,
  waitForReceipt,
} from "./confirmTransfer"
import {
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
  TransactionRevertedError,
} from "./errors"

const TOKEN = CELO_BUBBLE.tokens[0]
const OTHER_TOKEN = CELO_BUBBLE.tokens[1]
const SENDER = getAddress("0xabcdef0000000000000000000000000000000001")
const RECIPIENT = getAddress("0x2222222222222222222222222222222222222222")
const STRANGER = getAddress("0x3333333333333333333333333333333333333333")
const HASH = pad("0xa1", { size: 32 }) as Hash
const OTHER_HASH = pad("0xb2", { size: 32 }) as Hash
const HANDLE = 0x7a5fn

type OnReplaced = (response: {
  reason: "replaced" | "repriced" | "cancelled"
}) => void
type WaitArgs = {
  hash: Hash
  timeout?: number
  pollingInterval?: number
  onReplaced?: OnReplaced
}

const transferLog = (
  handle: bigint,
  {
    from = SENDER,
    to = RECIPIENT,
    address = TOKEN.confidential,
  }: { from?: Address; to?: Address; address?: Address } = {},
): Log<bigint, number, false> =>
  ({
    address,
    topics: encodeEventTopics({
      abi: CONFIDENTIAL_TOKEN_ABI,
      eventName: "ConfidentialTransfer",
      args: { from, to, amount: pad(toHex(handle), { size: 32 }) },
    }),
    data: "0x",
    blockNumber: 1_000n,
    blockHash: pad("0x01", { size: 32 }),
    logIndex: 0,
    transactionHash: HASH,
    transactionIndex: 0,
    removed: false,
  }) as unknown as Log<bigint, number, false>

const makeReceipt = (
  overrides: Partial<TransactionReceipt> = {},
): TransactionReceipt =>
  ({
    status: "success",
    transactionHash: HASH,
    from: SENDER.toLowerCase(),
    to: TOKEN.confidential.toLowerCase(),
    logs: [transferLog(HANDLE)],
    blockNumber: 1_000n,
    gasUsed: 100_000n,
    effectiveGasPrice: 30n,
    ...overrides,
  }) as TransactionReceipt

/** A public client whose wait resolves with `receipt`, reporting `replaced` through `onReplaced` first. */
const clientReturning = (
  receipt: TransactionReceipt,
  replaced?: "replaced" | "repriced" | "cancelled",
) => {
  const waitForTransactionReceipt = vi.fn(async (args: WaitArgs) => {
    if (replaced) args.onReplaced?.({ reason: replaced })
    return receipt
  })
  return {
    waitForTransactionReceipt,
    publicClient: {
      waitForTransactionReceipt,
    } as unknown as ConfirmConfidentialTransferParams["publicClient"],
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("receiptFee", () => {
  it("is gasUsed × effectiveGasPrice, undefined when the node omits the price", () => {
    expect(receiptFee(makeReceipt())).toBe(3_000_000n)
    expect(
      receiptFee(makeReceipt({ effectiveGasPrice: undefined })),
    ).toBeUndefined()
  })
})

describe("waitForReceipt", () => {
  it("returns the receipt of the transaction it waited for, with the default timeout and poll interval", async () => {
    const receipt = makeReceipt()
    const { publicClient, waitForTransactionReceipt } = clientReturning(receipt)
    await expect(waitForReceipt(publicClient, HASH)).resolves.toBe(receipt)
    expect(waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        hash: HASH,
        timeout: RECEIPT_TIMEOUT_MS,
        pollingInterval: RECEIPT_POLL_INTERVAL_MS,
        onReplaced: expect.any(Function),
      }),
    )
  })

  it("passes custom timings through", async () => {
    const { publicClient, waitForTransactionReceipt } = clientReturning(
      makeReceipt(),
    )
    await waitForReceipt(publicClient, HASH, {
      timeoutMs: 5,
      pollingIntervalMs: 1,
    })
    expect(waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 5, pollingInterval: 1 }),
    )
  })

  it("matches the mined hash case-insensitively", async () => {
    const upper = `0x${HASH.slice(2).toUpperCase()}` as Hash
    const { publicClient } = clientReturning(
      makeReceipt({ transactionHash: upper }),
    )
    await expect(waitForReceipt(publicClient, HASH)).resolves.toMatchObject({
      transactionHash: upper,
    })
  })

  it.each([
    "replaced",
    "cancelled",
  ] as const)("rejects a %s transaction even though the replacement's receipt is a success", async (reason) => {
    const { publicClient } = clientReturning(
      makeReceipt({ transactionHash: OTHER_HASH }),
      reason,
    )
    const error = await waitForReceipt(publicClient, HASH).catch((e) => e)
    expect(error).toBeInstanceOf(TransactionReplacedError)
    expect(error).toMatchObject({
      name: "TransactionReplacedError",
      hash: HASH,
      replacementHash: OTHER_HASH,
      reason,
    })
  })

  it("rejects a receipt for another hash when the replacement was not reported", async () => {
    const { publicClient } = clientReturning(
      makeReceipt({ transactionHash: OTHER_HASH }),
    )
    await expect(waitForReceipt(publicClient, HASH)).rejects.toMatchObject({
      name: "TransactionReplacedError",
      replacementHash: OTHER_HASH,
      reason: "replaced",
    })
  })

  it("accepts a repriced copy (same call, higher fees) and returns its receipt", async () => {
    const receipt = makeReceipt({ transactionHash: OTHER_HASH })
    const { publicClient } = clientReturning(receipt, "repriced")
    await expect(waitForReceipt(publicClient, HASH)).resolves.toBe(receipt)
  })

  it("rejects a reverted transaction", async () => {
    const { publicClient } = clientReturning(
      makeReceipt({ status: "reverted" }),
    )
    const error = await waitForReceipt(publicClient, HASH).catch((e) => e)
    expect(error).toBeInstanceOf(TransactionRevertedError)
    expect(error.hash).toBe(HASH)
    expect(error.message).toMatch(/failed on chain/)
  })

  it("reports a replacement before a revert: the original never ran", async () => {
    const { publicClient } = clientReturning(
      makeReceipt({ transactionHash: OTHER_HASH, status: "reverted" }),
      "replaced",
    )
    await expect(waitForReceipt(publicClient, HASH)).rejects.toBeInstanceOf(
      TransactionReplacedError,
    )
  })

  it("lets viem's timeout through (still pending)", async () => {
    const timeout = new WaitForTransactionReceiptTimeoutError({ hash: HASH })
    const publicClient = {
      waitForTransactionReceipt: vi.fn(async () => {
        throw timeout
      }),
    } as unknown as ConfirmConfidentialTransferParams["publicClient"]
    await expect(waitForReceipt(publicClient, HASH)).rejects.toBe(timeout)
  })
})

describe("confirmConfidentialTransfer", () => {
  const run = (
    receipt: TransactionReceipt,
    {
      replaced,
      decryptHandle = vi.fn(async (_handle: bigint) => 60n),
      token = TOKEN,
      verifyTimeoutMs,
    }: {
      replaced?: "replaced" | "repriced" | "cancelled"
      decryptHandle?: (handle: bigint) => Promise<bigint>
      token?: BubbleToken
      verifyTimeoutMs?: number
    } = {},
  ) => {
    const phases: PrivateSendPhase[] = []
    const { publicClient, waitForTransactionReceipt } = clientReturning(
      receipt,
      replaced,
    )
    const result = confirmConfidentialTransfer({
      publicClient,
      token,
      from: SENDER,
      to: RECIPIENT,
      hash: HASH,
      decryptHandle,
      onPhase: (phase) => phases.push(phase),
      verifyTimeoutMs,
    })
    return { result, phases, decryptHandle, waitForTransactionReceipt }
  }

  it("moved: resolves with the decrypted amount once the event is found and read back", async () => {
    const receipt = makeReceipt()
    const { result, phases, decryptHandle } = run(receipt)
    await expect(result).resolves.toEqual({
      status: "moved",
      sentAmount: 60n,
      hash: HASH,
      receipt,
      fee: 3_000_000n,
    })
    expect(decryptHandle).toHaveBeenCalledWith(HANDLE)
    expect(phases).toEqual([
      { kind: "confidentialTransfer", status: "verifying", hash: HASH },
      {
        kind: "confidentialTransfer",
        status: "done",
        hash: HASH,
        fee: 3_000_000n,
        verified: true,
      },
    ])
  })

  it("converts the decrypted amount from confidential to underlying units", async () => {
    const token: BubbleToken = { ...TOKEN, confidentialDecimals: 6 }
    const { result } = run(makeReceipt(), {
      token,
      decryptHandle: async () => 5n,
    })
    await expect(result).resolves.toMatchObject({
      status: "moved",
      sentAmount: 5n * 10n ** 12n,
    })
  })

  it("picks this transfer's event among others in the receipt", async () => {
    const receipt = makeReceipt({
      logs: [
        transferLog(1n, { address: OTHER_TOKEN.confidential }),
        transferLog(2n, { to: STRANGER }),
        transferLog(HANDLE),
      ],
    })
    const { result, decryptHandle } = run(receipt)
    await expect(result).resolves.toMatchObject({ status: "moved" })
    expect(decryptHandle).toHaveBeenCalledTimes(1)
    expect(decryptHandle).toHaveBeenCalledWith(HANDLE)
  })

  it.each([
    ["the event amount decrypts to 0", HANDLE, async (): Promise<bigint> => 0n],
    // SodaClient.decryptHandle answers 0 for the zero handle without calling the proxy.
    ["the event carries the zero handle", 0n, async (): Promise<bigint> => 0n],
  ] as const)("zero-move: rejects with NothingSentError when %s, and never reports done", async (_name, handle, decryptHandle) => {
    const { result, phases } = run(
      makeReceipt({ logs: [transferLog(handle)] }),
      { decryptHandle },
    )
    const error = await result.catch((e) => e)
    expect(error).toBeInstanceOf(NothingSentError)
    expect(error.message).toBe(
      "Nothing was sent: your private balance does not cover this amount.",
    )
    expect(phases.map((phase) => phase.status)).toEqual(["verifying"])
  })

  it("unverified: a confirmed transfer whose amount cannot be read back is not a failure, and not verified", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const receipt = makeReceipt()
    const { result, phases } = run(receipt, {
      decryptHandle: async () => {
        throw new Error("proxy down")
      },
    })
    await expect(result).resolves.toEqual({
      status: "unverified",
      sentAmount: null,
      hash: HASH,
      receipt,
      fee: 3_000_000n,
    })
    expect(phases.at(-1)).toEqual({
      kind: "confidentialTransfer",
      status: "done",
      hash: HASH,
      fee: 3_000_000n,
      verified: false,
    })
    expect(warn).toHaveBeenCalled()
  })

  it("unverified: gives up on a read-back that outlasts the verify timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { result } = run(makeReceipt(), {
      decryptHandle: () => new Promise<bigint>(() => {}),
      verifyTimeoutMs: 45_000,
    })
    let settled = false
    void result.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(44_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(result).resolves.toMatchObject({
      status: "unverified",
      sentAmount: null,
    })
  })

  it.each([
    "replaced",
    "cancelled",
  ] as const)("%s: rejects without reading anything, even when the replacement is a successful transfer to the same recipient", async (reason) => {
    // The worst case: another private send to the same recipient took the nonce. Its receipt is green and carries
    // a matching ConfidentialTransfer event, but the transfer being confirmed never ran.
    const { result, phases, decryptHandle } = run(
      makeReceipt({ transactionHash: OTHER_HASH }),
      { replaced: reason },
    )
    const error = await result.catch((e) => e)
    expect(error).toBeInstanceOf(TransactionReplacedError)
    expect(error).toMatchObject({
      hash: HASH,
      replacementHash: OTHER_HASH,
      reason,
    })
    expect(decryptHandle).not.toHaveBeenCalled()
    expect(phases).toEqual([])
  })

  it("repriced: confirms the mined copy and reports its hash", async () => {
    const receipt = makeReceipt({ transactionHash: OTHER_HASH })
    const { result, phases } = run(receipt, { replaced: "repriced" })
    await expect(result).resolves.toMatchObject({
      status: "moved",
      sentAmount: 60n,
      hash: OTHER_HASH,
    })
    expect(phases.map((phase) => phase.hash)).toEqual([OTHER_HASH, OTHER_HASH])
  })

  it("rejects a reverted transfer", async () => {
    const { result, phases, decryptHandle } = run(
      makeReceipt({ status: "reverted", logs: [] }),
    )
    await expect(result).rejects.toBeInstanceOf(TransactionRevertedError)
    expect(decryptHandle).not.toHaveBeenCalled()
    expect(phases).toEqual([])
  })

  it.each([
    ["sender", { from: STRANGER }],
    ["contract", { to: OTHER_TOKEN.confidential }],
    ["contract", { to: null }],
    ["eventMissing", { logs: [] }],
    [
      "eventMissing",
      { logs: [transferLog(HANDLE, { address: OTHER_TOKEN.confidential })] },
    ],
    ["eventMissing", { logs: [transferLog(HANDLE, { from: STRANGER })] }],
    ["eventMissing", { logs: [transferLog(HANDLE, { to: STRANGER })] }],
  ] as const)("rejects a mined transaction that is not this transfer (%s: %o)", async (reason, overrides) => {
    const { result, phases, decryptHandle } = run(
      makeReceipt(overrides as Partial<TransactionReceipt>),
    )
    const error = await result.catch((e) => e)
    expect(error).toBeInstanceOf(ConfidentialTransferMismatchError)
    expect(error).toMatchObject({ reason, hash: HASH })
    expect(decryptHandle).not.toHaveBeenCalled()
    expect(phases).toEqual([])
  })

  it("keeps the 'event was not found' wording callers already show", async () => {
    const { result } = run(makeReceipt({ logs: [] }))
    await expect(result).rejects.toThrow("its event was not found")
  })

  it("still pending: lets viem's timeout through so the same hash can be confirmed again", async () => {
    const timeout = new WaitForTransactionReceiptTimeoutError({ hash: HASH })
    const decryptHandle = vi.fn(async () => 60n)
    const result = confirmConfidentialTransfer({
      publicClient: {
        waitForTransactionReceipt: vi.fn(async () => {
          throw timeout
        }),
      } as unknown as ConfirmConfidentialTransferParams["publicClient"],
      token: TOKEN,
      from: SENDER,
      to: RECIPIENT,
      hash: HASH,
      decryptHandle,
    })
    await expect(result).rejects.toBe(timeout)
    expect(decryptHandle).not.toHaveBeenCalled()
  })

  it("works without a phase reporter", async () => {
    const { publicClient } = clientReturning(makeReceipt())
    await expect(
      confirmConfidentialTransfer({
        publicClient,
        token: TOKEN,
        from: SENDER,
        to: RECIPIENT,
        hash: HASH,
        decryptHandle: async () => 1n,
      }),
    ).resolves.toMatchObject({ status: "moved", sentAmount: 1n })
  })
})
