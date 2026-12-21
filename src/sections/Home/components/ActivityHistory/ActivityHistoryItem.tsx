import type { JSX } from "react"
import { Icon } from "ui"

import { TokenLogo } from "@/components/TokenLogo/TokenLogo"
import { truncateString } from "@/components/Utils/format"
import { formatTokenAmount } from "@/components/Utils/tokenFormat"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import type { TokenInfo } from "@/tokens/types"
import { useTranslation } from "@/translations"

export type ActivityHistoryItem = {
  chainId: number
  symbol: string
  name: string
  tokenAddress: string
  amount: string
  direction: "incoming" | "outgoing"
  label: string
  timeStamp: Date
  from: string
  to: string
  gas?: string
  txHash: string
  nativeToken?: TokenInfo
  priceNative?: string
  priceToken?: string
  incoming: boolean
  showChainName: boolean
  /** A Bubble private transfer or shield operation. */
  isPrivate?: boolean
  /** A private entry whose amount is public on-chain (shield / unshield); a private transfer's is encrypted. */
  isShieldOperation?: boolean
  /** A Bubble private transfer (not a shield / unshield): it can be shared with a viewer. */
  isPrivateTransfer?: boolean
}

type ActivityHistoryItemProps = {
  historyItem: ActivityHistoryItem
  renderingAllTokens?: boolean
  onClick: () => void
}

function formatTokenValueStr(
  amount: string,
  symbol: string,
  isIncoming: boolean,
): JSX.Element {
  const tokenValueStr = formatTokenAmount(amount, symbol)
  const [integerPart, decimalPart] = tokenValueStr.split(".")
  const sign = isIncoming ? "+" : "-"
  const color = isIncoming ? "var(--token-success)" : "var(--token-error)"

  return (
    <span style={{ color }} translate="no">
      {sign}
      <span>{integerPart}</span>
      {decimalPart && <span className="text-xs">.{decimalPart}</span>}
    </span>
  )
}

/** Activity label of a private entry, with a translated "Private" badge. */
const PrivateLabel = ({
  label,
  isShieldOperation,
}: {
  label: string
  isShieldOperation: boolean
}) => {
  const t = useTranslation().translations.bubble
  return (
    <div className="flex items-center gap-1">
      <h6 className="text-[#999]">{truncateString(label, 10)}</h6>
      <span
        className="inline-flex items-center gap-0.5 rounded-full px-1.5 text-[10px] leading-4 font-semibold text-[var(--brand-primary)] border border-[var(--brand-primary)]"
        title={isShieldOperation ? t.shieldBadgeTitle : t.privateBadgeTitle}
      >
        <Icon name="BsLockFill" />
        {t.privateBadge}
      </span>
    </div>
  )
}

/** In place of the amount of a private entry whose amount this device does not keep. */
const PrivateAmountHidden = () => {
  const t = useTranslation().translations.bubble
  return <h4 className="text-[#999]">{t.amountHidden}</h4>
}

export const ActivityHistoryItem = ({
  historyItem,
  onClick,
  renderingAllTokens = false,
}: ActivityHistoryItemProps) => {
  const {
    chainId,
    symbol,
    name,
    label,
    timeStamp,
    amount,
    incoming,
    tokenAddress,
    isPrivate,
    isShieldOperation = false,
  } = historyItem
  const showPrivate = BUBBLE_PRIVACY_ENABLED && !!isPrivate

  return (
    <div className="flex justify-between py-2 cursor-pointer" onClick={onClick}>
      {/* left side */}
      <div className="flex items-center gap-3">
        <TokenLogo
          address={tokenAddress}
          chainId={chainId}
          alt={name}
          showChainBadge={renderingAllTokens}
        />
        <div className="flex flex-col">
          <span className="text-base font-semibold">{name}</span>
          {showPrivate ? (
            <PrivateLabel label={label} isShieldOperation={isShieldOperation} />
          ) : (
            <h6 className="text-[#999]">{truncateString(label, 10)}</h6>
          )}
        </div>
      </div>
      {/* right side */}
      <div className="text-right">
        <div className={"flex flex-col items-right"}>
          {showPrivate && !amount ? (
            <PrivateAmountHidden />
          ) : (
            <h4>{amount && formatTokenValueStr(amount, symbol, incoming)}</h4>
          )}
          <h6 className="text-[#999]">{timeStamp.toLocaleString()}</h6>
        </div>
      </div>
    </div>
  )
}
