/**
 * State of the private send flow (Review -> Progress -> Receipt): one module-level store, like the Send form.
 *
 * Kept free of React, session and client imports so `logout()` can abandon the flow without an import cycle. The
 * runner that drives it lives in ./privateSend.
 */
import { proxy, useSnapshot } from "valtio"
import type { Hash } from "viem"

import type { PrivateSendPhase, PrivateSendStepKind } from "@/lib/soda/client"

import { resetFormData } from "./form"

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
  /**
   * A transfer that was signed but whose broadcast outcome is unknown (`BroadcastOutcomeUnknownError`): it may be
   * live. Retry looks it up before it signs another one.
   */
  unconfirmedTransferHash: Hash | undefined
  /** Native units each confirmed step paid (`gasUsed × effectiveGasPrice`). */
  fees: Partial<Record<PrivateSendStepKind, bigint>>
  /** Kinds reported at runtime (can include an approval the plan did not expect). */
  seenKinds: PrivateSendStepKind[]
  /** Free-form status before the first on-chain step (e.g. unlocking the private balance). */
  preparing: string | undefined
  /** Human-readable failure message; never a raw RPC payload. */
  error: string | undefined
  /** The failure is a confirmation timeout: the broadcast transfer may still confirm. */
  confirmationPending: boolean
  explorerUrl: string | undefined
  /**
   * Set with the receipt: whether the amount the transfer moved was read back. `false` means the transfer is
   * confirmed on chain but its amount could not be verified, so the receipt must not present it as verified.
   */
  amountVerified: boolean | undefined
}

const initialState = (): PrivateFlowState => ({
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
})

export const privateFlow = proxy<PrivateFlowState>(initialState())

export const usePrivateFlow = () => useSnapshot(privateFlow)

export const openPrivateReview = () => {
  if (privateFlow.isRunning) return
  privateFlow.stage = "review"
  privateFlow.error = undefined
}

/** A transaction of the flow was broadcast (or signed, with its broadcast in doubt) and is not known to be final. */
const hasOpenTransaction = () =>
  !!privateFlow.hashes.confidentialTransfer ||
  !!privateFlow.unconfirmedTransferHash ||
  (["approve", "wrap"] as const).some(
    (kind) => privateFlow.hashes[kind] && privateFlow.statuses[kind] !== "done",
  )

/**
 * Back to the Send form; ignored while a step is running. The form keeps its values, unless a transfer, approval or
 * shield was broadcast (or signed, with its broadcast in doubt) and its outcome is still unknown (e.g. its
 * confirmation timed out): it may yet go through, and Back drops the hashes Retry would settle first, so the same
 * send must not be one Confirm away from being signed (or its deficit shielded) a second time.
 */
export const resetPrivateFlow = () => {
  if (privateFlow.isRunning) return
  if (privateFlow.stage === "progress" && hasOpenTransaction()) {
    resetFormData()
  }
  Object.assign(privateFlow, initialState())
}

/**
 * Bumped whenever the flow is abandoned. A run remembers the value it started with, so a run still in flight for the
 * previous account can tell that the flow is no longer its own.
 */
let runEpoch = 0

/**
 * Marks the start of a run. The returned check is true until the flow is abandoned; a run must stop writing to
 * `privateFlow`, the Activity list and analytics once it turns false.
 */
export const startPrivateFlowRun = (): (() => boolean) => {
  const epoch = runEpoch
  return () => epoch === runEpoch
}

/**
 * Drops the flow even while a step is running: on logout or when the wallet account changes. A run in flight cannot
 * be cancelled (its transaction may already be signed), but it is cut off from the store, so it can neither show the
 * previous account's send to the next one nor leave the flow stuck on "running".
 *
 * The Send form is cleared with it when the flow had left the form: those values are the ones under review.
 */
export const abandonPrivateFlow = () => {
  runEpoch++
  if (privateFlow.stage !== "form") resetFormData()
  Object.assign(privateFlow, initialState())
}

export const applyPhase = ({ kind, status, hash, fee }: PrivateSendPhase) => {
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

export const markActiveStepFailed = () => {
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
