"use client"

import { useState } from "react"
import { Button, Icon, Text } from "ui"
import { formatUnits } from "viem"

import { BubbleShareDrawer } from "@/components/Bubble/BubbleShareDrawer"
import {
  formatTokenAmount,
  formatTokenPrice,
} from "@/components/Utils/tokenFormat"
import { useRouteTransition } from "@/hooks/useRouteTransition"
import { useSelectedCurrency } from "@/stores/currencyStore"
import { useTranslation } from "@/translations"

import { resetFormData } from "../../hooks/form"
import {
  resetPrivateFlow,
  sumPaidFees,
  usePrivateFlow,
} from "../../hooks/privateSend"
import {
  describePrivateSendStep,
  mergeStepKinds,
} from "../../utils/privateSendUx"
import styles from "./PrivateSend.module.css"

/**
 * Step 4: private receipt with what happened, the fee actually paid and an explorer link.
 *
 * Shown only for a transfer that is confirmed on chain. When its amount could not be read back
 * (`amountVerified === false`) the receipt says so instead of presenting the amount as verified.
 */
export const PrivateSendReceipt = () => {
  const { translations, locale } = useTranslation()
  const t = translations.bubble.privateSend
  const flow = usePrivateFlow()
  const selectedCurrency = useSelectedCurrency()
  const gotoHome = useRouteTransition(`/${locale}`)
  const summary = flow.summary
  const [shareOpen, setShareOpen] = useState(false)
  const sentHash = flow.hashes.confidentialTransfer
  const isUnverified = flow.amountVerified === false

  if (!summary) return null

  const steps = mergeStepKinds(summary.plannedKinds, flow.seenKinds)
    .filter((kind) => flow.statuses[kind] === "done")
    .map((kind) => describePrivateSendStep(kind, summary, t))

  // What the confirmed transactions paid (gasUsed × effectiveGasPrice); the review's estimate as a fallback.
  const paid = sumPaidFees(flow.fees)
  const paidText = (() => {
    if (paid === undefined) return undefined
    const native = formatUnits(paid, summary.nativeDecimals)
    const fiat =
      summary.nativePriceUsd !== undefined &&
      selectedCurrency.usdExchangeRate > 0
        ? formatTokenPrice(
            Number(native) * summary.nativePriceUsd,
            selectedCurrency,
          )
        : undefined
    return `${formatTokenAmount(native, summary.nativeSymbol)}${fiat ? ` (${fiat})` : ""}`
  })()

  const onDone = () => {
    resetFormData()
    resetPrivateFlow()
    gotoHome()
  }

  return (
    <div className={`${styles.root} ${styles.screen}`}>
      <div className={`${styles.header} ${styles.receiptHeader}`}>
        <span
          className={
            isUnverified
              ? `${styles.receiptBadge} ${styles.receiptBadgeUnverified}`
              : styles.receiptBadge
          }
        >
          <Icon
            name={isUnverified ? "BsExclamationTriangleFill" : "BsShieldCheck"}
            size="larger"
          />
        </span>
        <Text style="20-600" align="center">
          {isUnverified ? t.sentUnverified : t.sentPrivately}
        </Text>
        <span className={styles.amountText} translate="no">
          {summary.amountText}
        </span>
        {summary.fiatText && (
          <Text style="14-400" color="text-secondary" translate="no">
            {summary.fiatText}
          </Text>
        )}
        <Text style="14-400" color="text-soft" align="center" translate="no">
          {`${t.to} ${summary.recipientText}`}
        </Text>
        <span className={styles.hiddenBadge}>
          <Icon name="BsShieldLock" size="small" />
          <Text style="12-600" color="--pv-cyan-soft">
            {t.detailsHidden}
          </Text>
        </span>
      </div>

      {isUnverified && (
        <div className={styles.unverifiedNote} role="status">
          <span className={styles.lowGasIcon}>
            <Icon name="BsExclamationTriangleFill" />
          </span>
          <Text style="12-400" color="text-secondary">
            {t.unverifiedNote}
          </Text>
        </div>
      )}

      <div className={styles.card}>
        <Text style="14-600" color="text-secondary">
          {t.whatHappened}
        </Text>
        <ol className={`${styles.stepList} ${styles.receiptList}`}>
          {steps.map((step) => (
            <li key={step.kind} className={styles.stepItem}>
              <span className={`${styles.statusIcon} ${styles.statusDone}`}>
                <Icon name="BsCheckCircleFill" />
              </span>
              <span className={styles.stepText}>
                <Text style="14-600">{step.title}</Text>
                <Text style="12-400" color="text-soft" translate="no">
                  {step.description}
                </Text>
              </span>
              <span className={`${styles.statusPill} ${styles.pillDone}`}>
                {t.statusDone}
              </span>
            </li>
          ))}
        </ol>
      </div>

      <div className={`${styles.card} ${styles.detailRows}`}>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {t.network}
          </Text>
          <Text style="14-400" className={styles.rowValue}>
            {summary.networkName}
          </Text>
        </div>
        <div className={styles.row}>
          <Text style="14-600" color="text-secondary">
            {paidText ? t.networkFeePaid : t.networkFee}
          </Text>
          <Text style="14-400" translate="no" className={styles.rowValue}>
            {paidText ?? summary.feeText ?? "—"}
          </Text>
        </div>
      </div>

      <div className={styles.actions}>
        {sentHash && (
          <button
            type="button"
            className={styles.shareProofButton}
            onClick={() => setShareOpen(true)}
          >
            <Icon name="BsBoxArrowUp" size="small" />
            {translations.bubble.share.shareProof}
          </button>
        )}
        {flow.explorerUrl && (
          <a
            className={styles.explorerLink}
            href={flow.explorerUrl}
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="BsBoxArrowUpRight" size="small" />
            {t.viewOnExplorer}
          </a>
        )}
        <Button variant="solid" full text={t.done} onClick={onDone} />
      </div>

      {sentHash && (
        <BubbleShareDrawer
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          initialTab="share"
          initialTxHash={sentHash}
        />
      )}
    </div>
  )
}
