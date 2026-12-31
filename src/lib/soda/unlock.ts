/**
 * The one Bubble unlock path ("Unlock private balance"): onboarding = one signature + the AES user key from the
 * Bubble proxy, shared by every unlock entry point (Home badge, balance split, Send toggle / inline link, shield
 * drawer).
 *
 * - Never resolves without the key in place: a missing client throws, and so does an `ensureOnboarded()` that returns
 *   while the account is still not onboarded.
 * - Concurrent calls for the same client (double clicks, two entry points) share one onboarding.
 * - A hung proxy / RPC call becomes a timeout error instead of an endless spinner.
 * - `describeUnlockError` maps any failure to a short human-readable message.
 *
 * No React dependency, so everything here is unit-testable.
 */
import type { StepReporter } from "./client"
import { BubbleKeyClearedError } from "./errors"
import { BubbleProxyError } from "./proxy"

/** The part of `SodaClient` unlocking needs. */
export type UnlockableClient = {
  isOnboarded(): boolean
  ensureOnboarded(onStep?: StepReporter): Promise<void>
}

export type UnlockErrorKind =
  | "signerUnavailable"
  | "rejected"
  | "network"
  | "proxy"
  | "timeout"
  | "notOnboarded"
  | "unknown"

export class BubbleUnlockError extends Error {
  constructor(
    readonly kind: UnlockErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = "BubbleUnlockError"
  }
}

/** Onboarding is RSA key generation + one local signature + one proxy round trip; a minute means it is stuck. */
export const UNLOCK_TIMEOUT_MS = 60_000

const inFlight = new WeakMap<UnlockableClient, Promise<void>>()

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new BubbleUnlockError(
            "timeout",
            `Unlocking timed out after ${Math.round(ms / 1000)} s`,
          ),
        ),
      ms,
    )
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

/**
 * Runs Bubble onboarding for `client` and verifies the account ended up onboarded. Rejects with a
 * `BubbleUnlockError` (or the underlying signer / proxy error) on any failure; never resolves silently.
 */
export const unlockBubbleClient = (
  client: UnlockableClient | undefined,
  options: { onStep?: StepReporter; timeoutMs?: number } = {},
): Promise<void> => {
  if (!client) {
    return Promise.reject(
      new BubbleUnlockError(
        "signerUnavailable",
        "No wallet signer is available for Bubble",
      ),
    )
  }
  const existing = inFlight.get(client)
  if (existing) return existing

  const task = withTimeout(
    (async () => {
      await client.ensureOnboarded(options.onStep)
      if (!client.isOnboarded()) {
        throw new BubbleUnlockError(
          "notOnboarded",
          "Bubble onboarding finished without a private key",
        )
      }
    })(),
    options.timeoutMs ?? UNLOCK_TIMEOUT_MS,
  ).finally(() => {
    // Also on a timeout, on purpose: the next tap must be able to start over instead of joining an attempt that
    // hangs. If the timed-out attempt finishes late it is harmless: the same account always gets the same key.
    inFlight.delete(client)
  })
  inFlight.set(client, task)
  return task
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

const REJECTED_PATTERNS = [
  /\bACTION_REJECTED\b/,
  /^4001$/,
  /user (rejected|denied|cancel+ed)/i,
  /rejected by (the )?user/i,
]
const NETWORK_PATTERNS = [
  /\b(NETWORK_ERROR|TIMEOUT|SERVER_ERROR)\b/,
  /failed to fetch/i,
  /network ?(error|request failed)/i,
  /load failed/i,
  /timed? ?out/i,
  /ECONN(RESET|REFUSED)/,
  /HTTP request failed/i,
]
const SIGNER_PATTERNS = [
  /signMessage is not a function/i,
  /no (wallet )?signer/i,
  /signer (is )?(not available|unavailable|missing)/i,
]

/** Message / code / reason texts of an error and its `cause` / `error` / `info` chain. */
const errorTexts = (error: unknown, depth = 0): string[] => {
  if (depth > 4 || error == null) return []
  if (typeof error === "string") return [error]
  if (typeof error !== "object") return [String(error)]
  const record = error as Record<string, unknown>
  const texts: string[] = []
  for (const key of ["message", "shortMessage", "code", "reason", "name"]) {
    const value = record[key]
    if (typeof value === "string" || typeof value === "number") {
      texts.push(String(value))
    }
  }
  for (const key of ["cause", "error", "info"]) {
    texts.push(...errorTexts(record[key], depth + 1))
  }
  return texts
}

const matchesAny = (texts: string[], patterns: RegExp[]) =>
  texts.some((text) => patterns.some((pattern) => pattern.test(text)))

export const classifyUnlockError = (error: unknown): UnlockErrorKind => {
  if (error instanceof BubbleUnlockError) return error.kind
  // Keys cleared (logout / lock) mid-unlock: the account ended up without a key.
  if (error instanceof BubbleKeyClearedError) return "notOnboarded"
  const texts = errorTexts(error)
  if (matchesAny(texts, REJECTED_PATTERNS)) return "rejected"
  if (matchesAny(texts, SIGNER_PATTERNS)) return "signerUnavailable"
  if (error instanceof BubbleProxyError) {
    // The rewrite answers 502/503/504 when the upstream proxy is unreachable.
    return error.status >= 502 && error.status <= 504 ? "network" : "proxy"
  }
  // An HTML error page instead of the proxy's JSON (e.g. a broken rewrite).
  if (error instanceof SyntaxError) return "proxy"
  if (matchesAny(texts, NETWORK_PATTERNS)) return "network"
  return "unknown"
}

export type UnlockErrorMessages = Record<UnlockErrorKind, string>

/** One human-readable sentence for any unlock failure (never raw JSON / HTML / stack text). */
export const describeUnlockError = (
  error: unknown,
  messages: UnlockErrorMessages,
): string => messages[classifyUnlockError(error)]
