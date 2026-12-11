import { ref } from "valtio"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: (fn: unknown) => fn,
}))

vi.mock("valtio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("valtio")>()),
  useSnapshot: (store: unknown) => store,
}))

vi.mock("swr/immutable", () => ({
  default: (key: unknown) => {
    if (!Array.isArray(key)) return {}
    if (key.includes("estimateTypeAndFees")) {
      return { data: { type: 0, gasPrice: BigInt(1) } }
    }
    if (key.includes("estimateGasLimit")) return { data: BigInt(21_000) }
    return { data: { chainId: 42220, to: address } }
  },
}))

vi.mock("ethers-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ethers-utils")>()),
  sendTx: vi.fn(),
}))

vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: () => ({ isValidAddress: () => true }),
}))

vi.mock("@/login", () => ({
  useSessionContext: vi.fn(),
}))

vi.mock("@/tokens/utils", () => ({
  mulWithTokenBalanceUsdPrice: vi.fn(),
}))

vi.mock("./form", () => ({
  useFormSnapshot: vi.fn(),
}))

vi.mock("./transaction", () => ({
  useAmountLimits: vi.fn(),
  useAmountUnits: vi.fn(),
  useSelectedTokens: vi.fn(),
  useBroadcastRequest: vi.fn(),
  useBroadcastOptions: vi.fn(),
  useGasLimit: vi.fn(),
  useIsTransactionValid: vi.fn(),
}))

vi.mock("@/stores/transactionHistoryStore", () => ({
  activityHistoryStore: {
    addPropagatingTx: vi.fn(),
    getCurrentAccountToken: vi.fn(() => 2),
    replacePropagatingTx: vi.fn(),
    removePropagatingTx: vi.fn(),
    confirmPropagatingTx: vi.fn(),
    recordVerifiedSubmission: vi.fn(),
  },
}))

import { sendTx } from "ethers-utils"
import { useSessionContext } from "@/login"
import { sessionState } from "@/login/context/SessionContext/state"
import type { ISignerSession } from "@/login/types"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"

import { handleTrxMinedOutcome, useSubmitTransaction } from "./evmTransaction"
import { useFormSnapshot } from "./form"
import {
  useAmountLimits,
  useAmountUnits,
  useSelectedTokens,
} from "./transaction"

const address = "0x1111111111111111111111111111111111111111"

describe("handleTrxMinedOutcome", () => {
  const chainId = 42220
  const initialHash = "0xinitialhash"
  const accountToken = 1

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("(a) keeps propagating entry when trxMinedPromise rejects with a generic tracking error", async () => {
    const trackingError = new Error("Transaction was not found after 5 retries")
    const trxMinedPromise = Promise.reject(trackingError)

    await handleTrxMinedOutcome(
      trxMinedPromise,
      chainId,
      initialHash,
      accountToken,
    )

    expect(activityHistoryStore.removePropagatingTx).not.toHaveBeenCalled()
  })

  it("records verified metadata for the submitting account before mining settles", async () => {
    const mining = Promise.withResolvers<null>()
    const submission = {
      hash: initialHash,
      chainId,
      from: "0xsender",
      nonce: 0,
    }
    const verified = Promise.resolve(submission)
    const outcome = handleTrxMinedOutcome(
      mining.promise,
      chainId,
      initialHash,
      accountToken,
      verified,
    )
    await verified
    expect(activityHistoryStore.recordVerifiedSubmission).toHaveBeenCalledWith(
      submission,
      accountToken,
    )
    mining.resolve(null)
    await outcome
  })

  it("(b) removes propagating entry when trxMinedPromise rejects with a cancellation error", async () => {
    const cancelError = Object.assign(new Error("transaction cancelled"), {
      code: "TRANSACTION_REPLACED",
      reason: "cancelled",
    })
    const trxMinedPromise = Promise.reject(cancelError)

    await handleTrxMinedOutcome(
      trxMinedPromise,
      chainId,
      initialHash,
      accountToken,
    )

    expect(activityHistoryStore.removePropagatingTx).toHaveBeenCalledWith(
      chainId,
      initialHash,
      accountToken,
    )
  })

  it("replaces propagating entry when trxMinedPromise resolves with a speed-up receipt", async () => {
    const replacementReceipt = {
      hash: "0xspeeduphash",
    } as import("ethers/providers").TransactionReceipt
    const trxMinedPromise = Promise.resolve(replacementReceipt)

    await handleTrxMinedOutcome(
      trxMinedPromise,
      chainId,
      initialHash,
      accountToken,
    )

    expect(activityHistoryStore.replacePropagatingTx).toHaveBeenCalledWith(
      chainId,
      initialHash,
      "0xspeeduphash",
      accountToken,
    )
    expect(activityHistoryStore.confirmPropagatingTx).toHaveBeenCalledWith(
      chainId,
      "0xspeeduphash",
      accountToken,
    )
  })
})

describe("Send approval scope", () => {
  const session = ref<ISignerSession>({
    type: "BROWSER",
    sessionOrigin: "unit-test",
    signer: {
      EVM: {
        address,
        signMessage: vi.fn(),
        signTypedData: vi.fn(),
        signTransaction: vi.fn(),
      },
    },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    sessionState.session = session
    vi.mocked(useSessionContext).mockReturnValue({
      signer: session.signer,
      isLoading: false,
      setSession: vi.fn(),
    })
    const token = { chainId: 42220, address, decimals: 18 }
    vi.mocked(useSelectedTokens).mockReturnValue({
      selectedToken: token,
      selectedNativeToken: token,
      selectedTokenBalance: { amount: "100" },
      selectedNativeTokenBalance: { amount: "100" },
      isSelectedTokenERC20: false,
    } as ReturnType<typeof useSelectedTokens>)
    vi.mocked(useFormSnapshot).mockReturnValue({
      toAddress: address,
      tokenId: { chainId: token.chainId, address },
      amountInCrypto: "1",
    } as ReturnType<typeof useFormSnapshot>)
    vi.mocked(useAmountUnits).mockReturnValue(BigInt(1))
    vi.mocked(useAmountLimits).mockReturnValue({
      maxAmount: "100",
      minAmount: "0.01",
    } as ReturnType<typeof useAmountLimits>)
    vi.mocked(sendTx).mockImplementation(
      async (
        _signer,
        _gas,
        _request,
        _options,
        _usePendingNonce,
        assertActive,
      ) => {
        assertActive?.()
        return { hash: "0xmock", trxMinedPromise: Promise.resolve(null) }
      },
    )
  })

  afterEach(() => {
    sessionState.session = null
  })

  it("rejects a stale approval even if the next session has the same address", async () => {
    const submit = useSubmitTransaction()
    sessionState.session = ref({ ...session })

    await expect(submit({ session, accountToken: 1 })).rejects.toThrow(
      "GoodWallet session changed",
    )
    expect(activityHistoryStore.addPropagatingTx).not.toHaveBeenCalled()
  })

  it("uses the approval's Activity token, not the token at callback time", async () => {
    await useSubmitTransaction()({ session, accountToken: 1 })

    expect(
      activityHistoryStore.addPropagatingTx,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ hash: "0xmock", from: address }),
      1,
    )
  })
})
