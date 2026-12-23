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
  BroadcastOutcomeUnknownError,
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
} from "@/lib/soda/errors"
import { refreshSodaBalances } from "@/lib/soda/useSodaBalances"
import { useSessionContext } from "@/login"
import {
  PRIVATE_SENT_METHOD,
  removeLocalActivity,
  saveLocalActivity,
} from "@/stores/localActivity"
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

/** An approval or shield that is final and had no effect: it reverted, or another transaction took its nonce. */
const isVoidStep = (error: unknown) =>
  error instanceof TransactionReplacedError ||
  classifyTxError(error) === "reverted"

const SHIELD_STEP_KINDS = ["approve", "wrap"] as const
const PRIVATE_SEND_STEP_KINDS = [
  ...SHIELD_STEP_KINDS,
  "confidentialTransfer",
] as const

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
 * Retry never signs over a transaction whose fate is open. A transfer whose broadcast outcome is unknown is looked up
 * first and only sent again when the node does not know it; an approval or shield left unconfirmed by the failed run
 * is settled before the balances are read again, so the same deficit is not shielded twice. Such a hash is looked up
 * on every Retry until it is adopted, superseded by a newer transaction of the same step, or done.
 *
 * A run that outlives its session (logout or account switch, see `abandonPrivateFlow`) keeps no hold on the app: it
 * stops writing to `privateFlow`, the Activity list and analytics. It still corrects the entry it stored for its own
 * account at broadcast, which nothing else can reconcile.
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
      // Approvals / shields the failed run broadcast (or may have) without seeing them confirm.
      const unsettledKinds = SHIELD_STEP_KINDS.filter(
        (kind) =>
          privateFlow.hashes[kind] && privateFlow.statuses[kind] !== "done",
      )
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

        const unconfirmedHash = privateFlow.unconfirmedTransferHash
        if (!broadcastHash && unconfirmedHash) {
          // The last attempt signed a transfer whose broadcast outcome is unknown. Sign another one only when the
          // node does not know it; a failed lookup rejects and keeps the hash for the next Retry. "Not known" is not
          // final on a load-balanced RPC, so the hash is kept until it is adopted here or a newer transfer replaces
          // it: a Retry that fails before that looks it up again.
          const known = await client.isTransactionKnown(unconfirmedHash)
          if (!isLive()) return
          if (known) {
            privateFlow.unconfirmedTransferHash = undefined
            broadcastHash = unconfirmedHash
            privateFlow.hashes.confidentialTransfer = unconfirmedHash
            addPropagatingTx(activityRow(unconfirmedHash))
          }
        }

        if (!broadcastHash) {
          // Settle what the failed run left pending before `sendConfidential` reads the balances again: a shield
          // that mines after that read would be missed, and its deficit shielded a second time.
          for (const kind of unsettledKinds) {
            const hash = privateFlow.hashes[kind]
            if (!hash) continue
            // Never reached the node, or dropped: the client sends this step again if it is still needed. The hash
            // is kept until then ("not known" is not final), so a Retry that fails first looks it up again.
            if (!(await client.isTransactionKnown(hash))) continue
            onPhase({ kind, status: "confirming", hash })
            try {
              const { receipt, fee } = await client.confirmTransaction(hash)
              onPhase({
                kind,
                status: "done",
                hash: receipt.transactionHash,
                fee,
              })
            } catch (error) {
              // Still pending or unreadable: stop here, Retry checks it again.
              if (!isVoidStep(error)) throw error
              // Final and without effect: the client sends this step again if it is still needed.
              if (isLive()) {
                delete privateFlow.hashes[kind]
                privateFlow.statuses[kind] = "upNext"
              }
            }
          }
          if (!isLive()) return
        }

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
            // A newer transfer is live: the one left in doubt is superseded.
            privateFlow.unconfirmedTransferHash = undefined
            // Retry must find the hash even if the client reported no phase for it: it decides whether Retry waits
            // for this transfer or signs a new one.
            privateFlow.hashes.confidentialTransfer = sent.hash
            addPropagatingTx(activityRow(sent.hash))
          }
        }

        const confirmed = await confirmation
        if (!isLive()) {
          // A repriced copy was mined: the entry stored for the sender at broadcast follows it.
          if (broadcastHash && confirmed.hash !== broadcastHash) {
            removeLocalActivity(activityRow(broadcastHash))
            saveLocalActivity(activityRow(confirmed.hash))
          }
          return
        }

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
          // The entry stored at broadcast would come back on the sender's next login as a private send that never
          // happened. Storage only, keyed by the sending account: the session that replaced it is not touched.
          if (isVoidTransfer(error) && broadcastHash && activityRow) {
            removeLocalActivity(activityRow(broadcastHash))
          }
          return
        }
        console.error("Private send failed", error)
        if (error instanceof BroadcastOutcomeUnknownError) {
          // Signed, and possibly live: keep the hash with the step that was signing, for Retry to look up.
          const signing = PRIVATE_SEND_STEP_KINDS.find(
            (kind) => privateFlow.statuses[kind] === "signing",
          )
          if (signing === "confidentialTransfer") {
            privateFlow.unconfirmedTransferHash = error.hash
          } else if (signing) {
            privateFlow.hashes[signing] = error.hash
          }
        }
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
        // A transfer that may have been sent gets its link too: the explorer is where the user can check it.
        const failedHash =
          privateFlow.hashes.confidentialTransfer ??
          privateFlow.unconfirmedTransferHash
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
