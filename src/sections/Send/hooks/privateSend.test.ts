import { beforeEach, describe, expect, it, vi } from "vitest"

import { AnalyticsEventTypes } from "@/analytics/types"
import {
  BroadcastOutcomeUnknownError,
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
  TransactionRevertedError,
} from "@/lib/soda/errors"
import { PRIVATE_SENT_METHOD } from "@/stores/localActivity"
import en from "@/translations/translations/en"

// Hooks run outside React: `useCallback` returns the callback, `useSnapshot` the object itself.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <T>(fn: T) => fn,
}))
vi.mock("valtio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("valtio")>()),
  useSnapshot: <T>(value: T) => value,
}))

const mocks = vi.hoisted(() => ({
  captureEvent: vi.fn(),
  track: vi.fn(),
  addPropagatingTx: vi.fn(),
  removePropagatingTx: vi.fn(),
  sendConfidential: vi.fn(),
  confirmConfidentialTransfer: vi.fn(),
  ensureBroadcast: vi.fn(),
  confirmTransaction: vi.fn(),
  removeLocalActivity: vi.fn(),
  saveLocalActivity: vi.fn(),
  resetFormData: vi.fn(),
  refreshSodaBalances: vi.fn(),
}))

vi.mock("@/analytics/useAnalytics", () => ({
  captureEvent: mocks.captureEvent,
}))
vi.mock("@amplitude/analytics-browser", () => ({ track: mocks.track }))
vi.mock("@/stores/trackingPreferencesStore", () => ({
  trackingPreferences: { Amplitude: "granted" },
}))
vi.mock("@/stores/transactionHistoryStore", () => ({
  activityHistoryStore: {
    addPropagatingTx: mocks.addPropagatingTx,
    removePropagatingTx: mocks.removePropagatingTx,
  },
}))
vi.mock("@/stores/localActivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/localActivity")>()),
  removeLocalActivity: mocks.removeLocalActivity,
  saveLocalActivity: mocks.saveLocalActivity,
}))
vi.mock("@/hooks/useTokenBalances", () => ({
  useTokenBalances: () => ({ mutateBalancesForChain: vi.fn() }),
}))
vi.mock("ethers-utils", () => ({
  normalizeEvmAddress: (address: string) => address,
}))
vi.mock("@/lib/soda/useSodaBalances", () => ({
  refreshSodaBalances: mocks.refreshSodaBalances,
}))
vi.mock("@/translations", () => ({
  useTranslation: () => ({ translations: en }),
}))

const SENDER = "0x1111111111111111111111111111111111111111"
const RECIPIENT = "0x2222222222222222222222222222222222222222"
const TX_HASH = `0x${"ab".repeat(32)}` as const
const OTHER_HASH = `0x${"cd".repeat(32)}` as const
const BUBBLE_TOKEN = { underlyingSymbol: "G$" }
const TOKEN = {
  chainId: 42220,
  symbol: "G$",
  address: "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
  decimals: 18,
}

vi.mock("@/login", () => ({
  useSessionContext: () => ({ signer: { EVM: { address: SENDER } } }),
}))
vi.mock("./form", () => ({
  resetFormData: mocks.resetFormData,
  useFormSnapshot: () => ({
    toAddress: RECIPIENT,
    amountInCrypto: "12.5",
    amountInSelectedCurrency: "3.75",
  }),
}))
vi.mock("./transaction", () => ({
  useSelectedTokens: () => ({ selectedToken: TOKEN }),
  useAmountUnits: () => 12_500_000_000_000_000_000n,
  usePrivateSendState: () => ({
    bubbleToken: BUBBLE_TOKEN,
    soda: {
      client: {
        network: { nativeSymbol: "CELO" },
        sendConfidential: mocks.sendConfidential,
        confirmConfidentialTransfer: mocks.confirmConfidentialTransfer,
        ensureBroadcast: mocks.ensureBroadcast,
        confirmTransaction: mocks.confirmTransaction,
        explorerTxUrl: (hash: string) => `https://celoscan.io/tx/${hash}`,
      },
    },
  }),
}))

import {
  abandonPrivateFlow,
  openPrivateReview,
  privateFlow,
  privateSendAnalyticsEvent,
  resetPrivateFlow,
  usePrivateSendRunner,
} from "./privateSend"

const AMOUNT_KEYS = ["amount", "usdAmount"]

/** What `confirmConfidentialTransfer` resolves with: the amount read back, or confirmed but not readable. */
const moved = (hash: string = TX_HASH) => ({
  status: "moved" as const,
  hash,
  sentAmount: 12_500_000_000_000_000_000n,
  fee: 21_000n,
})
const unverified = (hash: string = TX_HASH) => ({
  status: "unverified" as const,
  hash,
  sentAmount: null,
  fee: 21_000n,
})

/** Still pending after the receipt wait: viem's error, recognised by its name. */
const confirmationTimeout = () =>
  Object.assign(new Error("Timed out while waiting for transaction"), {
    name: "WaitForTransactionReceiptTimeoutError",
  })

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** The Activity entry the runner records (and takes back) for a transfer broadcast with `hash`. */
const activityRow = (hash: string) =>
  expect.objectContaining({
    hash,
    chainId: TOKEN.chainId,
    method: PRIVATE_SENT_METHOD,
    isPrivate: true,
    from: SENDER,
    to: RECIPIENT,
  })

/** A first send that was broadcast and then ends the way `outcome` settles. */
const sendThenSettle = (outcome: Promise<unknown>) => {
  outcome.catch(() => {})
  mocks.sendConfidential.mockResolvedValue({
    hash: TX_HASH,
    trxMinedPromise: outcome,
  })
  return usePrivateSendRunner()()
}

/** Leaves the flow where Retry starts from: the transfer was broadcast and its confirmation timed out. */
const broadcastThenTimeOut = async () => {
  await sendThenSettle(Promise.reject(confirmationTimeout()))
  expect(privateFlow.hashes.confidentialTransfer).toBe(TX_HASH)
  expect(privateFlow.error).toBe(en.bubble.txErrors.confirmationTimeout)
  expect(privateFlow.confirmationPending).toBe(true)
  expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1)
  expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  mocks.captureEvent.mockClear()
}

const capturedPayloads = () =>
  mocks.captureEvent.mock.calls.map(([event]) => event as object)

beforeEach(() => {
  // Reset the flow first: abandoning the previous test's flow may clear the form, which no test should see.
  abandonPrivateFlow()
  vi.resetAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

describe("private send analytics", () => {
  it("privateSendAnalyticsEvent never carries an amount", () => {
    for (const type of [
      AnalyticsEventTypes.SendSucceeded,
      AnalyticsEventTypes.SendFailed,
    ] as const) {
      const event = privateSendAnalyticsEvent(type, TOKEN)
      expect(event).toEqual({
        type,
        chainId: TOKEN.chainId,
        symbol: TOKEN.symbol,
        tokenAddress: TOKEN.address,
        isPrivate: true,
      })
      for (const key of AMOUNT_KEYS) expect(event).not.toHaveProperty(key)
    }
  })

  it("a successful private send reports SendSucceeded without amount or usdAmount", async () => {
    mocks.sendConfidential.mockResolvedValue({
      hash: TX_HASH,
      trxMinedPromise: Promise.resolve(moved()),
    })

    await usePrivateSendRunner()()

    expect(privateFlow.stage).toBe("receipt")
    const payloads = capturedPayloads()
    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toMatchObject({
      type: AnalyticsEventTypes.SendSucceeded,
      isPrivate: true,
      symbol: "G$",
      chainId: 42220,
    })
    for (const payload of payloads) {
      for (const key of AMOUNT_KEYS) expect(payload).not.toHaveProperty(key)
      expect(JSON.stringify(payload)).not.toContain("12.5")
      expect(JSON.stringify(payload)).not.toContain("3.75")
    }
  })

  it("a failed private send reports SendFailed without amount or usdAmount", async () => {
    mocks.sendConfidential.mockRejectedValue(new Error("execution reverted"))

    await usePrivateSendRunner()()

    expect(privateFlow.error).toBe(en.bubble.txErrors.reverted)
    const payloads = capturedPayloads()
    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toMatchObject({
      type: AnalyticsEventTypes.SendFailed,
      isPrivate: true,
    })
    for (const key of AMOUNT_KEYS) expect(payloads[0]).not.toHaveProperty(key)
  })

  it("the payload forwarded to Amplitude has no amount or usdAmount", async () => {
    const { captureEvent } = await vi.importActual<
      typeof import("@/analytics/useAnalytics")
    >("@/analytics/useAnalytics")

    await captureEvent(
      privateSendAnalyticsEvent(AnalyticsEventTypes.SendSucceeded, TOKEN),
    )

    expect(mocks.track).toHaveBeenCalledTimes(1)
    const [name, properties] = mocks.track.mock.calls[0]
    expect(name).toBe(AnalyticsEventTypes.SendSucceeded)
    expect(properties).toEqual({
      chainId: TOKEN.chainId,
      symbol: TOKEN.symbol,
      tokenAddress: TOKEN.address,
      isPrivate: true,
    })
  })

  it("records the private send in Activity under PRIVATE_SENT_METHOD", async () => {
    mocks.sendConfidential.mockResolvedValue({
      hash: TX_HASH,
      trxMinedPromise: Promise.resolve(moved()),
    })

    await usePrivateSendRunner()()

    expect(mocks.addPropagatingTx).toHaveBeenCalledWith(
      expect.objectContaining({ method: PRIVATE_SENT_METHOD, isPrivate: true }),
    )
  })

  it("shows translated progress text for client steps before the first on-chain step", async () => {
    let preparing: string | undefined
    mocks.sendConfidential.mockImplementation(
      async (
        _token: unknown,
        _to: unknown,
        _amount: unknown,
        options: { onStep: (step: { key: "prepareKey" }) => void },
      ) => {
        options.onStep({ key: "prepareKey" })
        preparing = privateFlow.preparing
        return { hash: TX_HASH, trxMinedPromise: Promise.resolve(moved()) }
      },
    )

    await usePrivateSendRunner()()

    expect(preparing).toBe(en.bubble.steps.prepareKey)
  })
})

describe("private send: what the confirmed transfer did", () => {
  it("shows the receipt with a verified amount when the amount was read back", async () => {
    await sendThenSettle(Promise.resolve(moved()))

    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.amountVerified).toBe(true)
    expect(privateFlow.error).toBeUndefined()
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${TX_HASH}`)
    expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.addPropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  it("shows the receipt as unverified when the amount read back is not the amount sent", async () => {
    await sendThenSettle(
      Promise.resolve({ ...moved(), sentAmount: 1_000_000_000_000_000_000n }),
    )

    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.amountVerified).toBe(false)
    expect(privateFlow.error).toBeUndefined()
  })

  it("shows the receipt as unverified when the amount could not be read back", async () => {
    await sendThenSettle(Promise.resolve(unverified()))

    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.amountVerified).toBe(false)
    expect(privateFlow.error).toBeUndefined()
    // Confirmed on chain: the Activity row stays and the send counts as succeeded.
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
    expect(capturedPayloads()).toEqual([
      expect.objectContaining({ type: AnalyticsEventTypes.SendSucceeded }),
    ])
  })

  it.each([
    [
      "moved nothing",
      () => new NothingSentError(),
      en.bubble.privateSend.nothingSentError,
    ],
    [
      "was replaced by another transaction",
      () => new TransactionReplacedError(TX_HASH, OTHER_HASH, "replaced"),
      en.bubble.privateSend.replacedError,
    ],
    [
      "was cancelled",
      () => new TransactionReplacedError(TX_HASH, OTHER_HASH, "cancelled"),
      en.bubble.privateSend.replacedError,
    ],
    [
      "reverted",
      () => new TransactionRevertedError(TX_HASH),
      en.bubble.txErrors.reverted,
    ],
  ])("a transfer that %s is an error, loses its Activity row and can be sent again", async (_name, makeError, message) => {
    await sendThenSettle(Promise.reject(makeError()))

    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.amountVerified).toBeUndefined()
    expect(privateFlow.error).toBe(message)
    expect(privateFlow.confirmationPending).toBe(false)
    expect(privateFlow.statuses.confidentialTransfer).not.toBe("done")
    expect(mocks.removePropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    // The hash is dropped (no dead explorer link), so Retry signs a new transfer.
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
    expect(privateFlow.explorerUrl).toBeUndefined()
    expect(capturedPayloads()).toEqual([
      expect.objectContaining({ type: AnalyticsEventTypes.SendFailed }),
    ])

    mocks.sendConfidential.mockResolvedValue({
      hash: OTHER_HASH,
      trxMinedPromise: Promise.resolve(moved(OTHER_HASH)),
    })
    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).toHaveBeenCalledTimes(2)
    expect(mocks.confirmConfidentialTransfer).not.toHaveBeenCalled()
    expect(privateFlow.stage).toBe("receipt")
    expect(mocks.addPropagatingTx).toHaveBeenLastCalledWith(
      activityRow(OTHER_HASH),
    )
  })

  it("keeps the hash and the Activity row while the transfer is still pending", async () => {
    await broadcastThenTimeOut()

    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${TX_HASH}`)
  })

  it("moves the Activity row when a repriced copy of the transfer was mined", async () => {
    await sendThenSettle(Promise.resolve(moved(OTHER_HASH)))

    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.hashes.confidentialTransfer).toBe(OTHER_HASH)
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${OTHER_HASH}`)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    expect(mocks.addPropagatingTx).toHaveBeenLastCalledWith(
      activityRow(OTHER_HASH),
    )
  })

  it("does not take back an Activity row for a failure before the transfer was broadcast", async () => {
    mocks.sendConfidential.mockRejectedValue(
      new TransactionReplacedError(TX_HASH, OTHER_HASH, "replaced"),
    )

    await usePrivateSendRunner()()

    expect(privateFlow.error).toBe(en.bubble.privateSend.replacedError)
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })
})

describe("private send: Retry after the transfer was broadcast", () => {
  beforeEach(broadcastThenTimeOut)

  /** Retry must only wait for the broadcast hash through the shared verdict; it never signs a second transfer. */
  const expectOnlyConfirmed = () => {
    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
    expect(mocks.confirmConfidentialTransfer).toHaveBeenCalledTimes(1)
    expect(mocks.confirmConfidentialTransfer).toHaveBeenCalledWith(
      BUBBLE_TOKEN,
      RECIPIENT,
      TX_HASH,
      expect.any(Function),
    )
  }

  it("shows the normal receipt when the transfer is verified", async () => {
    mocks.confirmConfidentialTransfer.mockResolvedValue(moved())

    await usePrivateSendRunner()()

    expectOnlyConfirmed()
    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.amountVerified).toBe(true)
    expect(privateFlow.error).toBeUndefined()
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${TX_HASH}`)
    // The row recorded at broadcast is the one that stays: no duplicate, nothing removed.
    expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
    expect(capturedPayloads()).toEqual([
      expect.objectContaining({ type: AnalyticsEventTypes.SendSucceeded }),
    ])
  })

  it("applies the phases the shared confirmation reports", async () => {
    mocks.confirmConfidentialTransfer.mockImplementation(
      async (
        _token: unknown,
        _to: unknown,
        hash: string,
        onPhase: (phase: object) => void,
      ) => {
        expect(privateFlow.statuses.confidentialTransfer).toBe("confirming")
        onPhase({ kind: "confidentialTransfer", status: "verifying", hash })
        expect(privateFlow.statuses.confidentialTransfer).toBe("verifying")
        onPhase({
          kind: "confidentialTransfer",
          status: "done",
          hash,
          fee: 21_000n,
          verified: true,
        })
        return moved()
      },
    )

    await usePrivateSendRunner()()

    expect(privateFlow.statuses.confidentialTransfer).toBe("done")
    expect(privateFlow.fees.confidentialTransfer).toBe(21_000n)
    expect(privateFlow.stage).toBe("receipt")
  })

  it("shows an unverified receipt when the amount cannot be read back", async () => {
    mocks.confirmConfidentialTransfer.mockResolvedValue(unverified())

    await usePrivateSendRunner()()

    expectOnlyConfirmed()
    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.amountVerified).toBe(false)
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  it("is an error, with the Activity row removed, when the transfer moved nothing", async () => {
    mocks.confirmConfidentialTransfer.mockRejectedValue(new NothingSentError())

    await usePrivateSendRunner()()

    expectOnlyConfirmed()
    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.amountVerified).toBeUndefined()
    expect(privateFlow.error).toBe(en.bubble.privateSend.nothingSentError)
    expect(privateFlow.statuses.confidentialTransfer).toBe("failed")
    expect(mocks.removePropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
    expect(capturedPayloads()).toEqual([
      expect.objectContaining({ type: AnalyticsEventTypes.SendFailed }),
    ])
  })

  it.each([
    "replaced",
    "cancelled",
  ] as const)("is an error, with the Activity row removed, when the transfer was %s by another transaction", async (reason) => {
    mocks.confirmConfidentialTransfer.mockRejectedValue(
      new TransactionReplacedError(TX_HASH, OTHER_HASH, reason),
    )

    await usePrivateSendRunner()()

    expectOnlyConfirmed()
    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.amountVerified).toBeUndefined()
    expect(privateFlow.error).toBe(en.bubble.privateSend.replacedError)
    expect(mocks.removePropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    // The replaced hash will never exist on chain: no explorer link, and the next Retry sends afresh.
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
    expect(privateFlow.explorerUrl).toBeUndefined()
    expect(capturedPayloads()).toEqual([
      expect.objectContaining({ type: AnalyticsEventTypes.SendFailed }),
    ])
  })

  it("is an error, with the Activity row removed, when the transfer reverted", async () => {
    mocks.confirmConfidentialTransfer.mockRejectedValue(
      new TransactionRevertedError(TX_HASH),
    )

    await usePrivateSendRunner()()

    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.error).toBe(en.bubble.txErrors.reverted)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
  })

  it("never re-sends blind when the mined transaction is not recognisable as this transfer", async () => {
    mocks.confirmConfidentialTransfer.mockRejectedValue(
      new ConfidentialTransferMismatchError(OTHER_HASH, "eventMissing"),
    )

    await usePrivateSendRunner()()

    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.error).toBe(en.bubble.privateSend.mismatchError)
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    // The mined hash is kept for the explorer link, and another Retry checks it again instead of signing.
    expect(privateFlow.hashes.confidentialTransfer).toBe(OTHER_HASH)
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${OTHER_HASH}`)

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
    expect(mocks.confirmConfidentialTransfer).toHaveBeenLastCalledWith(
      BUBBLE_TOKEN,
      RECIPIENT,
      OTHER_HASH,
      expect.any(Function),
    )
  })

  it("keeps waiting on the same hash, row untouched, when it is still pending", async () => {
    mocks.confirmConfidentialTransfer.mockRejectedValue(confirmationTimeout())

    await usePrivateSendRunner()()

    expectOnlyConfirmed()
    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.error).toBe(en.bubble.txErrors.confirmationTimeout)
    expect(privateFlow.hashes.confidentialTransfer).toBe(TX_HASH)
    expect(privateFlow.confirmationPending).toBe(true)
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  it("Back clears the Send form, so the same transfer is not one Confirm away from a second signature", () => {
    resetPrivateFlow()

    expect(mocks.resetFormData).toHaveBeenCalledTimes(1)
    expect(privateFlow.stage).toBe("form")
    expect(privateFlow.hashes).toEqual({})
  })
})

describe("private send: Back from a failed send", () => {
  it("keeps the Send form when nothing was broadcast", async () => {
    await sendThenSettle(Promise.reject(new NothingSentError()))
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()

    resetPrivateFlow()

    expect(mocks.resetFormData).not.toHaveBeenCalled()
    expect(privateFlow.stage).toBe("form")
  })

  it("keeps the Send form when backing out of Review", () => {
    openPrivateReview()

    resetPrivateFlow()

    expect(mocks.resetFormData).not.toHaveBeenCalled()
  })
})

describe("private send: logout or account switch mid-flow (run epoch)", () => {
  const INITIAL = {
    stage: "form",
    isRunning: false,
    summary: undefined,
    statuses: {},
    hashes: {},
    unconfirmedTransferHash: undefined,
    fees: {},
    seenKinds: [],
    preparing: undefined,
    error: undefined,
    confirmationPending: false,
    explorerUrl: undefined,
    amountVerified: undefined,
  }
  const expectUntouched = () => {
    expect(privateFlow).toEqual(INITIAL)
    expect(mocks.captureEvent).not.toHaveBeenCalled()
    expect(mocks.refreshSodaBalances).not.toHaveBeenCalled()
  }

  type SendOptions = {
    onStep: (step: { key: "prepareKey" }) => void
    onPhase: (phase: object) => void
  }
  /** A send whose signing step is in flight; returns its client callbacks and the handle to finish it. */
  const startSend = () => {
    const sending = deferred<object>()
    let options!: SendOptions
    mocks.sendConfidential.mockImplementation(
      (_token: unknown, _to: unknown, _amount: unknown, opts: SendOptions) => {
        options = opts
        return sending.promise
      },
    )
    const run = usePrivateSendRunner()()
    expect(privateFlow.isRunning).toBe(true)
    return { run, sending, options: () => options }
  }

  it("abandonPrivateFlow resets the flow even while a step is running", () => {
    startSend()
    resetPrivateFlow()
    expect(privateFlow.isRunning).toBe(true)

    abandonPrivateFlow()

    expect(privateFlow).toEqual(INITIAL)
  })

  it("clears the Send form only when the flow had left it", () => {
    abandonPrivateFlow()
    expect(mocks.resetFormData).not.toHaveBeenCalled()

    openPrivateReview()
    abandonPrivateFlow()

    expect(mocks.resetFormData).toHaveBeenCalledTimes(1)
    expect(privateFlow.stage).toBe("form")
  })

  it("a send still signing after logout records nothing and shows nothing", async () => {
    const { run, sending, options } = startSend()

    abandonPrivateFlow()
    options().onStep({ key: "prepareKey" })
    options().onPhase({ kind: "confidentialTransfer", status: "signing" })
    options().onPhase({
      kind: "confidentialTransfer",
      status: "confirming",
      hash: TX_HASH,
    })
    sending.resolve({
      hash: TX_HASH,
      trxMinedPromise: Promise.resolve(moved()),
    })
    await run

    expectUntouched()
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  it("a send that fails after logout does not surface its error", async () => {
    const { run, sending } = startSend()

    abandonPrivateFlow()
    sending.reject(new Error("Unlock your private balance first."))
    await run

    expectUntouched()
  })

  it.each([
    ["confirms", () => Promise.resolve(moved())],
    ["confirms unverified", () => Promise.resolve(unverified())],
    ["moved nothing", () => Promise.reject(new NothingSentError())],
    [
      "was replaced",
      () =>
        Promise.reject(
          new TransactionReplacedError(TX_HASH, OTHER_HASH, "replaced"),
        ),
    ],
  ])("a transfer that %s after logout leaves the next session alone", async (_name, settle) => {
    const mined = deferred<unknown>()
    const run = sendThenSettle(mined.promise)
    await vi.waitFor(() =>
      expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1),
    )
    mocks.addPropagatingTx.mockClear()

    abandonPrivateFlow()
    settle().then(mined.resolve, mined.reject)
    await run

    expectUntouched()
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  it.each([
    ["confirms", () => Promise.resolve(moved())],
    ["moved nothing", () => Promise.reject(new NothingSentError())],
  ])("a Retry whose transfer %s after logout leaves the next session alone", async (_name, settle) => {
    await broadcastThenTimeOut()
    mocks.addPropagatingTx.mockClear()
    mocks.refreshSodaBalances.mockClear()
    const confirming = deferred<unknown>()
    mocks.confirmConfidentialTransfer.mockReturnValue(confirming.promise)
    const retry = usePrivateSendRunner()()
    expect(privateFlow.statuses.confidentialTransfer).toBe("confirming")

    abandonPrivateFlow()
    settle().then(confirming.resolve, confirming.reject)
    await retry

    expectUntouched()
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
  })

  describe("the entry stored for the sender at broadcast", () => {
    /** A transfer broadcast in the sender's session, which then ends before the transfer settles. */
    const broadcastThenLogOut = async () => {
      const mined = deferred<unknown>()
      const run = sendThenSettle(mined.promise)
      await vi.waitFor(() =>
        expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1),
      )
      abandonPrivateFlow()
      return { mined, run }
    }

    it.each([
      ["moved nothing", () => new NothingSentError()],
      ["reverted", () => new TransactionRevertedError(TX_HASH)],
      [
        "was replaced",
        () => new TransactionReplacedError(TX_HASH, OTHER_HASH, "replaced"),
      ],
    ])("is removed when the transfer %s after logout, without touching the next session", async (_name, failure) => {
      const { mined, run } = await broadcastThenLogOut()
      mined.reject(failure())
      await run

      expect(mocks.removeLocalActivity).toHaveBeenCalledTimes(1)
      expect(mocks.removeLocalActivity).toHaveBeenCalledWith(
        activityRow(TX_HASH),
      )
      expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
      expectUntouched()
    })

    it.each([
      ["is still pending", () => confirmationTimeout()],
      ["cannot be read", () => new Error("failed to fetch")],
    ])("stays when the transfer %s after logout: it may have gone through", async (_name, failure) => {
      const { mined, run } = await broadcastThenLogOut()
      mined.reject(failure())
      await run

      expect(mocks.removeLocalActivity).not.toHaveBeenCalled()
      expectUntouched()
    })

    it("stays when the transfer confirms after logout", async () => {
      const { mined, run } = await broadcastThenLogOut()
      mined.resolve(moved())
      await run

      expect(mocks.removeLocalActivity).not.toHaveBeenCalled()
      expect(mocks.saveLocalActivity).not.toHaveBeenCalled()
      expectUntouched()
    })

    it("moves to the mined hash when a repriced copy confirms after logout", async () => {
      const { mined, run } = await broadcastThenLogOut()
      mocks.addPropagatingTx.mockClear()
      mined.resolve(moved(OTHER_HASH))
      await run

      expect(mocks.removeLocalActivity).toHaveBeenCalledWith(
        activityRow(TX_HASH),
      )
      expect(mocks.saveLocalActivity).toHaveBeenCalledWith(
        activityRow(OTHER_HASH),
      )
      expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
      expect(mocks.removePropagatingTx).not.toHaveBeenCalled()
      expectUntouched()
    })
  })

  it("the previous session's run cannot end or overwrite the next session's run", async () => {
    const previous = startSend()
    abandonPrivateFlow()

    // The next account starts its own send in the same tab while the old one is still in flight.
    const next = startSend()
    next.options().onPhase({ kind: "confidentialTransfer", status: "signing" })

    previous.options().onPhase({ kind: "wrap", status: "signing" })
    previous.sending.reject(new Error("execution reverted"))
    await previous.run

    expect(privateFlow.isRunning).toBe(true)
    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.error).toBeUndefined()
    expect(privateFlow.statuses).toEqual({ confidentialTransfer: "signing" })
    expect(mocks.captureEvent).not.toHaveBeenCalled()

    next.sending.resolve({
      hash: OTHER_HASH,
      trxMinedPromise: Promise.resolve(moved(OTHER_HASH)),
    })
    await next.run

    expect(privateFlow.stage).toBe("receipt")
    expect(privateFlow.isRunning).toBe(false)
    expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.addPropagatingTx).toHaveBeenCalledWith(activityRow(OTHER_HASH))
  })
})

type Phase = {
  kind: "approve" | "wrap" | "confidentialTransfer"
  status: "signing" | "confirming" | "done"
  hash?: string
}
type PhaseOptions = { onPhase: (phase: Phase) => void }

/** A send that reports `phases` and then fails with `error`. */
const sendFailsAfter = (phases: Phase[], error: unknown) =>
  mocks.sendConfidential.mockImplementationOnce(
    async (
      _token: unknown,
      _to: unknown,
      _amount: unknown,
      { onPhase }: PhaseOptions,
    ) => {
      for (const phase of phases) onPhase(phase)
      throw error
    },
  )

const sendSucceeds = () =>
  mocks.sendConfidential.mockResolvedValue({
    hash: OTHER_HASH,
    trxMinedPromise: Promise.resolve(moved(OTHER_HASH)),
  })

describe("private send: Retry after a transfer whose broadcast outcome is unknown", () => {
  /** The transfer was signed; the broadcast failed and the node could not be shown to know it. */
  const signThenLoseBroadcast = async () => {
    sendFailsAfter(
      [{ kind: "confidentialTransfer", status: "signing" }],
      new BroadcastOutcomeUnknownError(TX_HASH, new Error("failed to fetch")),
    )
    await usePrivateSendRunner()()
    expect(privateFlow.unconfirmedTransferHash).toBe(TX_HASH)
    // Not known to be broadcast: no hash to wait on, no Activity row.
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
    expect(privateFlow.statuses.confidentialTransfer).toBe("failed")
    expect(privateFlow.error).toBe(en.bubble.txErrors.network)
    // The user can check the transfer that may have been sent.
    expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${TX_HASH}`)
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    mocks.sendConfidential.mockClear()
  }

  /** `ensureBroadcast` could not settle the transaction: nothing shows whether it is live. */
  const unsettled = () => new BroadcastOutcomeUnknownError(TX_HASH, undefined)

  it("settles the signed transfer and waits for it instead of signing another", async () => {
    await signThenLoseBroadcast()
    mocks.confirmConfidentialTransfer.mockResolvedValue(moved())

    await usePrivateSendRunner()()

    expect(mocks.ensureBroadcast).toHaveBeenCalledWith(TX_HASH)
    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(mocks.confirmConfidentialTransfer).toHaveBeenCalledWith(
      BUBBLE_TOKEN,
      RECIPIENT,
      TX_HASH,
      expect.any(Function),
    )
    expect(mocks.addPropagatingTx).toHaveBeenCalledTimes(1)
    expect(mocks.addPropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    expect(privateFlow.unconfirmedTransferHash).toBeUndefined()
    expect(privateFlow.stage).toBe("receipt")
  })

  it("never signs a second transfer while the first cannot be settled, however often Retry runs", async () => {
    await signThenLoseBroadcast()
    // One backend not knowing the hash proves nothing: the client reports that it could not settle it.
    mocks.ensureBroadcast.mockRejectedValue(unsettled())

    const retry = usePrivateSendRunner()
    for (let attempt = 0; attempt < 3; attempt++) {
      await retry()

      expect(mocks.sendConfidential).not.toHaveBeenCalled()
      expect(mocks.confirmConfidentialTransfer).not.toHaveBeenCalled()
      expect(privateFlow.unconfirmedTransferHash).toBe(TX_HASH)
      expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
      expect(privateFlow.statuses.confidentialTransfer).toBe("failed")
      expect(privateFlow.error).toBe(en.bubble.privateSend.unsettledError)
      expect(privateFlow.explorerUrl).toBe(`https://celoscan.io/tx/${TX_HASH}`)
      expect(privateFlow.stage).toBe("progress")
      expect(privateFlow.isRunning).toBe(false)
    }
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()

    // The transfer turns out to have been mined: the next Retry adopts it.
    mocks.ensureBroadcast.mockResolvedValue(undefined)
    mocks.confirmConfidentialTransfer.mockResolvedValue(moved())

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(privateFlow.unconfirmedTransferHash).toBeUndefined()
    expect(privateFlow.hashes.confidentialTransfer).toBe(TX_HASH)
    expect(privateFlow.stage).toBe("receipt")
  })

  it.each([
    [
      "was replaced",
      () => new TransactionReplacedError(TX_HASH, OTHER_HASH, "replaced"),
    ],
    ["reverted", () => new TransactionRevertedError(TX_HASH)],
    ["moved nothing", () => new NothingSentError()],
  ])("signs the transfer again only once the first one is final and void: it %s", async (_name, failure) => {
    await signThenLoseBroadcast()
    mocks.confirmConfidentialTransfer.mockRejectedValue(failure())

    await usePrivateSendRunner()()

    // This run only settled the first transfer; it is now known not to have happened.
    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(privateFlow.unconfirmedTransferHash).toBeUndefined()
    expect(privateFlow.hashes.confidentialTransfer).toBeUndefined()
    expect(mocks.removePropagatingTx).toHaveBeenCalledWith(activityRow(TX_HASH))
    mocks.ensureBroadcast.mockClear()
    sendSucceeds()

    await usePrivateSendRunner()()

    expect(mocks.ensureBroadcast).not.toHaveBeenCalled()
    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
    expect(privateFlow.hashes.confidentialTransfer).toBe(OTHER_HASH)
    expect(privateFlow.stage).toBe("receipt")
  })

  it("signs nothing and keeps the hash when settling fails on the network", async () => {
    await signThenLoseBroadcast()
    mocks.ensureBroadcast.mockRejectedValue(new Error("failed to fetch"))

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(mocks.confirmConfidentialTransfer).not.toHaveBeenCalled()
    expect(privateFlow.unconfirmedTransferHash).toBe(TX_HASH)
    expect(privateFlow.error).toBe(en.bubble.txErrors.network)
    expect(privateFlow.stage).toBe("progress")
  })

  it("Back clears the Send form: the signed transfer may still go through", async () => {
    await signThenLoseBroadcast()

    resetPrivateFlow()

    expect(mocks.resetFormData).toHaveBeenCalledTimes(1)
    expect(privateFlow.unconfirmedTransferHash).toBeUndefined()
  })

  it("stops when the session ends while the transfer is being settled", async () => {
    await signThenLoseBroadcast()
    const settling = deferred<void>()
    mocks.ensureBroadcast.mockReturnValue(settling.promise)
    const retry = usePrivateSendRunner()()

    abandonPrivateFlow()
    settling.resolve()
    await retry

    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(mocks.confirmConfidentialTransfer).not.toHaveBeenCalled()
    expect(mocks.addPropagatingTx).not.toHaveBeenCalled()
    expect(privateFlow.stage).toBe("form")
  })
})

describe("private send: Retry with an approval or shield left unconfirmed", () => {
  const WRAP_HASH = `0x${"ef".repeat(32)}` as const
  const MINED_WRAP_HASH = `0x${"12".repeat(32)}` as const

  /** The shield was broadcast and its confirmation timed out. */
  const shieldThenTimeOut = async () => {
    sendFailsAfter(
      [
        { kind: "wrap", status: "signing" },
        { kind: "wrap", status: "confirming", hash: WRAP_HASH },
      ],
      confirmationTimeout(),
    )
    await usePrivateSendRunner()()
    expect(privateFlow.hashes.wrap).toBe(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("failed")
    mocks.sendConfidential.mockClear()
  }

  it("confirms the pending shield before the client reads the balances again", async () => {
    await shieldThenTimeOut()
    const confirming = deferred<object>()
    mocks.confirmTransaction.mockReturnValue(confirming.promise)
    sendSucceeds()

    const retry = usePrivateSendRunner()()
    await vi.waitFor(() =>
      expect(mocks.confirmTransaction).toHaveBeenCalledWith(WRAP_HASH),
    )
    expect(mocks.ensureBroadcast).toHaveBeenCalledWith(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("confirming")
    // Nothing is read or signed while the shield is still pending.
    expect(mocks.sendConfidential).not.toHaveBeenCalled()

    confirming.resolve({
      receipt: { transactionHash: MINED_WRAP_HASH },
      fee: 7n,
    })
    await retry

    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
    expect(privateFlow.statuses.wrap).toBe("done")
    expect(privateFlow.hashes.wrap).toBe(MINED_WRAP_HASH)
    expect(privateFlow.fees.wrap).toBe(7n)
    expect(privateFlow.stage).toBe("receipt")
  })

  it("does not send while the shield is still pending", async () => {
    await shieldThenTimeOut()
    mocks.confirmTransaction.mockRejectedValue(confirmationTimeout())

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(privateFlow.hashes.wrap).toBe(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("failed")
    expect(privateFlow.error).toBe(en.bubble.txErrors.confirmationTimeout)
  })

  it.each([
    ["reverted", () => new TransactionRevertedError(WRAP_HASH)],
    [
      "was replaced",
      () => new TransactionReplacedError(WRAP_HASH, OTHER_HASH, "replaced"),
    ],
  ])("lets the client shield again when the pending shield %s", async (_name, failure) => {
    await shieldThenTimeOut()
    mocks.confirmTransaction.mockRejectedValue(failure())
    sendSucceeds()

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
    expect(privateFlow.hashes.wrap).toBeUndefined()
    expect(privateFlow.stage).toBe("receipt")
  })

  it("never shields a second time while the first shield cannot be settled", async () => {
    await shieldThenTimeOut()
    // "Not known" from one backend proves nothing: the shield may be pending elsewhere, or already mined.
    mocks.ensureBroadcast.mockRejectedValue(
      new BroadcastOutcomeUnknownError(WRAP_HASH, undefined),
    )

    await usePrivateSendRunner()()

    expect(mocks.ensureBroadcast).toHaveBeenCalledWith(WRAP_HASH)
    expect(mocks.confirmTransaction).not.toHaveBeenCalled()
    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(privateFlow.hashes.wrap).toBe(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("failed")
    expect(privateFlow.error).toBe(en.bubble.privateSend.unsettledError)
  })

  it("keeps a shield hash when settling fails, and settles it on the next Retry", async () => {
    await shieldThenTimeOut()
    mocks.ensureBroadcast.mockRejectedValueOnce(new Error("failed to fetch"))

    await usePrivateSendRunner()()

    expect(mocks.sendConfidential).not.toHaveBeenCalled()
    expect(privateFlow.hashes.wrap).toBe(WRAP_HASH)
    expect(privateFlow.error).toBe(en.bubble.txErrors.network)

    // The shield was pending on another node all along and has since been mined.
    mocks.confirmTransaction.mockResolvedValue({
      receipt: { transactionHash: WRAP_HASH },
      fee: 7n,
    })
    sendSucceeds()

    await usePrivateSendRunner()()

    expect(mocks.confirmTransaction).toHaveBeenCalledWith(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("done")
    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
  })

  it("a shield the client signs again, after the first one reverted, takes its place", async () => {
    await shieldThenTimeOut()
    mocks.confirmTransaction.mockRejectedValue(
      new TransactionRevertedError(WRAP_HASH),
    )
    sendFailsAfter(
      [
        { kind: "wrap", status: "signing" },
        { kind: "wrap", status: "confirming", hash: MINED_WRAP_HASH },
      ],
      confirmationTimeout(),
    )

    await usePrivateSendRunner()()

    expect(privateFlow.hashes.wrap).toBe(MINED_WRAP_HASH)
  })

  it("Back clears the Send form while a shield is still pending: its hash is dropped with the flow", async () => {
    await shieldThenTimeOut()

    resetPrivateFlow()

    expect(mocks.resetFormData).toHaveBeenCalledTimes(1)
    expect(privateFlow.hashes.wrap).toBeUndefined()
  })

  it("Back clears the Send form after a shield whose broadcast outcome is unknown", async () => {
    sendFailsAfter(
      [{ kind: "wrap", status: "signing" }],
      new BroadcastOutcomeUnknownError(WRAP_HASH, new Error("failed to fetch")),
    )
    await usePrivateSendRunner()()

    resetPrivateFlow()

    expect(mocks.resetFormData).toHaveBeenCalledTimes(1)
  })

  it("Back keeps the Send form when every broadcast step is confirmed", async () => {
    sendFailsAfter(
      [
        { kind: "wrap", status: "confirming", hash: WRAP_HASH },
        { kind: "wrap", status: "done", hash: WRAP_HASH },
        { kind: "confidentialTransfer", status: "signing" },
      ],
      new Error("user rejected the request"),
    )
    await usePrivateSendRunner()()

    resetPrivateFlow()

    expect(mocks.resetFormData).not.toHaveBeenCalled()
  })

  it("keeps the hash of a shield whose broadcast outcome is unknown, and settles it on Retry", async () => {
    sendFailsAfter(
      [{ kind: "wrap", status: "signing" }],
      new BroadcastOutcomeUnknownError(WRAP_HASH, new Error("failed to fetch")),
    )
    await usePrivateSendRunner()()
    expect(privateFlow.hashes.wrap).toBe(WRAP_HASH)
    expect(privateFlow.unconfirmedTransferHash).toBeUndefined()
    mocks.sendConfidential.mockClear()
    mocks.confirmTransaction.mockResolvedValue({
      receipt: { transactionHash: WRAP_HASH },
      fee: 7n,
    })
    sendSucceeds()

    await usePrivateSendRunner()()

    expect(mocks.ensureBroadcast).toHaveBeenCalledWith(WRAP_HASH)
    expect(mocks.confirmTransaction).toHaveBeenCalledWith(WRAP_HASH)
    expect(privateFlow.statuses.wrap).toBe("done")
    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
  })

  it("leaves a confirmed shield alone", async () => {
    sendFailsAfter(
      [
        { kind: "wrap", status: "confirming", hash: WRAP_HASH },
        { kind: "wrap", status: "done", hash: WRAP_HASH },
        { kind: "confidentialTransfer", status: "signing" },
      ],
      new Error("user rejected the request"),
    )
    await usePrivateSendRunner()()
    mocks.sendConfidential.mockClear()
    sendSucceeds()

    await usePrivateSendRunner()()

    expect(mocks.ensureBroadcast).not.toHaveBeenCalled()
    expect(mocks.confirmTransaction).not.toHaveBeenCalled()
    expect(mocks.sendConfidential).toHaveBeenCalledTimes(1)
  })
})
