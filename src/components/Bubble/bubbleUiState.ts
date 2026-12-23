/**
 * Small display decisions of the Bubble components, kept free of React so they are unit-testable.
 */
import type { UnshieldResult } from "@/lib/soda/client"

/** What the Home badge of an unlocked account shows for its private balance. */
export type PrivateBadgeState = "amount" | "loading" | "unavailable"

/**
 * An unknown private balance (`null`, or no balance entry at all) is never zero: it is still loading, or the read
 * failed. "Failed" covers every way the read can end without a balance (the private read failed, the token's public
 * read failed so it has no entry, or the whole query was rejected), so the badge cannot stay on "…" forever.
 */
export const privateBadgeState = (
  privateBalance: bigint | null | undefined,
  isLoading: boolean,
): PrivateBadgeState => {
  if (privateBalance != null) return "amount"
  return isLoading ? "loading" : "unavailable"
}

/**
 * Whether the share drawer offers Verify: before any result, and again after a "not permitted" one, since the sender
 * can grant access at any time. A permitted result replaces the button with its own actions.
 */
export const canVerify = (result: { permitted: boolean } | undefined) =>
  !result?.permitted

/**
 * Whether the amount stays in the unshield form after this outcome. Only a request that paid nothing (`failed`: the
 * balance did not cover it) may be edited and submitted again; after any other outcome a request exists (paid, or
 * parked / pending with a saved claim), so a second tap must not create another one.
 */
export const keepsUnshieldAmount = (status: UnshieldResult["status"]) =>
  status === "failed"
