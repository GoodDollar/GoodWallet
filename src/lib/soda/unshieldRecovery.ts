/**
 * Keeps the local claim record of an unshield (`pendingUnwraps`) in step with its request on chain.
 *
 * An unshield pays out in a later MPC callback, minutes after the request, and that payout can end up parked. The
 * record `{ hash, unwrapRequestId }` is the only way GoodWallet can offer "Claim" for a parked payout, so:
 *
 * - `unshieldWithRecovery` saves a provisional record (hash only) as soon as the request is broadcast, and the full
 *   record once it is confirmed, before the payout wait. A reload or a failure during either wait cannot lose it.
 * - It is removed only on proof that nothing is left to claim: the payout arrived (or was claimed), the chain shows
 *   the request settled (`UnwrapFinalized`) or claimed (`UnwrapClaimed`), or the `unwrap` transaction never made a
 *   request (reverted, replaced, or mined without `UnwrapRequested`).
 *
 * A claim that merely cannot run right now proves nothing: a parked payout can be held (paused token, blocked
 * account) and become claimable again, so "cannot claim" never removes a record.
 *
 * No React dependency, so everything here is unit-testable.
 */
import { type Hash, parseEventLogs } from "viem"

import { CONFIDENTIAL_TOKEN_ABI } from "./abi"
import type {
  SodaClient,
  StepReporter,
  UnshieldResult,
  UnwrapRequestInfo,
} from "./client"
import type { BubbleToken } from "./config"
import {
  BroadcastOutcomeUnknownError,
  TransactionReplacedError,
  TransactionRevertedError,
} from "./errors"
import {
  addPendingUnwrap,
  type PendingUnwrap,
  removePendingUnwrap,
} from "./pendingUnwraps"

type UnshieldingClient = Pick<SodaClient, "account" | "unshield">

/**
 * `client.unshield`, with the claim record kept for as long as the payout may still need a claim.
 *
 * - Saved provisionally (hash only) when the request is broadcast (`onBroadcast`) or when the broadcast outcome is
 *   unknown (`BroadcastOutcomeUnknownError`), and upgraded in place to the full record when it is confirmed
 *   (`onRequestSubmitted`), before the payout wait.
 * - Removed once the payout is settled: `success`, `claimed`, or `failed` (finalized with nothing to pay), and when
 *   no request was made (reverted, replaced, or no `UnwrapRequested` event).
 * - Kept for `parked` and `timeout`, and when a wait itself throws.
 */
export const unshieldWithRecovery = async (
  client: UnshieldingClient,
  token: BubbleToken,
  amount: bigint,
  onStep?: StepReporter,
): Promise<UnshieldResult> => {
  /** Hash of the provisional record, until the confirmed request replaces it. */
  let provisional: Hash | undefined
  const save = (request: Pick<PendingUnwrap, "hash" | "unwrapRequestId">) =>
    addPendingUnwrap(
      token.chainId,
      client.account,
      { confidential: token.confidential, ...request, createdAt: Date.now() },
      provisional,
    )
  const remember = (request: UnwrapRequestInfo) => {
    save(request)
    provisional = undefined
  }
  const forgetProvisional = () => {
    if (provisional) {
      removePendingUnwrap(token.chainId, client.account, provisional)
      provisional = undefined
    }
  }

  let result: UnshieldResult
  try {
    result = await client.unshield(token, amount, {
      onStep,
      onBroadcast: ({ hash }) => {
        save({ hash })
        provisional = hash
      },
      onRequestSubmitted: remember,
    })
  } catch (e) {
    // Reverted or replaced: no request exists. Any other failure (e.g. a confirmation timeout) may still mine.
    if (
      e instanceof TransactionRevertedError ||
      e instanceof TransactionReplacedError
    ) {
      forgetProvisional()
    } else if (e instanceof BroadcastOutcomeUnknownError && !provisional) {
      // Signed, and possibly accepted although the broadcast call failed: `onBroadcast` never ran, so the hash in
      // the error is the only trace of a request that may yet park a payout.
      save({ hash: e.hash })
    }
    throw e
  }

  const { hash, status, unwrapRequestId } = result
  if (!unwrapRequestId) {
    // Mined without an `UnwrapRequested` event: there is nothing to claim.
    forgetProvisional()
    return result
  }
  if (status === "parked" || status === "timeout") {
    // Already saved by `onRequestSubmitted`; saving is idempotent, so this only covers a record lost in between.
    remember({ hash, unwrapRequestId })
  } else {
    forgetProvisional()
    removePendingUnwrap(token.chainId, client.account, unwrapRequestId)
  }
  return result
}

type ClaimingClient = Pick<
  SodaClient,
  "account" | "publicClient" | "canClaimUnwrapped" | "claimUnwrapped"
>

const SETTLEMENT_EVENTS = ["UnwrapFinalized", "UnwrapClaimed"] as const

/**
 * Whether the chain shows that `entry` has nothing left to claim: its request was finalized (paid directly, or with
 * nothing to pay) or its parked payout was claimed.
 *
 * Only an event of this wrapper for this request id counts. No event, or any read failure, answers `false`: the
 * caller must then keep the record.
 */
export const isUnwrapSettled = async (
  client: Pick<SodaClient, "publicClient">,
  token: BubbleToken,
  entry: UnwrapRequestInfo,
): Promise<boolean> => {
  const { unwrapRequestId } = entry
  try {
    const publicClient = await client.publicClient
    const { blockNumber: fromBlock } = await publicClient.getTransactionReceipt(
      { hash: entry.hash },
    )
    const logs = await Promise.all(
      SETTLEMENT_EVENTS.map((eventName) =>
        publicClient.getContractEvents({
          address: token.confidential,
          abi: CONFIDENTIAL_TOKEN_ABI,
          eventName,
          args: { unwrapRequestId },
          fromBlock,
        }),
      ),
    )
    // The node filters by address and request id; check again, since a wrong match would delete a claim record.
    return logs
      .flat()
      .some(
        (log) =>
          log.address.toLowerCase() === token.confidential.toLowerCase() &&
          log.args.unwrapRequestId?.toLowerCase() ===
            unwrapRequestId.toLowerCase(),
      )
  } catch (e) {
    console.warn("Bubble: could not check whether an unshield settled", e)
    return false
  }
}

/**
 * The request a provisional record (no `unwrapRequestId` yet) stands for, read from its `unwrap` receipt:
 *
 * - the request: the record is upgraded in place to the full record;
 * - `noRequest`: the transaction reverted or emitted no `UnwrapRequested`; the record is removed;
 * - `unknown`: no receipt (still pending, or unreadable); the record is kept.
 */
export const resolvePendingUnwrap = async (
  client: Pick<SodaClient, "account" | "publicClient">,
  token: BubbleToken,
  entry: PendingUnwrap,
): Promise<UnwrapRequestInfo | "noRequest" | "unknown"> => {
  if (entry.unwrapRequestId) {
    return { hash: entry.hash, unwrapRequestId: entry.unwrapRequestId }
  }
  let receipt
  try {
    receipt = await (await client.publicClient).getTransactionReceipt({
      hash: entry.hash,
    })
  } catch (e) {
    console.warn("Bubble: could not read a pending unshield's receipt", e)
    return "unknown"
  }
  const requested =
    receipt.status === "success"
      ? parseEventLogs({
          abi: CONFIDENTIAL_TOKEN_ABI,
          eventName: "UnwrapRequested",
          logs: receipt.logs,
        }).find(
          (log) =>
            log.address.toLowerCase() === token.confidential.toLowerCase(),
        )
      : undefined
  if (!requested) {
    removePendingUnwrap(token.chainId, client.account, entry.hash)
    return "noRequest"
  }
  const request = {
    hash: receipt.transactionHash,
    unwrapRequestId: requested.args.unwrapRequestId,
  }
  addPendingUnwrap(
    token.chainId,
    client.account,
    { ...entry, ...request },
    entry.hash,
  )
  return request
}

/** The amount the `UnwrapClaimed` event of claim `claimHash` reports; null when it cannot be read. */
const readClaimedAmount = async (
  client: Pick<SodaClient, "publicClient">,
  token: BubbleToken,
  { unwrapRequestId }: UnwrapRequestInfo,
  claimHash: Hash,
): Promise<bigint | null> => {
  try {
    const { logs } = await (await client.publicClient).getTransactionReceipt({
      hash: claimHash,
    })
    const claimed = parseEventLogs({
      abi: CONFIDENTIAL_TOKEN_ABI,
      eventName: "UnwrapClaimed",
      logs,
    }).find(
      (log) =>
        log.address.toLowerCase() === token.confidential.toLowerCase() &&
        log.args.unwrapRequestId.toLowerCase() ===
          unwrapRequestId.toLowerCase(),
    )
    return claimed?.args.amount ?? null
  } catch (e) {
    console.warn("Bubble: could not read the claimed unshield amount", e)
    return null
  }
}

/**
 * What a "Claim" tap on a saved record did:
 *
 * - `claimed`: the parked payout was claimed now (`claimHash`, and `paidAmount` when readable); the record is removed.
 * - `settled`: nothing was left to claim (already paid out or claimed, or no request was made); the stale record is
 *   removed.
 * - `notReady`: not claimable now and not known to be settled; the record is kept.
 */
export type PendingClaimResult =
  | { status: "claimed"; claimHash: Hash; paidAmount: bigint | null }
  | { status: "settled" | "notReady" }

export type PendingClaimOutcome = PendingClaimResult["status"]

/**
 * Claims the parked payout of `entry`, or prunes the record when the chain shows there is nothing left to claim. A
 * provisional record is first resolved from its receipt (`resolvePendingUnwrap`). Rejects when the claim transaction
 * fails; the record is kept then too.
 */
export const claimPendingUnwrap = async (
  client: ClaimingClient,
  token: BubbleToken,
  entry: PendingUnwrap,
  onStep?: StepReporter,
): Promise<PendingClaimResult> => {
  const request = await resolvePendingUnwrap(client, token, entry)
  if (request === "noRequest") return { status: "settled" }
  if (request === "unknown") return { status: "notReady" }

  const { unwrapRequestId } = request
  const forget = () =>
    removePendingUnwrap(token.chainId, client.account, unwrapRequestId)

  if (await client.canClaimUnwrapped(token, unwrapRequestId)) {
    const claimHash = await client.claimUnwrapped(
      token,
      unwrapRequestId,
      onStep,
    )
    forget()
    const paidAmount = await readClaimedAmount(
      client,
      token,
      request,
      claimHash,
    )
    return { status: "claimed", claimHash, paidAmount }
  }
  if (await isUnwrapSettled(client, token, request)) {
    forget()
    return { status: "settled" }
  }
  return { status: "notReady" }
}
