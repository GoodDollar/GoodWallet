/**
 * Portfolio rows with Bubble private balances folded in, and the headline total derived from those same rows, so
 * the big number at the top of Portfolio always equals the sum of the token rows below it.
 *
 * No React or app-store dependencies.
 */
import { computeTokenTotal } from "./tokenTotal"

export type PortfolioRow = {
  chainId: number
  address: string
  /** Decimal amount string ("0" for a token held only privately). */
  amount?: string
  /** USD value of `amount`, when priced. */
  usdValue?: number | string
}

export type PrivateHolding = {
  /** Decrypted private balance in `decimals` units; null / undefined while locked or decrypting. */
  privateBalance: bigint | null | undefined
  decimals: number
}

/**
 * Adds each row's decrypted private balance to its amount and USD value (rows without a known positive private
 * balance are returned unchanged), then re-sorts by USD value when anything changed (stable sort).
 */
export const applyPrivateTotals = <T extends PortfolioRow>(
  rows: readonly T[],
  getPrivate: (row: T) => PrivateHolding | undefined,
  getPriceUSD: (row: T) => number | string | undefined,
): T[] => {
  let changed = false
  const withTotals = rows.map((row) => {
    const holding = getPrivate(row)
    if (!holding) return row
    const total = computeTokenTotal({
      publicAmount: row.amount,
      publicUsdValue: row.usdValue,
      priceUSD: getPriceUSD(row),
      privateBalance: holding.privateBalance,
      decimals: holding.decimals,
    })
    if (total.privateAmount === undefined) return row
    changed = true
    return { ...row, amount: total.amount, usdValue: total.usdValue }
  })
  if (!changed) return [...rows]
  return withTotals.sort((a, b) => usdOf(b) - usdOf(a))
}

const usdOf = (row: { usdValue?: number | string }) => {
  const n = Number(row.usdValue)
  return Number.isFinite(n) ? n : 0
}

/** Sum of the rows' USD values (unpriced rows count as 0), as a decimal string for `formatTokenValue`. */
export const sumPortfolioUsd = (
  rows: readonly { usdValue?: number | string }[],
): string => String(rows.reduce((total, row) => total + usdOf(row), 0))
