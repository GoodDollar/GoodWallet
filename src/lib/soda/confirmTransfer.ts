/**
 * Confirming Bubble transactions: the receipt wait every write uses, and the one place that decides whether a
 * confidential transfer really moved funds.
 *
 * A green receipt is not enough for an ERC-7984 transfer:
 *
 * - viem follows replacements: when another transaction with the same sender and nonce is mined instead (GoodWallet's
 *   own `sendTx` replaces a pending transaction by default), it resolves with that transaction's receipt.
 * - A transfer the private balance does not cover does not revert, it moves zero.
 *
 * `confirmConfidentialTransfer` checks both, so a first send and a later "Retry" of the same hash share one verdict.
 * No React dependency.
 */
import {
  type Address,
  type Hash,
  type PublicClient,
  parseEventLogs,
  type TransactionReceipt,
} from "viem"

import { CONFIDENTIAL_TOKEN_ABI } from "./abi"
import type { PhaseReporter } from "./client"
import { type BubbleToken, toUnderlyingUnits } from "./config"
import {
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
  TransactionRevertedError,
} from "./errors"

export const RECEIPT_TIMEOUT_MS = 180_000
/** Celo produces a block every second; poll receipts often so confirmed steps flip to "Done" promptly. */
export const RECEIPT_POLL_INTERVAL_MS = 1_500
/**
 * Upper bound on reading back the moved amount after a confirmed transfer. The transfer is already final by then,
 * so a slow Bubble proxy must not keep the UI on "Confirming on the network…".
 */
export const TRANSFER_VERIFY_TIMEOUT_MS = 45_000

type ReceiptClient = Pick<PublicClient, "waitForTransactionReceipt">

const isSameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

class TimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TimeoutError"
  }
}

const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/** Native units a confirmed transaction paid (`gasUsed × effectiveGasPrice`); undefined if the node omits it. */
export const receiptFee = (receipt: TransactionReceipt): bigint | undefined =>
  receipt.effectiveGasPrice !== undefined
    ? receipt.gasUsed * receipt.effectiveGasPrice
    : undefined

/**
 * Waits for `hash` to be mined and returns the receipt of the transaction that ran this call.
 *
 * - Rejects with `TransactionReplacedError` when a different transaction took its nonce (replaced or cancelled):
 *   viem would otherwise hand back that transaction's successful receipt.
 * - A repriced copy (same `to`, `value` and `input`, higher fees) is the same call, so its receipt is returned;
 *   `receipt.transactionHash` is then the hash that was mined, not `hash`.
 * - Rejects with `TransactionRevertedError` when it reverted, and with viem's
 *   `WaitForTransactionReceiptTimeoutError` when it is still pending after `timeoutMs`.
 */
export const waitForReceipt = async (
  publicClient: ReceiptClient,
  hash: Hash,
  {
    timeoutMs = RECEIPT_TIMEOUT_MS,
    pollingIntervalMs = RECEIPT_POLL_INTERVAL_MS,
  }: { timeoutMs?: number; pollingIntervalMs?: number } = {},
): Promise<TransactionReceipt> => {
  let replacement: "repriced" | "replaced" | "cancelled" | undefined
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    timeout: timeoutMs,
    pollingInterval: pollingIntervalMs,
    onReplaced: ({ reason }) => {
      replacement = reason
    },
  })
  // The mined hash is the ground truth: a receipt for another hash that was not reported as a reprice is treated as
  // a replacement even if `onReplaced` did not fire.
  if (!isSameHex(receipt.transactionHash, hash) && replacement !== "repriced") {
    throw new TransactionReplacedError(
      hash,
      receipt.transactionHash,
      replacement === "cancelled" ? "cancelled" : "replaced",
    )
  }
  if (receipt.status !== "success") {
    throw new TransactionRevertedError(receipt.transactionHash)
  }
  return receipt
}

type ConfirmationBase = {
  /** The mined transaction: `hash`, or its repriced copy. */
  hash: Hash
  receipt: TransactionReceipt
  /** Native units the transaction paid; undefined if the node omits the gas price. */
  fee: bigint | undefined
}

/**
 * A confidential transfer that is confirmed on chain.
 *
 * - `moved`: the encrypted amount was read back and is above zero (`sentAmount`, underlying units).
 * - `unverified`: confirmed and emitted by the right contract for the right parties, but the amount could not be
 *   read back (Bubble proxy slow or unreachable, key locked). Funds most likely moved; do not present it as a
 *   verified amount.
 *
 * Everything else rejects, see `confirmConfidentialTransfer`.
 */
export type ConfidentialTransferConfirmation = ConfirmationBase &
  (
    | { status: "moved"; sentAmount: bigint }
    | {
        status: "unverified"
        sentAmount: null
      }
  )

export type ConfirmConfidentialTransferParams = {
  publicClient: ReceiptClient
  token: BubbleToken
  /** The sender: the account that signed the transfer. */
  from: Address
  /** The recipient passed to `confidentialTransfer`. */
  to: Address
  /** Hash the transfer was broadcast with. */
  hash: Hash
  /** Decrypts an encrypted amount handle to confidential units (`SodaClient.decryptHandle`). */
  decryptHandle: (handle: bigint) => Promise<bigint>
  /** Reports `verifying` once the transfer is mined and `done` once it is settled (see `PrivateSendPhase`). */
  onPhase?: PhaseReporter
  receiptTimeoutMs?: number
  pollingIntervalMs?: number
  verifyTimeoutMs?: number
}

/**
 * Waits for the confidential transfer `hash` and decides what it did. Shared by the send path and by "Retry" of an
 * already-broadcast transfer, so neither can report success on a bare receipt.
 *
 * Resolves with `status: "moved"` or `"unverified"`. Rejects with:
 *
 * - `TransactionReplacedError`: another transaction took its nonce, the transfer never ran.
 * - `TransactionRevertedError`: it reverted.
 * - `ConfidentialTransferMismatchError`: the mined transaction was not sent by `from` to the token's wrapper, or
 *   carries no `ConfidentialTransfer(from, to)` event from it.
 * - `NothingSentError`: it ran and moved zero (the private balance did not cover the amount).
 * - viem's `WaitForTransactionReceiptTimeoutError`: still pending; calling again with the same hash is safe.
 *
 * It never signs or broadcasts anything.
 */
export const confirmConfidentialTransfer = async ({
  publicClient,
  token,
  from,
  to,
  hash,
  decryptHandle,
  onPhase,
  receiptTimeoutMs,
  pollingIntervalMs,
  verifyTimeoutMs = TRANSFER_VERIFY_TIMEOUT_MS,
}: ConfirmConfidentialTransferParams): Promise<ConfidentialTransferConfirmation> => {
  const receipt = await waitForReceipt(publicClient, hash, {
    timeoutMs: receiptTimeoutMs,
    pollingIntervalMs,
  })
  const minedHash = receipt.transactionHash
  if (!isSameHex(receipt.from, from)) {
    throw new ConfidentialTransferMismatchError(minedHash, "sender")
  }
  if (!receipt.to || !isSameHex(receipt.to, token.confidential)) {
    throw new ConfidentialTransferMismatchError(minedHash, "contract")
  }
  const moved = parseEventLogs({
    abi: CONFIDENTIAL_TOKEN_ABI,
    eventName: "ConfidentialTransfer",
    logs: receipt.logs,
  }).find(
    (log) =>
      isSameHex(log.address, token.confidential) &&
      isSameHex(log.args.from, from) &&
      isSameHex(log.args.to, to),
  )
  if (!moved) {
    throw new ConfidentialTransferMismatchError(minedHash, "eventMissing")
  }

  // Confirmed on chain; an uncovered transfer moves zero instead of reverting, so read the amount back.
  const fee = receiptFee(receipt)
  onPhase?.({
    kind: "confidentialTransfer",
    status: "verifying",
    hash: minedHash,
  })
  let sentAmount: bigint | null
  try {
    sentAmount = toUnderlyingUnits(
      token,
      await withTimeout(
        decryptHandle(BigInt(moved.args.amount)),
        verifyTimeoutMs,
        "Reading back the transferred amount timed out",
      ),
    )
  } catch (e) {
    // A slow / unreachable Bubble proxy must not turn a confirmed transfer into a failure: report it as unverified.
    console.warn("Bubble: could not verify the confidential transfer", e)
    sentAmount = null
  }
  if (sentAmount === 0n) throw new NothingSentError()

  onPhase?.({
    kind: "confidentialTransfer",
    status: "done",
    hash: minedHash,
    fee,
    verified: sentAmount !== null,
  })
  const base = { hash: minedHash, receipt, fee }
  return sentAmount === null
    ? { ...base, status: "unverified", sentAmount }
    : { ...base, status: "moved", sentAmount }
}
