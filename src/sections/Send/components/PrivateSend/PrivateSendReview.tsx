"use client"

import { useId, useState } from "react"
import { Box, Button, Icon, Text } from "ui"
import { formatUnits } from "viem"

import { truncateString } from "@/components/Utils/format"
import {
  formatTokenAmount,
  formatTokenValue,
} from "@/components/Utils/tokenFormat"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { useSelectedCurrency } from "@/stores/currencyStore"
import { useTranslation } from "@/translations"

import {
  useIsTransactionValid,
  usePrivateSendPlan,
} from "../../hooks/evmTransaction"
import { useFormSnapshot } from "../../hooks/form"
import { useNetworkFee } from "../../hooks/networkFee"
import {
  type PrivateSendSummary,
  resetPrivateFlow,
  usePrivateSendRunner,
} from "../../hooks/privateSend"
import {
  useAmountUnits,
  usePrivateSendState,
  useSelectedTokens,
} from "../../hooks/transaction"
import {
  buildPrivateSendSteps,
  getPrivateSendStepKinds,
  getShieldDeficit,
} from "../../utils/privateSendUx"
import { SendAmount } from "../SendAmount"
import { LowGasBanner } from "./LowGasBanner"
import styles from "./PrivateSend.module.css"

/** Step 2: what the private send will do, before the user confirms. */
export const PrivateSendReview = () => {
  const t = useTranslation().translations.bubble.privateSend
  const { toAddress, toEns, amountInCrypto } = useFormSnapshot()
  const { selectedToken, selectedNativeToken } = useSelectedTokens()
  const { bubbleToken, soda, privateUnits } = usePrivateSendState()
  const { data: plan } = usePrivateSendPlan()
  const amountUnits = useAmountUnits()
  const isTransactionValid = useIsTransactionValid()
  const { feeText, isLow, nativeSymbol } = useNetworkFee()
  const { prices } = useTokenBalances()
  const selectedCurrency = useSelectedCurrency()
  const runPrivateSend = usePrivateSendRunner()
  const [showInfo, setShowInfo] = useState(false)
  const infoId = useId()

  if (
    !selectedToken ||
    !bubbleToken ||
    !toAddress ||
    !amountInCrypto ||
    amountUnits === undefined
  ) {
    return (
      <div className={`${styles.root} ${styles.screen}`}>
        <Button variant="ghost" full text={t.back} onClick={resetPrivateFlow} />
      </div>
    )
  }

  const { symbol, decimals } = selectedToken
  // SWR keeps the previous plan while the current amount is re-planned: only trust a plan for this amount.
  const currentPlan = plan?.amount === amountUnits ? plan : undefined
  const deficit =
    currentPlan?.deficit ??
    getShieldDeficit({ amount: amountUnits, privateBalance: privateUnits })
  const needsShield = deficit > 0n
  const needsApproval = !!currentPlan?.needsApproval

  const amountText = formatTokenAmount(amountInCrypto, symbol)
  const shieldAmountText = needsShield
    ? formatTokenAmount(formatUnits(deficit, decimals), symbol)
    : undefined
  const recipientText = toEns || truncateString(toAddress, 6, 4)
  const stepInput = {
    symbol,
    amountText,
    shieldAmountText,
    recipientText,
    needsShield,
  }
  // The preview folds a needed approval into the shield step (noted below); progress shows it as its own step.
  const previewSteps = buildPrivateSendSteps(
    { ...stepInput, needsApproval: false },
    t,
  )

  const priceUsd = prices?.getBy(selectedToken)
  const fiatText =
    priceUsd !== undefined && selectedCurrency.usdExchangeRate > 0
      ? formatTokenValue(
          Number(amountInCrypto) * Number(priceUsd),
          selectedCurrency,
        )
      : undefined
  const fromText = soda.client ? truncateString(soda.client.account, 6, 4) : "—"
  const networkName = soda.client?.network.chainName ?? "Celo"

  const isInsufficient = !!currentPlan?.insufficient
  const canConfirm =
    isTransactionValid && !!currentPlan && !isInsufficient && !isLow

  const onConfirm = () => {
    const summary: PrivateSendSummary = {
      chainId: selectedToken.chainId,
      symbol,
      nativeSymbol,
      amountText,
      fiatText,
      shieldAmountText,
      recipientText,
      fromText,
      networkName,
      feeText,
      nativeDecimals: selectedNativeToken?.decimals ?? 18,
      nativePriceUsd: (() => {
        const price = selectedNativeToken
          ? Number(prices?.getBy(selectedNativeToken))
          : Number.NaN
        return Number.isFinite(price) ? price : undefined
      })(),
      plannedKinds: getPrivateSendStepKinds({ needsShield, needsApproval }),
    }
    void runPrivateSend(summary)
  }

  return (
    <div className={`${styles.root} ${styles.screen}`}>
      <div className={styles.header}>
        <Text style="14-600" color="text-secondary">
          {t.reviewTitle}
        </Text>
      </div>

      <SendAmount inert />

      <div className={`${styles.card} ${styles.privacyCard}`}>
        <div className={styles.cardHeader}>
          <span className={styles.cardHeaderLabel}>
            <Icon name="BsShieldLock" />
            <Text style="14-600" color="--pv-cyan-soft">
              {t.privacyOn}
            </Text>
          </span>
          <span className={styles.stepsBadge}>
            {t.stepsBadge(previewSteps.length)}
          </span>
        </div>

        <div className={styles.subtitleRow}>
          <Text style="12-400" color="text-soft">
            {t.detailsHidden}
          </Text>
          <button
            type="button"
            className={styles.infoButton}
            aria-label={t.infoButtonLabel}
            aria-expanded={showInfo}
            aria-controls={infoId}
            onClick={() => setShowInfo((open) => !open)}
          >
            <Icon name="BsInfoCircle" size="small" />
          </button>
        </div>
        {showInfo && (
          <div id={infoId} className={styles.infoPanel}>
            <Text style="12-400">{t.infoToday}</Text>
            <Text style="12-400" color="text-soft">
              {t.infoFuture}
            </Text>
          </div>
        )}

        <ol className={styles.stepList}>
          {previewSteps.map((step, index) => (
            <li key={step.kind} className={styles.previewItem}>
              <span className={styles.stepNumber}>{index + 1}</span>
              <span className={styles.stepText}>
                <Text style="14-600">{step.title}</Text>
                <Text style="12-400" color="text-soft" translate="no">
                  {step.description}
                </Text>
              </span>
            </li>
          ))}
        </ol>

        {needsShield && (
          <div className={styles.note}>
            <Icon name="BsInfoCircle" size="small" />
            <Box vertical gap="small" align="start">
              {shieldAmountText && (
                <Text style="12-400" color="text-secondary">
                  {t.shieldVisibleNote(shieldAmountText)}
                </Text>
              )}
              <Text style="12-400" color="text-secondary">
                {t.oneStepNote}
              </Text>
              {needsApproval && (
                <Text style="12-400" color="text-secondary">
                  {t.approvalNote(symbol)}
                </Text>
              )}
            </Box>
          </div>
        )}
      </div>

      <div className={`${styles.card} ${styles.detailRows}`}>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {t.to}
          </Text>
          <Text style="14-400" translate="no" className={styles.rowValue}>
            {toEns
              ? `${toEns} (${truncateString(toAddress, 6, 4)})`
              : truncateString(toAddress, 8, 8)}
          </Text>
        </div>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {t.from}
          </Text>
          <Text style="14-400" translate="no" className={styles.rowValue}>
            {fromText}
          </Text>
        </div>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {t.network}
          </Text>
          <Text style="14-400" className={styles.rowValue}>
            {networkName}
          </Text>
        </div>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {t.networkFee}
          </Text>
          <Text style="14-400" translate="no" className={styles.rowValue}>
            {feeText ?? "…"}
          </Text>
        </div>
      </div>

      <LowGasBanner />
      {isInsufficient && (
        <Text style="12-400" color="error" align="center">
          {t.insufficient}
        </Text>
      )}

      <div className={styles.actions}>
        <Button
          variant="solid"
          full
          icon="BsShieldLock"
          text={t.confirm}
          loading={!currentPlan}
          disabled={!canConfirm}
          onClick={onConfirm}
        />
        <Button variant="ghost" full text={t.back} onClick={resetPrivateFlow} />
      </div>
    </div>
  )
}
