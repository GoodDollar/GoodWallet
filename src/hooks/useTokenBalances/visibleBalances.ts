import type { Tokens } from "@/tokens/types"

import { type Balances, getAggregatedUsdValue } from "./fetchers/balances"
import { isSpamOrDustToken } from "./spamFilter"

export type VisibleBalances = Pick<
  Balances,
  "byUsdValue" | "aggregatedUsdValue"
>

/**
 * Applies the spam/dust policy to the balances shown to the user, so the token
 * list and the total wallet value are always derived from the same set.
 * Balances whose token metadata is unknown are not listed anywhere, so they are
 * left out of the total as well.
 */
export function getVisibleBalances(
  balances: Balances,
  tokens: Tokens,
): VisibleBalances {
  const byUsdValue = balances.byUsdValue.filter((balance) => {
    const token = tokens.getBy(balance)
    if (token === undefined) {
      return false
    }
    const isNative =
      tokens.getNativeBy({ chainId: balance.chainId })?.isEqual(token) ?? false
    return !isSpamOrDustToken(token, balance, isNative)
  })

  return { byUsdValue, aggregatedUsdValue: getAggregatedUsdValue(byUsdValue) }
}
