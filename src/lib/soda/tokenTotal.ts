import { formatUnits, parseUnits } from "viem"

export type TokenTotalInput = {
  /** Public wallet amount as a decimal string (e.g. "58.06"); "0" for tokens held only privately. */
  publicAmount: string | undefined
  /** USD value of the public amount, if priced. */
  publicUsdValue?: number | string
  /** USD price of one token, if known. */
  priceUSD?: number | string
  /** Decrypted private balance in `decimals` units; null / undefined while locked or still decrypting. */
  privateBalance: bigint | null | undefined
  /** Decimals of `privateBalance` (the Bubble token's `underlyingDecimals`). */
  decimals: number
}

export type TokenTotal = {
  /** Total (public + private) as a decimal string, or the public amount when the private balance is unknown. */
  amount: string | undefined
  /** USD value of `amount`. */
  usdValue: number | string | undefined
  /** Private part as a decimal string; set only when it is known and positive. */
  privateAmount?: string
}

/** Parses a non-negative decimal string into `decimals` units, truncating extra fraction digits. */
const toUnits = (value: string, decimals: number): bigint | undefined => {
  const trimmed = value.trim()
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(trimmed)) return undefined
  const [int = "", frac = ""] = trimmed.split(".")
  const truncated = `${int || "0"}.${frac.slice(0, decimals) || "0"}`
  return parseUnits(truncated, decimals)
}

const toFiniteNumber = (value: number | string | undefined) => {
  if (value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/**
 * Total balance of a wallet token whose Bubble private balance is known: public + private, with its USD value.
 * Falls back to the public figures when the private balance is unknown, zero, or the public amount is missing or
 * unparsable, so a wrong total is never shown.
 */
export const computeTokenTotal = ({
  publicAmount,
  publicUsdValue,
  priceUSD,
  privateBalance,
  decimals,
}: TokenTotalInput): TokenTotal => {
  const publicOnly = { amount: publicAmount, usdValue: publicUsdValue }
  if (privateBalance == null || privateBalance <= 0n) return publicOnly
  // Not loaded yet is unknown, not zero: a token held only privately passes "0" explicitly.
  if (publicAmount === undefined) return publicOnly

  const publicUnits = toUnits(publicAmount, decimals)
  if (publicUnits === undefined) return publicOnly

  const amount = formatUnits(publicUnits + privateBalance, decimals)
  const total = Number(amount)

  let usdValue: number | undefined
  const price = toFiniteNumber(priceUSD)
  const publicUsd = toFiniteNumber(publicUsdValue)
  const publicNumber = Number(formatUnits(publicUnits, decimals))
  if (price !== undefined) {
    usdValue = total * price
  } else if (publicUsd !== undefined && publicNumber > 0) {
    usdValue = (publicUsd * total) / publicNumber
  }

  return {
    amount,
    usdValue,
    privateAmount: formatUnits(privateBalance, decimals),
  }
}
