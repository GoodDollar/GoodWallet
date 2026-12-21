import { useCallback } from "react"
import { proxy, useSnapshot } from "valtio"
import type { Hash } from "viem"

import { normalizeEvmAddress } from "ethers-utils"
import { type AnalyticsEvent, AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { describeBubbleStep } from "@/components/Bubble/bubbleSteps"
import { classifyTxError, toFriendlyTxError } from "@/components/Utils/txErrors"
import { TxDirection } from "@/hooks/useLedger/types"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import {
  NothingSentError,
  type PrivateSendPhase,
  type PrivateSendStepKind,
} from "@/lib/soda/client"
import { refreshSodaBalances } from "@/lib/soda/useSodaBalances"
import { useSessionContext } from "@/login"
import { PRIVATE_SENT_METHOD } from "@/stores/localActivity"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"
import { useTranslation } from "@/translations"

import { useFormSnapshot } from "./form"
import {
  useAmountUnits,
  usePrivateSendState,
  useSelectedTokens,
} from "./transaction"

export type PrivateFlowStage = "form" | "review" | "progress" | "receipt"

export type PrivateStepStatus =
  | "upNext"
  | "signing"
  | "confirming"
  | "verifying"
  | "done"
  | "failed"

/** A step that is running right now (spinner, highlighted row). */
export const isRunningStatus = (status: PrivateStepStatus | undefined) =>
  status === "signing" || status === "confirming" || status === "verifying"

/** What the Review / Progress / Receipt screens show, frozen when the user confirms. */
export type PrivateSendSummary = {
  chainId: number
  symbol: string
  nativeSymbol: string
  amountText: string
  fiatText: string | undefined
  shieldAmountText: string | undefined
  recipientText: string
  fromText: string
  networkName: string
  /** Expected fee from the review, e.g. "≈ 0.08 CELO ($0.03)". */
  feeText: string | undefined
  /** For the receipt's actual fee: native token decimals and USD price. */
  nativeDecimals: number
  nativePriceUsd: number | undefined
  /** Step kinds the plan expects, in order. */
  plannedKinds: PrivateSendStepKind[]
}

type PrivateFlowState = {
  stage: PrivateFlowStage
  isRunning: boolean
  summary: PrivateSendSummary | undefined
  statuses: Partial<Record<PrivateSendStepKind, PrivateStepStatus>>
  hashes: Partial<Record<PrivateSendStepKind, Hash>>
  /** Native units each confirmed step paid (`gasUsed × effectiveGasPrice`). */
  fees: Partial<Record<PrivateSendStepKind, bigint>>
  /** Kinds reported at runtime (can include an approval the plan did not expect). */
  seenKinds: PrivateSendStepKind[]
  /** Free-form status before the first on-chain step (e.g. unlocking the private balance). */
  preparing: string | undefined
  /** Human-readable failure message; never a raw RPC payload. */
  error: string | undefined
  explorerUrl: string | undefined
}

const initialState = (): PrivateFlowState => ({
  stage: "form",
  isRunning: false,
  summary: undefined,
  statuses: {},
  hashes: {},
  fees: {},
  seenKinds: [],
  preparing: undefined,
  error: undefined,
  explorerUrl: undefined,
})

export const privateFlow = proxy<PrivateFlowState>(initialState())

export const usePrivateFlow = () => useSnapshot(privateFlow)

export const openPrivateReview = () => {
  if (privateFlow.isRunning) return
  privateFlow.stage = "review"
  privateFlow.error = undefined
}

/** Back to the Send form (the form keeps its values); ignored while a step is running. */
export const resetPrivateFlow = () => {
  if (privateFlow.isRunning) return
  Object.assign(privateFlow, initialState())
}

const applyPhase = ({ kind, status, hash, fee }: PrivateSendPhase) => {
  privateFlow.preparing = undefined
  if (!privateFlow.seenKinds.includes(kind)) privateFlow.seenKinds.push(kind)
  privateFlow.statuses[kind] = status
  if (hash) privateFlow.hashes[kind] = hash
  if (fee !== undefined) privateFlow.fees[kind] = fee
}

/** Total native units the confirmed steps paid; undefined until a step reports its fee. */
export const sumPaidFees = (
  fees: Partial<Record<PrivateSendStepKind, bigint>>,
): bigint | undefined => {
  const values = Object.values(fees).filter(
    (fee): fee is bigint => typeof fee === "bigint",
  )
  return values.length ? values.reduce((a, b) => a + b, 0n) : undefined
}

const markActiveStepFailed = () => {
  for (const [kind, status] of Object.entries(privateFlow.statuses)) {
    if (isRunningStatus(status)) {
      privateFlow.statuses[kind as PrivateSendStepKind] = "failed"
      return
    }
  }
  // Failed before any step started (e.g. unlocking): flag the first one not yet done.
  const firstPending = privateFlow.summary?.plannedKinds.find(
    (kind) => privateFlow.statuses[kind] !== "done",
  )
  if (firstPending) privateFlow.statuses[firstPending] = "failed"
}

/**
 * The analytics event of a private send. Only the token and chain are reported: the amount (and its fiat value) is
 * exactly what a private send hides on-chain, so it is never sent to analytics.
 */
export const privateSendAnalyticsEvent = (
  type: AnalyticsEventTypes.SendSucceeded | AnalyticsEventTypes.SendFailed,
  token: { chainId: number; symbol: string; address: string },
): AnalyticsEvent => ({
  type,
  chainId: token.chainId,
  symbol: token.symbol,
  tokenAddress: token.address,
  isPrivate: true,
})

/**
 * Runs the confirmed private send (unlock if needed -> auto-shield -> confidential transfer) through the Bubble
 * client, reporting each step into `privateFlow`. Safe to call again to retry: steps already done stay done and the
 * client only shields what is still missing.
 */
export const usePrivateSendRunner = () => {
  const { signer } = useSessionContext()
  const { selectedToken } = useSelectedTokens()
  const { toAddress, amountInCrypto } = useFormSnapshot()
  const amountUnits = useAmountUnits()
  const { bubbleToken, soda } = usePrivateSendState()
  const { addPropagatingTx } = useSnapshot(activityHistoryStore)
  const { mutateBalancesForChain } = useTokenBalances()
  const bubbleTranslations = useTranslation().translations.bubble
  const txErrors = bubbleTranslations.txErrors
  const stepTranslations = bubbleTranslations.steps

  return useCallback(
    async (summary?: PrivateSendSummary) => {
      if (privateFlow.isRunning) return
      if (summary) privateFlow.summary = summary
      const client = soda.client
      const nativeSymbol =
        privateFlow.summary?.nativeSymbol ?? client?.network.nativeSymbol ?? ""

      privateFlow.stage = "progress"
      privateFlow.isRunning = true
      privateFlow.error = undefined
      for (const [kind, status] of Object.entries(privateFlow.statuses)) {
        if (status !== "done") {
          privateFlow.statuses[kind as PrivateSendStepKind] = "upNext"
        }
      }

      try {
        if (
          !client ||
          !signer ||
          !selectedToken ||
          !bubbleToken ||
          !toAddress ||
          !amountInCrypto ||
          amountUnits === undefined
        ) {
          throw new Error("Cannot send privately: missing data")
        }
        const to = normalizeEvmAddress(toAddress, selectedToken.chainId)

        let hash = privateFlow.hashes.confidentialTransfer
        if (hash) {
          // Retry after the transfer was already broadcast (e.g. its confirmation timed out): wait for that
          // transaction instead of sending the amount a second time.
          applyPhase({
            kind: "confidentialTransfer",
            status: "confirming",
            hash,
          })
          const { fee } = await client.confirmTransaction(hash)
          applyPhase({
            kind: "confidentialTransfer",
            status: "done",
            hash,
            fee,
          })
        } else {
          const sent = await client.sendConfidential(
            bubbleToken,
            to,
            amountUnits,
            {
              autoShield: true,
              onStep: (step) => {
                // Only surface progress text before the first on-chain step (unlocking).
                if (privateFlow.seenKinds.length === 0) {
                  privateFlow.preparing = describeBubbleStep(
                    step,
                    stepTranslations,
                  )
                }
              },
              onPhase: applyPhase,
            },
          )
          hash = sent.hash
          addPropagatingTx({
            hash,
            chainId: selectedToken.chainId,
            method: PRIVATE_SENT_METHOD,
            txDirection: TxDirection.OUTGOING,
            from: signer.EVM.address,
            to: to.toLowerCase(),
            tokenAddress: selectedToken.address,
            amount: amountInCrypto,
            timestamp: Date.now() / 1000,
            isPrivate: true,
          })
          await sent.trxMinedPromise
        }

        privateFlow.explorerUrl = client.explorerTxUrl(hash)
        privateFlow.stage = "receipt"
        captureEvent(
          privateSendAnalyticsEvent(
            AnalyticsEventTypes.SendSucceeded,
            selectedToken,
          ),
        )
      } catch (error) {
        console.error("Private send failed", error)
        markActiveStepFailed()
        // A transfer that reverted or moved nothing can be sent again on Retry; any other failure after broadcast
        // (timeout, RPC hiccup) keeps its hash so Retry only waits for it.
        if (
          error instanceof NothingSentError ||
          classifyTxError(error) === "reverted"
        ) {
          delete privateFlow.hashes.confidentialTransfer
        }
        const failedHash = privateFlow.hashes.confidentialTransfer
        privateFlow.explorerUrl =
          failedHash && client ? client.explorerTxUrl(failedHash) : undefined
        privateFlow.error = toFriendlyTxError(
          error,
          txErrors,
          nativeSymbol,
        ).message
        if (selectedToken) {
          captureEvent(
            privateSendAnalyticsEvent(
              AnalyticsEventTypes.SendFailed,
              selectedToken,
            ),
          )
        }
      } finally {
        privateFlow.isRunning = false
        privateFlow.preparing = undefined
        refreshSodaBalances()
        if (selectedToken) mutateBalancesForChain(selectedToken.chainId)
      }
    },
    [
      signer,
      selectedToken,
      toAddress,
      amountInCrypto,
      amountUnits,
      bubbleToken,
      soda.client,
      addPropagatingTx,
      mutateBalancesForChain,
      txErrors,
      stepTranslations,
    ],
  )
}
