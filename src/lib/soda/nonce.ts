/**
 * Nonce helpers for back-to-back transactions on load-balanced RPCs (forno.celo.org).
 *
 * `sendTx` picks its nonce from `eth_getTransactionCount(latest)` on GoodWallet's ethers provider, a separate
 * connection from the viem client that saw the previous receipt. Right after a receipt, the node that answers the
 * next nonce read can still be a block behind: it returns the mined transaction's nonce again (and, when its
 * `pending` count is ahead, `sendTx` even treats the send as a replacement), so the broadcast fails with
 * "nonce too low" / "replacement transaction underpriced". The node rejected that transaction, so signing a new one
 * is safe.
 *
 * "already known" is the opposite case and is never retried: the node already holds these exact signed bytes, so the
 * transaction is live. Signing again would pick the next nonce and run the call a second time (for a confidential
 * transfer, a second payment). The broadcast is treated as done and its hash is recovered from the signed bytes.
 */
import { type Hash, type Hex, keccak256 } from "viem"

import { BroadcastOutcomeUnknownError } from "./errors"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Errors a lagging node causes for a correctly sequenced transaction; broadcasting again shortly after is safe. */
const STALE_NONCE_PATTERNS = [
  /nonce (too low|has already been used)/i,
  /\bNONCE_EXPIRED\b/,
  /replacement (transaction )?underpriced/i,
  /\bREPLACEMENT_UNDERPRICED\b/,
]

/** The node reports the nonce as used: the transaction that held it is mined (this one, or another one). */
const NONCE_USED_PATTERNS = [
  /nonce (too low|has already been used)/i,
  /\bNONCE_EXPIRED\b/,
]

/** The node already has this exact signed transaction (geth / op-geth / erigon, Nethermind, Besu, OpenEthereum). */
const ALREADY_KNOWN_PATTERNS = [
  /already ?known/i,
  /\bknown transaction/i,
  /already imported/i,
]

/**
 * The node refused the signed bytes outright (the account cannot pay for them, or the gas / fee fields are invalid):
 * that transaction is in no pool and never will be.
 */
const DEFINITE_REJECTION_PATTERNS = [
  /insufficient funds for (gas|intrinsic transaction cost|transfer)/i,
  /\bINSUFFICIENT_FUNDS\b/,
  /gas \* price \+ value/i,
  /intrinsic gas too low/i,
  /(max fee per gas|fee cap) less than block base fee/i,
  /max priority fee per gas higher than max fee per gas/i,
  /tx fee \([^)]*\) exceeds the configured cap/i,
  /exceeds block gas limit/i,
]

const collectErrorText = (error: unknown, depth = 0): string[] => {
  if (depth > 4 || error === null || error === undefined) return []
  if (typeof error === "string") return [error]
  if (typeof error !== "object") return []
  const record = error as Record<string, unknown>
  const texts: string[] = []
  for (const key of ["code", "name", "shortMessage", "message", "details"]) {
    const value = record[key]
    if (typeof value === "string" || typeof value === "number") {
      texts.push(String(value))
    }
  }
  for (const key of ["info", "error", "cause", "data"]) {
    texts.push(...collectErrorText(record[key], depth + 1))
  }
  return texts
}

const matchesAny = (error: unknown, patterns: readonly RegExp[]): boolean =>
  collectErrorText(error).some((text) =>
    patterns.some((pattern) => pattern.test(text)),
  )

/**
 * True for ethers / viem / JSON-RPC errors meaning the node rejected the transaction because its nonce was already
 * used or is still pending. Never true for "already known": that transaction was accepted.
 */
export const isStaleNonceError = (error: unknown): boolean =>
  matchesAny(error, STALE_NONCE_PATTERNS)

/**
 * True when the node rejected the transaction because its nonce is already used by a mined transaction. Narrower than
 * `isStaleNonceError`: "replacement underpriced" means another transaction with that nonce is still pending.
 */
export const isNonceUsedError = (error: unknown): boolean =>
  matchesAny(error, NONCE_USED_PATTERNS)

/** True when the node reports it already holds this exact signed transaction: it is live, not rejected. */
export const isAlreadyKnownError = (error: unknown): boolean =>
  matchesAny(error, ALREADY_KNOWN_PATTERNS)

/**
 * True when the node plainly refused the transaction (insufficient funds for gas, fee cap, intrinsic gas): unlike a
 * network failure, the error itself settles that the signed bytes were not accepted.
 */
export const isDefiniteRejectionError = (error: unknown): boolean =>
  matchesAny(error, DEFINITE_REJECTION_PATTERNS)

/** The hash of a signed, serialized transaction (legacy or typed): keccak256 of the bytes that are broadcast. */
export const signedTransactionHash = (signedTx: Hex): Hash =>
  keccak256(signedTx)

/** Waits before each lookup of a signed transaction after a broadcast error that is not a stale nonce. */
export const BROADCAST_PROBE_DELAYS_MS = [0, 1_500, 3_000] as const

/**
 * After a failed broadcast: the hash of `signedTx` when that transaction is live anyway, else `undefined`.
 *
 * - The node answered "already known": it holds these exact bytes.
 * - `isKnown(hash)` finds it, pending or mined. This covers an error raised after the node accepted the transaction
 *   (a failed follow-up read, a gateway that delivered the request twice and reports the second delivery). A
 *   load-balanced RPC may not see the transaction yet, so the lookup is repeated after each of `delaysMs`.
 *
 * `undefined` when nothing was signed in the attempt, or the node does not know the hash.
 *
 * After a stale-nonce error `undefined` lets the caller sign again, so it takes an answer from the node: the first
 * "not known" settles it (`retryOnStaleNonce` already waited, and the node rejected the bytes), but a lookup that
 * fails is no answer and is repeated after each of `delaysMs`. When none answers, this rejects with
 * `BroadcastOutcomeUnknownError` instead of clearing the way for a second signature. After any other error a failed
 * lookup counts as "not known": that error is not retried, and the caller reports the outcome as unknown.
 */
export const recoverBroadcastHash = async (
  signedTx: Hex | undefined,
  error: unknown,
  isKnown: (hash: Hash) => Promise<boolean>,
  {
    delaysMs = BROADCAST_PROBE_DELAYS_MS,
    wait = sleep,
  }: {
    delaysMs?: readonly number[]
    wait?: (ms: number) => Promise<unknown>
  } = {},
): Promise<Hash | undefined> => {
  if (!signedTx) return undefined
  const hash = signedTransactionHash(signedTx)
  if (isAlreadyKnownError(error)) return hash
  const signsAgain = isStaleNonceError(error)
  for (const delay of delaysMs) {
    if (delay > 0) await wait(delay)
    try {
      if (await isKnown(hash)) return hash
      if (signsAgain) return undefined
    } catch {
      // A failed lookup is no answer; the next probe may reach a healthier node.
    }
  }
  if (signsAgain) throw new BroadcastOutcomeUnknownError(hash, error)
  return undefined
}

/** Waits before each re-broadcast after a stale-nonce error: one entry per retry. */
export const STALE_NONCE_RETRY_DELAYS_MS = [1_500, 3_000] as const

/**
 * Runs `broadcast`, and when it fails with a stale-nonce error waits for the RPC to catch up and runs it again, once
 * per entry of `delaysMs`. `broadcast` must sign afresh on each call (new nonce read, new fees). Other errors, and the
 * last stale-nonce error, are rethrown.
 *
 * `recover` guards against sending the same call twice. It is asked after every failed attempt (after the wait, when
 * a retry is due, so a lagging node has had time to see the transaction) whether the transaction signed in that
 * attempt is live despite the error. When it returns a value, that value is the result: nothing is signed again and
 * the error is dropped. When it rejects (it could not tell), that rejection is the result: nothing is signed again.
 */
export const retryOnStaleNonce = async <T>(
  broadcast: (attempt: number) => Promise<T>,
  {
    delaysMs = STALE_NONCE_RETRY_DELAYS_MS,
    wait = sleep,
    onRetry,
    recover,
  }: {
    delaysMs?: readonly number[]
    wait?: (ms: number) => Promise<unknown>
    /** Called right before `broadcast` runs again. */
    onRetry?: (error: unknown, attempt: number) => void
    recover?: (error: unknown) => Promise<T | undefined>
  } = {},
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await broadcast(attempt)
    } catch (error) {
      const delay = delaysMs[attempt]
      const retry = delay !== undefined && isStaleNonceError(error)
      if (retry) await wait(delay)
      const recovered = await recover?.(error)
      if (recovered !== undefined) return recovered
      if (!retry) throw error
      onRetry?.(error, attempt + 1)
    }
  }
}

/**
 * Polls until every reader reports a transaction count above `nonce` (i.e. the transaction with that nonce is
 * counted by both the `latest` and `pending` views of each connection). Resolves `true` once they all have, `false`
 * after `attempts` polls; read errors count as "not yet".
 */
export const waitForNonceAbove = async (
  readers: readonly (() => Promise<number | bigint>)[],
  nonce: number,
  {
    attempts = 20,
    intervalMs = 1_000,
    wait = sleep,
  }: {
    attempts?: number
    intervalMs?: number
    wait?: (ms: number) => Promise<unknown>
  } = {},
): Promise<boolean> => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const counts = await Promise.all(
      readers.map((read) => read().catch(() => null)),
    )
    if (counts.every((count) => count !== null && Number(count) > nonce)) {
      return true
    }
    if (attempt < attempts - 1) await wait(intervalMs)
  }
  return false
}
