import type React from "react"
import useSWR from "swr"
import useSWRImmutable from "swr/immutable"
import { Button, Icon } from "ui"

import { formatUnits } from "ethers-utils"
import { BASE_CHAIN_ID, OPTIMISM_CHAIN_ID } from "@/chain/chain-ids"
import {
  AVAILABLE_CHAINS,
  AVAILABLE_EVM_CHAINS,
  toExplorerUrl,
} from "@/chain/chains"
import { getTransactionGasFee } from "@/chain/provider/EVM/viemClients"
import { getChainProvider } from "@/chain/provider/provider"
import bubbleStyles from "@/components/Bubble/Bubble.module.css"
import { TokenLogo } from "@/components/TokenLogo/TokenLogo"
import { truncateString } from "@/components/Utils/format"
import {
  formatTokenAmount,
  formatTokenValue,
} from "@/components/Utils/tokenFormat"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSelectedCurrency } from "@/stores/currencyStore"
import { useTranslation } from "@/translations"

import type { ActivityHistoryItem } from "./ActivityHistoryItem"
import styles from "./ActivityHistorySliderItem.module.css"

type SliderItemProps = ActivityHistoryItem & {
  /** Shown on private transfers: opens the share drawer for this transaction. */
  onShare?: () => void
}

export const SliderItem: React.FC<SliderItemProps> = (sliderItem) => {
  const bubbleTranslations = useTranslation().translations.bubble
  const { data: ens } = useSWRImmutable(
    sliderItem.to && [sliderItem.to, "sliderItemEns"],
    ([addressLike]: string) =>
      getChainProvider(sliderItem.chainId).getNameForAddress(addressLike),
  )

  const selectedCurrency = useSelectedCurrency()

  // Fetch actual gas fee using the transaction hash and chainId only if sliderItem.gas is not provided.
  const { data: fetchedGas } = useSWR(
    sliderItem.gas != null || !AVAILABLE_EVM_CHAINS.has(sliderItem.chainId)
      ? null
      : ([sliderItem.txHash, sliderItem.chainId] as [string, number]),
    getTransactionGasFee,
    {
      // Pending/pruned receipts or transient RPC failures can return null.
      // Recheck when reopened/refocused/reconnected, not on a polling loop.
      refreshInterval: 0,
      dedupingInterval: 30_000,
      focusThrottleInterval: 30_000,
      shouldRetryOnError: false,
    },
  )

  // If sliderItem.gas exists, use it; otherwise convert the receipt fee using native token decimals.
  const displayedGasFee =
    sliderItem.gas ??
    (fetchedGas != null
      ? formatUnits(fetchedGas, sliderItem.nativeToken?.decimals)
      : null)

  const chain = AVAILABLE_CHAINS.get(sliderItem.chainId)
  // A private entry restored on this device after a reload keeps no amount (it is never stored): say so instead of
  // formatting an empty value.
  const isAmountHidden =
    BUBBLE_PRIVACY_ENABLED && !!sliderItem.isPrivate && !sliderItem.amount

  return (
    <>
      <SliderRow label="Type">{truncateString(sliderItem.label, 20)}</SliderRow>
      <SliderRow label="Date">
        <TwoElementStacked
          el1={sliderItem.timeStamp.toLocaleDateString()}
          el2={sliderItem.timeStamp.toLocaleTimeString()}
        />
      </SliderRow>
      <SliderRow label="Amount">
        <div className="flex gap-x-2 font-semibold" translate="no">
          {isAmountHidden ? (
            <span className="text-[#999]">
              {bubbleTranslations.amountHidden}
            </span>
          ) : (
            <TwoElementStacked
              el1={formatTokenAmount(sliderItem.amount, sliderItem.symbol)}
              el2={formatTokenValue(
                Number(sliderItem.amount) * Number(sliderItem.priceToken),
                selectedCurrency,
              )}
            />
          )}
          <div>
            <TokenLogo
              address={sliderItem.tokenAddress}
              chainId={sliderItem.chainId}
              alt={sliderItem.name}
            />
          </div>
        </div>
      </SliderRow>
      <SliderRow label="From">
        <div translate="no">{truncateString(sliderItem.from, 12, 4)} </div>
        <div>
          <Button variant="square" icon="BsCopy" copyValue={sliderItem.from} />
        </div>
      </SliderRow>
      <SliderRow label="To">
        <div translate="no">
          {ens ? ens : truncateString(sliderItem.to, 12, 4)}
        </div>
        <div>
          <Button
            variant="square"
            icon="BsCopy"
            copyValue={ens ?? sliderItem.to}
          />
        </div>
      </SliderRow>
      {displayedGasFee ? (
        <SliderRow
          label={
            // Indexed gas and RPC receipt execution amounts do not consistently
            // include OP Stack L1 data/operator fees.
            sliderItem.chainId === BASE_CHAIN_ID ||
            sliderItem.chainId === OPTIMISM_CHAIN_ID
              ? "Execution gas fee"
              : "Gas fee"
          }
        >
          <div className="font-semibold" translate="no">
            <TwoElementStacked
              el1={formatTokenAmount(
                displayedGasFee,
                sliderItem.nativeToken?.symbol ?? "",
              )}
              el2={formatTokenValue(
                Number(displayedGasFee) * Number(sliderItem.priceNative),
                selectedCurrency,
              )}
            />
          </div>
        </SliderRow>
      ) : null}
      <SliderRow label="TxHash">
        <a
          className="break-all w-44 text-xs"
          href={toExplorerUrl(sliderItem.txHash, chain?.id)}
          target="_blank"
          rel="noopener noreferrer"
          translate="no"
        >
          {truncateString(sliderItem.txHash, 20, 20)}
        </a>
        <div>
          <Button
            variant="square"
            icon="BsCopy"
            copyValue={sliderItem.txHash}
          />
        </div>
      </SliderRow>
      {BUBBLE_PRIVACY_ENABLED && sliderItem.onShare && (
        <button
          type="button"
          className={bubbleStyles.secondaryAction}
          onClick={sliderItem.onShare}
        >
          <Icon name="BsBoxArrowUp" />
          {bubbleTranslations.share.sharePrivateTx}
        </button>
      )}
    </>
  )
}

export const SliderRow = ({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) => {
  return (
    <div className={styles.sliderRow}>
      <div className="text-gray-5">{label}</div>
      <div className="flex flex-wrap gap-x-2 items-center text-right">
        {children}
      </div>
    </div>
  )
}

export const TwoElementStacked = ({
  el1,
  el2,
}: {
  el1: React.ReactNode
  el2: React.ReactNode
}) => {
  return (
    <div className="flex flex-col">
      <div>{el1}</div>
      <div className="text-gray-5 text-right text-xs">{el2}</div>
    </div>
  )
}
