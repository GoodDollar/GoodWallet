"use client"

import { useMemo } from "react"

import { getChainName } from "@/chain/chains"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { CELO_MAINNET_CHAIN_ID, findBubbleToken } from "@/lib/soda/config"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { appendPrivateOnlyRows, applyPrivateTotals } from "@/lib/soda/portfolio"
import { useSodaBalances } from "@/lib/soda/useSodaBalances"
import type { TokenIdentifier } from "@/tokens/types"

import type { TokenItem } from "./types"

export type PortfolioToken = TokenIdentifier & TokenItem

/**
 * The Portfolio token rows: every listed balance, Bubble tokens held only privately, and (unless `useAlt`) Bubble
 * tokens' public + private totals. The Portfolio headline sums these same rows, so the two always agree.
 *
 * With Bubble privacy disabled no private balance is read, so the rows are exactly the listed balances.
 */
export const usePortfolioTokens = ({
  selectedChainId,
  useAlt = false,
}: {
  selectedChainId?: number
  /** The picker view has no private badge, so it keeps the spendable public amount. */
  useAlt?: boolean
} = {}) => {
  const { balances, tokens, prices, isLoading } = useTokenBalances()
  const { balances: privateBalances } = useSodaBalances(
    CELO_MAINNET_CHAIN_ID,
    BUBBLE_PRIVACY_ENABLED,
  )
  const sodaBalances = BUBBLE_PRIVACY_ENABLED ? privateBalances : undefined

  const tokenList = useMemo(() => {
    if (!tokens || !balances) return undefined
    const list: PortfolioToken[] = balances.byUsdValue.flatMap((balance) => {
      const token = tokens.getBy(balance)
      const { chainId } = balance

      if (selectedChainId && chainId !== selectedChainId) {
        return []
      }

      return token === undefined
        ? []
        : [
            {
              ...token,
              ...balance,
              chainName: getChainName(chainId),
            },
          ]
    })

    // Bubble tokens held only privately (0 public) are not in `balances`; list them with a zero public amount.
    const withPrivateOnly = appendPrivateOnlyRows(
      list,
      Array.from(sodaBalances?.values() ?? [], ({ token, privateBalance }) => ({
        chainId: token.chainId,
        address: token.underlying,
        privateBalance,
      })),
      {
        selectedChainId,
        isListed: (id) => !!balances.byChain.getBy(id),
        toRow: (id): PortfolioToken | undefined => {
          const token = tokens.getBy(id)
          return token
            ? { ...token, amount: "0", chainName: getChainName(token.chainId) }
            : undefined
        },
      },
    )

    if (useAlt || !sodaBalances) return withPrivateOnly

    // Home rows show the total (public + private) of Bubble tokens; the badge beneath says how much of it is private.
    return applyPrivateTotals(
      withPrivateOnly,
      (item) => {
        const bubbleToken = findBubbleToken(item.chainId, item.address)
        if (!bubbleToken) return undefined
        const soda = sodaBalances.get(bubbleToken.underlying.toLowerCase())
        if (soda?.token.chainId !== bubbleToken.chainId) return undefined
        return {
          privateBalance: soda.privateBalance,
          decimals: bubbleToken.underlyingDecimals,
        }
      },
      (item) => prices?.getBy(item),
    )
  }, [tokens, balances, prices, sodaBalances, selectedChainId, useAlt])

  return { tokenList, isLoading }
}
