/**
 * Bubble privacy feature flag. Off unless `NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED` is exactly "true".
 *
 * - A literal `process.env.NEXT_PUBLIC_…` read, so Next.js inlines it at build time.
 * - A module constant, not a hook, so React Compiler memoization can never capture a stale value.
 */
export const BUBBLE_PRIVACY_ENABLED =
  process.env.NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED === "true"
