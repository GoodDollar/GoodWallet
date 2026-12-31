/**
 * Direct on-chain sharing of one Bubble private transfer.
 *
 * Every confidential transfer emits `ConfidentialTransfer(from, to, amount)` on its ERC-7984 wrapper, where the
 * indexed `amount` is the encrypted handle. The sender grants a viewer read access to that one handle with
 * `GCACL.permit(handle, viewer)`; the viewer checks `GCACL.isPermitted(handle, viewer)` and has the Bubble proxy
 * re-encrypt the handle to their own AES key. No sharing server is involved: the link only carries the tx hash.
 *
 * Pure helpers, no React or network dependencies.
 */
import {
  type Address,
  getAddress,
  type Hash,
  type Hex,
  parseEventLogs,
  type TransactionReceipt,
  zeroAddress,
} from "viem"

import { CONFIDENTIAL_TOKEN_ABI } from "./abi"
import type { BubbleNetwork, BubbleToken } from "./config"

/** Query parameter a share link carries the transaction hash in. */
export const SHARE_TX_PARAM = "shareTx"

const TX_HASH_PATTERN = /^0x[0-9a-f]{64}$/i

export type ShareErrorCode =
  | "invalidHash"
  | "invalidViewer"
  | "txNotFound"
  | "notConfidentialTransfer"
  | "notAllowedToShare"

/** A sharing failure the UI can explain (each `code` has its own translated message). */
export class ShareError extends Error {
  readonly code: ShareErrorCode
  constructor(code: ShareErrorCode, message: string) {
    super(message)
    this.name = "ShareError"
    this.code = code
  }
}

export const isTxHash = (value: unknown): value is Hash =>
  typeof value === "string" && TX_HASH_PATTERN.test(value)

/** Trimmed, lower-cased tx hash, or undefined when `value` is not `0x` + 64 hex characters. */
export const normalizeTxHash = (value: string | undefined | null) => {
  const trimmed = value?.trim()
  return isTxHash(trimmed) ? (trimmed.toLowerCase() as Hash) : undefined
}

/** One confidential transfer as it appears on chain (the amount is still encrypted). */
export type ConfidentialTransferLog = {
  txHash: Hash
  blockNumber: bigint
  token: BubbleToken
  from: Address
  to: Address
  /** Encrypted amount handle (`bytes32`). */
  handle: Hex
  /** The same handle as the `uint256` GCACL expects. */
  handleBigInt: bigint
}

/** A confidential transfer plus its block time (seconds since epoch). */
export type ConfidentialTransferInfo = ConfidentialTransferLog & {
  timestamp: number
}

const isMintOrBurn = (from: Address, to: Address) =>
  from === zeroAddress || to === zeroAddress

/**
 * The confidential transfer in `receipt` on one of `network`'s Bubble wrappers. A plain transfer (neither side the
 * zero address) wins over the mint / burn a shield or unshield emits. Undefined when the receipt has none.
 */
export const parseConfidentialTransferFromReceipt = (
  receipt: Pick<TransactionReceipt, "logs" | "transactionHash" | "blockNumber">,
  network: Pick<BubbleNetwork, "tokens">,
): ConfidentialTransferLog | undefined => {
  const byWrapper = new Map(
    network.tokens.map((token) => [token.confidential.toLowerCase(), token]),
  )
  const transfers = parseEventLogs({
    abi: CONFIDENTIAL_TOKEN_ABI,
    eventName: "ConfidentialTransfer",
    logs: receipt.logs,
    strict: true,
  })
    .map((log) => {
      const token = byWrapper.get(log.address.toLowerCase())
      if (!token) return undefined
      const from = getAddress(log.args.from)
      const to = getAddress(log.args.to)
      return { token, from, to, handle: log.args.amount }
    })
    .filter((entry) => entry !== undefined)

  const chosen =
    transfers.find((entry) => !isMintOrBurn(entry.from, entry.to)) ??
    transfers[0]
  if (!chosen) return undefined
  return {
    txHash: receipt.transactionHash,
    blockNumber: receipt.blockNumber,
    token: chosen.token,
    from: chosen.from,
    to: chosen.to,
    handle: chosen.handle,
    handleBigInt: BigInt(chosen.handle),
  }
}

/** `origin + pathname?shareTx=<txHash>`: the link a viewer opens to verify the shared transfer. */
export const buildShareLink = (
  origin: string,
  pathname: string,
  txHash: string,
): string => {
  const hash = normalizeTxHash(txHash)
  if (!hash) throw new ShareError("invalidHash", "Invalid transaction hash.")
  const url = new URL(pathname || "/", origin)
  url.search = ""
  url.hash = ""
  url.searchParams.set(SHARE_TX_PARAM, hash)
  return url.toString()
}

/** The tx hash in a `?shareTx=` query string (with or without the leading `?`); undefined when absent or invalid. */
export const parseShareTxParam = (
  search: string | URLSearchParams | undefined | null,
): Hash | undefined => {
  if (!search) return undefined
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search
  return normalizeTxHash(params.get(SHARE_TX_PARAM))
}
