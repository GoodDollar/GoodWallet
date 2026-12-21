/**
 * Nonce helpers for back-to-back transactions on load-balanced RPCs (forno.celo.org).
 *
 * `sendTx` picks its nonce from `eth_getTransactionCount(latest)` on GoodWallet's ethers provider, a separate
 * connection from the viem client that saw the previous receipt. Right after a receipt, the node that answers the
 * next nonce read can still be a block behind: it returns the mined transaction's nonce again (and, when its
 * `pending` count is ahead, `sendTx` even treats the send as a replacement), so the broadcast fails with
 * "nonce too low" / "replacement transaction underpriced" / "already known".
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Errors a lagging node causes for a correctly sequenced transaction; broadcasting again shortly after is safe. */
const STALE_NONCE_PATTERNS = [
  /nonce (too low|has already been used)/i,
  /\bNONCE_EXPIRED\b/,
  /replacement (transaction )?underpriced/i,
  /\bREPLACEMENT_UNDERPRICED\b/,
  /already known/i,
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

/** True for ethers / viem / JSON-RPC errors meaning the nonce was already used or is still pending. */
export const isStaleNonceError = (error: unknown): boolean =>
  collectErrorText(error).some((text) =>
    STALE_NONCE_PATTERNS.some((pattern) => pattern.test(text)),
  )

/** Waits before each re-broadcast after a stale-nonce error: one entry per retry. */
export const STALE_NONCE_RETRY_DELAYS_MS = [1_500, 3_000] as const

/**
 * Runs `broadcast`, and when it fails with a stale-nonce error waits for the RPC to catch up and runs it again, once
 * per entry of `delaysMs`. `broadcast` must sign afresh on each call (new nonce read, new fees). Other errors, and the
 * last stale-nonce error, are rethrown.
 */
export const retryOnStaleNonce = async <T>(
  broadcast: (attempt: number) => Promise<T>,
  {
    delaysMs = STALE_NONCE_RETRY_DELAYS_MS,
    wait = sleep,
    onRetry,
  }: {
    delaysMs?: readonly number[]
    wait?: (ms: number) => Promise<unknown>
    onRetry?: (error: unknown, attempt: number) => void
  } = {},
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await broadcast(attempt)
    } catch (error) {
      const delay = delaysMs[attempt]
      if (delay === undefined || !isStaleNonceError(error)) throw error
      onRetry?.(error, attempt + 1)
      await wait(delay)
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
