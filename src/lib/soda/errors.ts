/**
 * Typed Bubble failures, so callers can branch on `instanceof` / `name` instead of matching message text.
 *
 * No dependencies beyond viem types: safe to import from anywhere (the client, the unlock path, UI code).
 */
import type { Hash } from "viem"

/** The account's AES user key is not available (never unlocked, or cleared by a logout / lock). */
export class BubbleLockedError extends Error {
  constructor() {
    super("Unlock your private balance first.")
    this.name = "BubbleLockedError"
  }
}

/**
 * The keys were cleared (logout / lock) while an unlock was in flight. The key that unlock was about to store is
 * dropped: resolving instead would leave the account "unlocked" without a key, or put the key back after a logout.
 */
export class BubbleKeyClearedError extends Error {
  constructor() {
    super("Unlock cancelled: your private balance keys were cleared.")
    this.name = "BubbleKeyClearedError"
  }
}

/** A confirmed confidential transfer moved zero (the private balance did not cover it): sending again is safe. */
export class NothingSentError extends Error {
  constructor() {
    super("Nothing was sent: your private balance does not cover this amount.")
    this.name = "NothingSentError"
  }
}

/**
 * A transaction was signed and handed to the node, the broadcast failed, and the node could not be shown to know the
 * transaction: it may still have been accepted (a lost response, lookups failing in the same outage or answered by a
 * lagging node). `hash` is the hash of the signed bytes; settle it with `SodaClient.ensureBroadcast` (which never
 * signs) instead of sending the same call again, since a second confidential transfer is a second payment.
 *
 * The message is the broadcast error's own (kept as `cause`), so error copy does not change with the wrapping.
 */
export class BroadcastOutcomeUnknownError extends Error {
  readonly hash: Hash
  readonly cause: unknown
  constructor(hash: Hash, cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : `The transaction may not have been sent (${hash}).`,
    )
    this.name = "BroadcastOutcomeUnknownError"
    this.hash = hash
    this.cause = cause
  }
}

/** The transaction was mined and reverted. */
export class TransactionRevertedError extends Error {
  readonly hash: Hash
  constructor(hash: Hash) {
    super(`The transaction failed on chain (${hash}).`)
    this.name = "TransactionRevertedError"
    this.hash = hash
  }
}

/**
 * Another transaction with the same sender and nonce was mined instead of `hash`, so `hash` never executed and never
 * will. `cancelled` is a zero-value self-transfer; `replaced` is any other transaction (e.g. an ordinary wallet send
 * issued while this one was pending). A repriced copy of the same call is not an error, see `waitForReceipt`.
 */
export class TransactionReplacedError extends Error {
  readonly hash: Hash
  readonly replacementHash: Hash
  readonly reason: "replaced" | "cancelled"
  constructor(
    hash: Hash,
    replacementHash: Hash,
    reason: "replaced" | "cancelled",
  ) {
    super(
      `The transaction was ${reason === "cancelled" ? "cancelled" : "replaced by another transaction"} before it was confirmed, so it did not run (${hash}).`,
    )
    this.name = "TransactionReplacedError"
    this.hash = hash
    this.replacementHash = replacementHash
    this.reason = reason
  }
}

/** Why a mined receipt is not the confidential transfer it was expected to be. */
export type ConfidentialTransferMismatchReason =
  | "sender"
  | "contract"
  | "eventMissing"

/**
 * The mined transaction is not the expected confidential transfer: sent by another account, to another contract, or
 * without a `ConfidentialTransfer(from, to)` event from the token's wrapper. Nothing can be said about what moved.
 */
export class ConfidentialTransferMismatchError extends Error {
  readonly hash: Hash
  readonly reason: ConfidentialTransferMismatchReason
  constructor(hash: Hash, reason: ConfidentialTransferMismatchReason) {
    super(
      reason === "eventMissing"
        ? `The transfer confirmed, but its event was not found (${hash}).`
        : `The confirmed transaction is not this private transfer: unexpected ${reason} (${hash}).`,
    )
    this.name = "ConfidentialTransferMismatchError"
    this.hash = hash
    this.reason = reason
  }
}
