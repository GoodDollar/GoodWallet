/**
 * Bubble privacy feature gate. On only when both hold:
 *
 * - `NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED` is exactly "true", and
 * - `NEXT_PUBLIC_BUBBLE_KEY_ENV` is set. next.config.mjs derives it from `BUBBLE_CELO_PROXY_URL` and leaves it empty
 *   unless that URL is usable (valid, https in production), which is also when it registers the proxy rewrites.
 *
 * The flag alone is not enough: without the proxy a user could shield funds and then never unlock or unshield them
 * (every key and decrypt call would 404).
 *
 * - Literal `process.env.NEXT_PUBLIC_…` reads, so Next.js inlines them at build time.
 * - A module constant, not a hook, so React Compiler memoization can never capture a stale value.
 */
export const BUBBLE_PRIVACY_ENABLED =
  process.env.NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED === "true" &&
  Boolean(process.env.NEXT_PUBLIC_BUBBLE_KEY_ENV)
