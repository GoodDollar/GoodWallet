import { beforeEach, describe, expect, it, vi } from "vitest"

import { AnalyticsEventTypes } from "@/analytics/types"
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
  sendConfidential: vi.fn(),
}))

vi.mock("@/analytics/useAnalytics", () => ({
  captureEvent: mocks.captureEvent,
}))
vi.mock("@amplitude/analytics-browser", () => ({ track: mocks.track }))
vi.mock("@/stores/trackingPreferencesStore", () => ({
  trackingPreferences: { Amplitude: "granted" },
}))
vi.mock("@/stores/transactionHistoryStore", () => ({
  activityHistoryStore: { addPropagatingTx: mocks.addPropagatingTx },
}))
vi.mock("@/hooks/useTokenBalances", () => ({
  useTokenBalances: () => ({ mutateBalancesForChain: vi.fn() }),
}))
vi.mock("ethers-utils", () => ({
  normalizeEvmAddress: (address: string) => address,
}))
vi.mock("@/lib/soda/client", () => ({
  NothingSentError: class NothingSentError extends Error {},
}))
vi.mock("@/lib/soda/useSodaBalances", () => ({
  refreshSodaBalances: vi.fn(),
}))
vi.mock("@/translations", () => ({
  useTranslation: () => ({ translations: en }),
}))

const SENDER = "0x1111111111111111111111111111111111111111"
const RECIPIENT = "0x2222222222222222222222222222222222222222"
const TX_HASH = `0x${"ab".repeat(32)}`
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
    bubbleToken: { underlyingSymbol: "G$" },
    soda: {
      client: {
        network: { nativeSymbol: "CELO" },
        sendConfidential: mocks.sendConfidential,
        explorerTxUrl: (hash: string) => `https://celoscan.io/tx/${hash}`,
      },
    },
  }),
}))

import {
  privateFlow,
  privateSendAnalyticsEvent,
  resetPrivateFlow,
  usePrivateSendRunner,
} from "./privateSend"

const AMOUNT_KEYS = ["amount", "usdAmount"]

const capturedPayloads = () =>
  mocks.captureEvent.mock.calls.map(([event]) => event as object)

beforeEach(() => {
  vi.clearAllMocks()
  resetPrivateFlow()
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
      trxMinedPromise: Promise.resolve(),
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
    vi.spyOn(console, "error").mockImplementation(() => {})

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
      trxMinedPromise: Promise.resolve(),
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
        return { hash: TX_HASH, trxMinedPromise: Promise.resolve() }
      },
    )

    await usePrivateSendRunner()()

    expect(preparing).toBe(en.bubble.steps.prepareKey)
  })
})
