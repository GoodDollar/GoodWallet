"use client"

import Image from "next/image"
import { Slide1, Text } from "ui"

import { BubblePrivateBadge } from "@/components/Bubble/BubblePrivateBadge"
import { LoadingSpinner } from "@/components/Snippet/LoadingSpinner"
import { findBubbleToken } from "@/lib/soda/config"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSelectedCurrency } from "@/stores/currencyStore"
import type { TokenIdentifier } from "@/tokens/types"
import { useTranslation } from "@/translations"

import { TokenItemView } from "./TokenItem"
import { TokenItemViewAlt } from "./TokenItemAlt"
import { type PortfolioToken, usePortfolioTokens } from "./usePortfolioTokens"

export type TokenListProps = {
  selectedChainId?: number
  selectedTokenIdentifier?: TokenIdentifier
  onTokenIdentifierChange?: (tokenId: TokenIdentifier) => void
  hasDivider?: boolean
  useAlt?: boolean
}

/** "incl. X private" / "Unlock private" under a Bubble token's row; nothing for other tokens. */
const PrivateBalanceExtra = ({ token }: { token: PortfolioToken }) => {
  const bubbleToken = findBubbleToken(token.chainId, token.address)
  return bubbleToken ? (
    <BubblePrivateBadge token={bubbleToken} symbol={token.symbol} />
  ) : null
}

export const TokenList = ({
  selectedChainId,
  selectedTokenIdentifier,
  onTokenIdentifierChange,
  hasDivider,
  useAlt = false,
}: TokenListProps) => {
  const { tokenList, isLoading } = usePortfolioTokens({
    selectedChainId,
    useAlt,
  })
  const selectedCurrency = useSelectedCurrency()
  const { translations } = useTranslation()

  return (
    <div
      className={`flex flex-col overflow-y-auto ${hasDivider && "divide-y divide-gray-3"}`}
    >
      {tokenList && tokenList.length > 0 ? (
        tokenList.map((token) =>
          useAlt ? (
            <TokenItemViewAlt
              key={`${token.address}-${token.chainId}`}
              token={token}
              selectedCurrency={selectedCurrency}
              isSelected={selectedTokenIdentifier?.isEqual(token)}
              onClick={() => onTokenIdentifierChange?.(token)}
            />
          ) : (
            <TokenItemView
              key={`${token.address}-${token.chainId}`}
              token={token}
              selectedCurrency={selectedCurrency}
              isSelected={selectedTokenIdentifier?.isEqual(token)}
              onClick={() => onTokenIdentifierChange?.(token)}
              extra={
                BUBBLE_PRIVACY_ENABLED ? (
                  <PrivateBalanceExtra token={token} />
                ) : undefined
              }
            />
          ),
        )
      ) : isLoading ? (
        <div className="mt-20">
          <LoadingSpinner />
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center min-h-[200px] gap-4 filter grayscale">
          <Image src={Slide1} alt="" width={64} height={64} />
          <Text align="center" style="20-600" color="text-tertiary">
            {translations.home.noTokens.title}
          </Text>
          <Text
            align="center"
            style="14-400"
            color="text-tertiary"
            className="whitespace-pre-line"
          >
            {translations.home.noTokens.description}
          </Text>
        </div>
      )}
    </div>
  )
}
