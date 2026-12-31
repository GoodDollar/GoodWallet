/**
 * Maps raw wallet / JSON-RPC / Bubble errors to human-readable messages, so the UI never shows raw payloads such as
 * "insufficient funds for gas * price + value".
 *
 * No React, store or network dependencies, so everything here is unit-testable.
 */

export type TxErrorKind =
  | "insufficientGas"
  | "rejected"
  | "network"
  | "pendingTx"
  | "reverted"
  | "confirmationTimeout"
  | "unknown"

export type TxErrorMessages = {
  insufficientGas: (nativeSymbol: string) => string
  rejected: string
  network: string
  pendingTx: string
  reverted: string
  /** The transaction was broadcast but not confirmed in time (falls back to `network`). */
  confirmationTimeout?: string
  unknown: string
}

const MAX_ERROR_DEPTH = 4

/** Every message-like string and error code found on an error, its `info` / `error` / `cause` chain included. */
const collectErrorText = (error: unknown, depth = 0): string[] => {
  if (error == null || depth > MAX_ERROR_DEPTH) return []
  if (typeof error === "string") return [error]
  if (typeof error === "number") return [String(error)]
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

const INSUFFICIENT_GAS_PATTERNS = [
  /insufficient funds for (gas|intrinsic transaction cost|transfer)/i,
  /\bINSUFFICIENT_FUNDS\b/,
  /InsufficientFundsError/,
  /gas \* price \+ value/i,
  /sender doesn't have enough funds/i,
]
const REJECTED_PATTERNS = [
  /\bACTION_REJECTED\b/,
  /^4001$/,
  /user (rejected|denied|cancel+ed)/i,
  /rejected by (the )?user/i,
]
const PENDING_TX_PATTERNS = [
  /nonce (too low|has already been used)/i,
  /\bNONCE_EXPIRED\b/,
  /replacement (transaction )?underpriced/i,
  /\bREPLACEMENT_UNDERPRICED\b/,
  /already known/i,
]
const NETWORK_PATTERNS = [
  /\b(NETWORK_ERROR|TIMEOUT|SERVER_ERROR)\b/,
  /failed to fetch/i,
  /network (error|request failed)/i,
  /timed? ?out/i,
  /ECONN(RESET|REFUSED)/,
  /HTTP request failed/i,
]
const CONFIRMATION_TIMEOUT_PATTERNS = [
  /WaitForTransactionReceiptTimeoutError/,
  /timed out while waiting for transaction/i,
]
const REVERTED_PATTERNS = [
  /\bCALL_EXCEPTION\b/,
  /execution reverted/i,
  /transaction failed on chain/i,
]

const matchesAny = (texts: string[], patterns: RegExp[]) =>
  texts.some((text) => patterns.some((pattern) => pattern.test(text)))

/** Classifies an ethers / viem / JSON-RPC / Bubble error. Order matters: gas before generic RPC failures. */
export const classifyTxError = (error: unknown): TxErrorKind => {
  const texts = collectErrorText(error)
  if (matchesAny(texts, INSUFFICIENT_GAS_PATTERNS)) return "insufficientGas"
  if (matchesAny(texts, REJECTED_PATTERNS)) return "rejected"
  if (matchesAny(texts, PENDING_TX_PATTERNS)) return "pendingTx"
  if (matchesAny(texts, REVERTED_PATTERNS)) return "reverted"
  if (matchesAny(texts, CONFIRMATION_TIMEOUT_PATTERNS)) {
    return "confirmationTimeout"
  }
  if (matchesAny(texts, NETWORK_PATTERNS)) return "network"
  return "unknown"
}

const MAX_READABLE_LENGTH = 160

/**
 * Whether a message is safe to show as is: short, a sentence, and free of JSON, ethers' `key=value` dumps,
 * request ids and long hex payloads.
 */
export const isHumanReadableMessage = (message: string): boolean => {
  const trimmed = message.trim()
  if (!trimmed || trimmed.length > MAX_READABLE_LENGTH) return false
  if (/[{}[\]]/.test(trimmed)) return false
  if (/\b(code|version|info|transaction|data)=/i.test(trimmed)) return false
  if (/0x[0-9a-f]{40,}/i.test(trimmed)) return false
  if (/jsonrpc|-320\d\d/i.test(trimmed)) return false
  return true
}

const getOwnMessage = (error: unknown): string | undefined => {
  if (typeof error === "string") return error
  if (error instanceof Error) return error.message
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message
    if (typeof message === "string") return message
  }
  return undefined
}

/**
 * Human-readable message for any send / shield / unshield error. Known failures map to friendly copy; an unknown
 * error keeps its own message only when it is already human-readable (e.g. Bubble's "Unlock your private balance
 * first."), otherwise falls back to a generic message. Raw JSON-RPC payloads are never returned.
 */
export const toFriendlyTxError = (
  error: unknown,
  messages: TxErrorMessages,
  nativeSymbol: string,
): { kind: TxErrorKind; message: string } => {
  const kind = classifyTxError(error)
  switch (kind) {
    case "insufficientGas":
      return { kind, message: messages.insufficientGas(nativeSymbol) }
    case "confirmationTimeout":
      return {
        kind,
        message: messages.confirmationTimeout ?? messages.network,
      }
    case "unknown": {
      const own = getOwnMessage(error)
      return {
        kind,
        message:
          own && isHumanReadableMessage(own) ? own.trim() : messages.unknown,
      }
    }
    default:
      return { kind, message: messages[kind] }
  }
}
