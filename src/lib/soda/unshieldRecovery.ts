/**
 * Keeps the local claim record of an unshield (`pendingUnwraps`) in step with its request on chain.
 *
 * An unshield pays out in a later MPC callback, minutes after the request, and that payout can end up parked. The
 * record `{ hash, unwrapRequestId }` is the only way GoodWallet can offer "Claim" for a parked payout, so:
 *
 * - `unshieldWithRecovery` saves it as soon as the request is confirmed, before the payout wait. A reload or a
 *   failure during the wait can no longer lose it.
 * - It is removed only on proof that nothing is left to claim: the payout arrived (or was claimed), or the chain
 *   shows the request settled (`UnwrapFinalized`) or claimed (`UnwrapClaimed`).
 *
 * A claim that merely cannot run right now proves nothing: a parked payout can be held (paused token, blocked
 * account) and become claimable again, so "cannot claim" never removes a record.
 *
 * No React dependency, so everything here is unit-testable.
 */
import { CONFIDENTIAL_TOKEN_ABI } from "./abi"
import type {
  SodaClient,
  StepReporter,
  UnshieldResult,
  UnwrapRequestInfo,
} from "./client"
import type { BubbleToken } from "./config"
import {
  addPendingUnwrap,
  type PendingUnwrap,
  removePendingUnwrap,
} from "./pendingUnwraps"

type UnshieldingClient = Pick<SodaClient, "account" | "unshield">

/**
 * `client.unshield`, with the claim record kept for as long as the payout may still need a claim.
 *
 * - Saved when the request is confirmed (`onRequestSubmitted`), before the payout wait.
 * - Removed once the payout is settled: `success`, `claimed`, or `failed` (finalized with nothing to pay).
 * - Kept for `parked` and `timeout`, and when the wait itself throws.
 */
export const unshieldWithRecovery = async (
  client: UnshieldingClient,
  token: BubbleToken,
  amount: bigint,
  onStep?: StepReporter,
): Promise<UnshieldResult> => {
  const remember = ({ hash, unwrapRequestId }: UnwrapRequestInfo) =>
    addPendingUnwrap(token.chainId, client.account, {
      confidential: token.confidential,
      unwrapRequestId,
      hash,
      createdAt: Date.now(),
    })

  const result = await client.unshield(token, amount, {
    onStep,
    onRequestSubmitted: remember,
  })

  const { hash, status, unwrapRequestId } = result
  if (!unwrapRequestId) return result
  if (status === "parked" || status === "timeout") {
    // Already saved by `onRequestSubmitted`; saving is idempotent, so this only covers a record lost in between.
    remember({ hash, unwrapRequestId })
  } else {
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
  entry: Pick<PendingUnwrap, "hash" | "unwrapRequestId">,
): Promise<boolean> => {
  const { unwrapRequestId } = entry
  try {
    const { blockNumber: fromBlock } =
      await client.publicClient.getTransactionReceipt({ hash: entry.hash })
    const logs = await Promise.all(
      SETTLEMENT_EVENTS.map((eventName) =>
        client.publicClient.getContractEvents({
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
 * What a "Claim" tap on a saved record did:
 *
 * - `claimed`: the parked payout was claimed now; the record is removed.
 * - `settled`: nothing was left to claim (already paid out or claimed); the stale record is removed.
 * - `notReady`: not claimable now and not known to be settled; the record is kept.
 */
export type PendingClaimOutcome = "claimed" | "settled" | "notReady"

/**
 * Claims the parked payout of `entry`, or prunes the record when the chain shows there is nothing left to claim.
 * Rejects when the claim transaction fails; the record is kept then too.
 */
export const claimPendingUnwrap = async (
  client: ClaimingClient,
  token: BubbleToken,
  entry: Pick<PendingUnwrap, "hash" | "unwrapRequestId">,
  onStep?: StepReporter,
): Promise<PendingClaimOutcome> => {
  const { unwrapRequestId } = entry
  const forget = () =>
    removePendingUnwrap(token.chainId, client.account, unwrapRequestId)

  if (await client.canClaimUnwrapped(token, unwrapRequestId)) {
    await client.claimUnwrapped(token, unwrapRequestId, onStep)
    forget()
    return "claimed"
  }
  if (await isUnwrapSettled(client, token, entry)) {
    forget()
    return "settled"
  }
  return "notReady"
}
