import { useCallback } from "react"
import { useSnapshot } from "valtio"
import type { Hash } from "viem"

import { normalizeEvmAddress } from "ethers-utils"
import { type AnalyticsEvent, AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { describeBubbleStep } from "@/components/Bubble/bubbleSteps"
import { classifyTxError, toFriendlyTxError } from "@/components/Utils/txErrors"
import { type Tx, TxDirection } from "@/hooks/useLedger/types"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import type {
  ConfidentialTransferConfirmation,
  PhaseReporter,
  PrivateSendStepKind,
} from "@/lib/soda/client"
import {
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
} from "@/lib/soda/errors"
import { refreshSodaBalances } from "@/lib/soda/useSodaBalances"
import { useSessionContext } from "@/login"
import { PRIVATE_SENT_METHOD } from "@/stores/localActivity"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"
import { useTranslation } from "@/translations"
import type { BubbleTranslations } from "@/translations/types"

import { useFormSnapshot } from "./form"
import {
  applyPhase,
  markActiveStepFailed,
  type PrivateSendSummary,
  privateFlow,
  startPrivateFlowRun,
} from "./privateFlow"
import {
  useAmountUnits,
  usePrivateSendState,
  useSelectedTokens,
} from "./transaction"

export {
  abandonPrivateFlow,
  isRunningStatus,
  openPrivateReview,
  type PrivateFlowStage,
  type PrivateSendSummary,
  type PrivateStepStatus,
  privateFlow,
  resetPrivateFlow,
  sumPaidFees,
  usePrivateFlow,
} from "./privateFlow"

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
 * The transfer's transaction is final and did not carry out this send: it reverted, another transaction took its
 * nonce, it moved zero, or the mined transaction is not this transfer. Its Activity row must not stay.
 */
const isVoidTransfer = (error: unknown) =>
  error instanceof NothingSentError ||
  error instanceof TransactionReplacedError ||
  error instanceof ConfidentialTransferMismatchError ||
  classifyTxError(error) === "reverted"

/**
 * Whether Retry may sign and send the transfer again: only when it verifiably did not happen. A mined transaction
 * that cannot be recognised as this transfer keeps its hash, so Retry only checks it again and a new send has to go
 * through a fresh review.
 */
const canSendAgain = (error: unknown) =>
  isVoidTransfer(error) && !(error instanceof ConfidentialTransferMismatchError)

/** Friendly copy for a failed private send: the typed transfer outcomes first, then the shared mapping. */
export const privateSendErrorMessage = (
  error: unknown,
  {
    privateSend,
    txErrors,
  }: Pick<BubbleTranslations, "privateSend" | "txErrors">,
  nativeSymbol: string,
): string => {
  if (error instanceof NothingSentError) return privateSend.nothingSentError
  if (error instanceof TransactionReplacedError) {
    return privateSend.replacedError
  }
  if (error instanceof ConfidentialTransferMismatchError) {
    return privateSend.mismatchError
  }
  return toFriendlyTxError(error, txErrors, nativeSymbol).message
}

/**
 * Runs the confirmed private send (unlock if needed -> auto-shield -> confidential transfer) through the Bubble
 * client, reporting each step into `privateFlow`. Safe to call again to retry: steps already done stay done and the
 * client only shields what is still missing.
 *
 * A first send and a Retry of an already-broadcast transfer end in the same verdict
 * (`client.confirmConfidentialTransfer`): the receipt is shown only for a transfer that is confirmed as this
 * transfer, and says so when its amount could not be read back. A transfer that was replaced, reverted or moved
 * nothing is an error, and the Activity row recorded for it at broadcast is removed.
 *
 * A run that outlives its session (logout or account switch, see `abandonPrivateFlow`) keeps no hold on the app: it
 * stops writing to `privateFlow`, the Activity list and analytics.
 */
export const usePrivateSendRunner = () => {
  const { signer } = useSessionContext()
  const { selectedToken } = useSelectedTokens()
  const { toAddress, amountInCrypto } = useFormSnapshot()
  const amountUnits = useAmountUnits()
  const { bubbleToken, soda } = usePrivateSendState()
  const { addPropagatingTx, removePropagatingTx } =
    useSnapshot(activityHistoryStore)
  const { mutateBalancesForChain } = useTokenBalances()
  const bubbleTranslations = useTranslation().translations.bubble
  const stepTranslations = bubbleTranslations.steps

  return useCallback(
    async (summary?: PrivateSendSummary) => {
      if (privateFlow.isRunning) return
      const isLive = startPrivateFlowRun()
      if (summary) privateFlow.summary = summary
      const client = soda.client
      const nativeSymbol =
        privateFlow.summary?.nativeSymbol ?? client?.network.nativeSymbol ?? ""

      privateFlow.stage = "progress"
      privateFlow.isRunning = true
      privateFlow.error = undefined
      privateFlow.confirmationPending = false
      privateFlow.amountVerified = undefined
      for (const [kind, status] of Object.entries(privateFlow.statuses)) {
        if (status !== "done") {
          privateFlow.statuses[kind as PrivateSendStepKind] = "upNext"
        }
      }

      const onPhase: PhaseReporter = (phase) => {
        if (isLive()) applyPhase(phase)
      }
      // The hash this transfer was broadcast with, and the Activity row recorded under it.
      let broadcastHash = privateFlow.hashes.confidentialTransfer
      let activityRow: ((hash: Hash) => Tx) | undefined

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
        activityRow = (hash) => ({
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

        let confirmation: Promise<ConfidentialTransferConfirmation>
        if (broadcastHash) {
          // Retry after the transfer was already broadcast (e.g. its confirmation timed out): wait for that
          // transaction instead of sending the amount a second time, and verify it like a first send.
          onPhase({
            kind: "confidentialTransfer",
            status: "confirming",
            hash: broadcastHash,
          })
          confirmation = client.confirmConfidentialTransfer(
            bubbleToken,
            to,
            broadcastHash,
            onPhase,
          )
        } else {
          const sent = await client.sendConfidential(
            bubbleToken,
            to,
            amountUnits,
            {
              autoShield: true,
              onStep: (step) => {
                // Only surface progress text before the first on-chain step (unlocking).
                if (isLive() && privateFlow.seenKinds.length === 0) {
                  privateFlow.preparing = describeBubbleStep(
                    step,
                    stepTranslations,
                  )
                }
              },
              onPhase,
            },
          )
          confirmation = sent.trxMinedPromise
          if (isLive()) {
            broadcastHash = sent.hash
            // Retry must find the hash even if the client reported no phase for it: it decides whether Retry waits
            // for this transfer or signs a new one.
            privateFlow.hashes.confidentialTransfer = sent.hash
            addPropagatingTx(activityRow(sent.hash))
          }
        }

        const confirmed = await confirmation
        if (!isLive()) return

        // A repriced copy of the transfer was mined under another hash: move the Activity row to it.
        if (broadcastHash && confirmed.hash !== broadcastHash) {
          removePropagatingTx(activityRow(broadcastHash))
          addPropagatingTx(activityRow(confirmed.hash))
        }
        privateFlow.hashes.confidentialTransfer = confirmed.hash
        // Verified only when the amount read back is exactly the amount this send was for.
        privateFlow.amountVerified =
          confirmed.status === "moved" && confirmed.sentAmount === amountUnits
        privateFlow.explorerUrl = client.explorerTxUrl(confirmed.hash)
        privateFlow.stage = "receipt"
        captureEvent(
          privateSendAnalyticsEvent(
            AnalyticsEventTypes.SendSucceeded,
            selectedToken,
          ),
        )
      } catch (error) {
        if (!isLive()) {
          console.warn("Private send ended after its session; ignored", error)
          return
        }
        console.error("Private send failed", error)
        markActiveStepFailed()
        if (isVoidTransfer(error) && broadcastHash && activityRow) {
          removePropagatingTx(activityRow(broadcastHash))
        }
        if (canSendAgain(error)) {
          // The transfer did not happen: Retry sends it again. Any other failure after broadcast (timeout, RPC
          // hiccup) keeps its hash so Retry only waits for it.
          delete privateFlow.hashes.confidentialTransfer
        } else if (error instanceof ConfidentialTransferMismatchError) {
          // Keep the hash that was mined (a repriced copy has another one) for Retry and the explorer link.
          privateFlow.hashes.confidentialTransfer = error.hash
        }
        const failedHash = privateFlow.hashes.confidentialTransfer
        privateFlow.explorerUrl =
          failedHash && client ? client.explorerTxUrl(failedHash) : undefined
        privateFlow.confirmationPending =
          classifyTxError(error) === "confirmationTimeout"
        privateFlow.error = privateSendErrorMessage(
          error,
          bubbleTranslations,
          nativeSymbol,
        )
        if (selectedToken) {
          captureEvent(
            privateSendAnalyticsEvent(
              AnalyticsEventTypes.SendFailed,
              selectedToken,
            ),
          )
        }
      } finally {
        if (isLive()) {
          privateFlow.isRunning = false
          privateFlow.preparing = undefined
          refreshSodaBalances()
          if (selectedToken) mutateBalancesForChain(selectedToken.chainId)
        }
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
      removePropagatingTx,
      mutateBalancesForChain,
      bubbleTranslations,
      stepTranslations,
    ],
  )
}
