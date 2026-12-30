import type { FixedNumber } from "ethers"
import { flatmap, sorted } from "itertools"

import { parseAmount } from "ethers-utils/utils"
import type { BalancesByChain, Prices, TokenBalance } from "@/tokens/types"

import { isEqual, toByChain } from "../utils"

type ChainId = number
type Address = string

export type Balances = {
  readonly byChain: BalancesByChain
  readonly byUsdValue: ReadonlyArray<TokenBalance>
  readonly aggregatedUsdValue: string
}

/**
 * Sums the USD value of every priced balance, ignoring balances without a price
 */
export function getAggregatedUsdValue(
  balances: ReadonlyArray<TokenBalance>,
): Balances["aggregatedUsdValue"] {
  let aggUsdValueFixedNumber = parseAmount(0)
  for (const balance of balances) {
    if (balance.hasValue) {
      aggUsdValueFixedNumber = aggUsdValueFixedNumber.add(
        parseAmount(balance.usdValue),
      )
    }
  }
  return aggUsdValueFixedNumber.toString()
}

/**
 * Mutates balances
 */
export function getBalances(
  amounts: ReadonlyMap<ChainId, ReadonlyMap<Address, FixedNumber>>,
  prices: Prices | undefined,
): Balances {
  const byChain: Balances["byChain"] = toByChain(
    amounts,
    (chainId, address, balance): TokenBalance | undefined => {
      const priceUSD = prices?.get(chainId)?.get(address)
      const usdValue = priceUSD
        ? parseAmount(priceUSD).mul(balance).toString()
        : undefined

      const amount = balance.toString()
      return priceUSD && usdValue
        ? ({
            chainId,
            address,
            amount,
            hasValue: true,
            priceUSD,
            usdValue,
            isEqual,
          } as const)
        : ({ chainId, address, amount, hasValue: false, isEqual } as const)
    },
  )

  // Balances sorted by USD value
  const byUsdValue: Balances["byUsdValue"] = sorted(
    flatmap(byChain.values(), (t) => t.values()),
    (t) => Number(t.hasValue ? t.usdValue : "0"),
    true,
  )

  const aggregatedUsdValue = getAggregatedUsdValue(byUsdValue)

  return { byChain, byUsdValue, aggregatedUsdValue }
}
