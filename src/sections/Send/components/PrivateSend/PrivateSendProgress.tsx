"use client"

import { Button, Icon, Text } from "ui"

import { useTranslation } from "@/translations"

import {
  isRunningStatus,
  type PrivateStepStatus,
  resetPrivateFlow,
  usePrivateFlow,
  usePrivateSendRunner,
} from "../../hooks/privateSend"
import {
  describePrivateSendStep,
  mergeStepKinds,
} from "../../utils/privateSendUx"
import styles from "./PrivateSend.module.css"

const StatusIcon = ({
  status,
  number,
}: {
  status: PrivateStepStatus
  number: number
}) => {
  if (status === "done") {
    return (
      <span className={`${styles.statusIcon} ${styles.statusDone}`}>
        <Icon name="BsCheckCircleFill" />
      </span>
    )
  }
  if (status === "failed") {
    return (
      <span className={`${styles.statusIcon} ${styles.statusFailed}`}>
        <Icon name="BsXCircleFill" />
      </span>
    )
  }
  if (isRunningStatus(status)) {
    // CSS ring + pulse: always visible on the dark card (no external SVG color dependency).
    return (
      <span className={`${styles.statusIcon} ${styles.statusActive}`}>
        <span className={styles.spinner} aria-hidden />
      </span>
    )
  }
  return <span className={styles.stepNumber}>{number}</span>
}

/** Step 3: live stepper while the steps run one after the other, with what each signature does. */
export const PrivateSendProgress = () => {
  const t = useTranslation().translations.bubble.privateSend
  const flow = usePrivateFlow()
  const runPrivateSend = usePrivateSendRunner()
  const summary = flow.summary

  if (!summary) return null

  const kinds = mergeStepKinds(summary.plannedKinds, flow.seenKinds)
  const steps = kinds.map((kind) => ({
    ...describePrivateSendStep(kind, summary, t),
    status: flow.statuses[kind] ?? ("upNext" as const),
  }))

  const activeIndex = (() => {
    const running = steps.findIndex(
      (step) => isRunningStatus(step.status) || step.status === "failed",
    )
    if (running !== -1) return running
    const next = steps.findIndex((step) => step.status !== "done")
    return next === -1 ? steps.length - 1 : next
  })()
  const active = steps[activeIndex]
  const hasFailed = !!flow.error

  const statusText = hasFailed
    ? undefined
    : (flow.preparing ??
      (active.status === "verifying"
        ? t.statusVerifying
        : active.status === "confirming"
          ? t.statusConfirming
          : active.status === "signing"
            ? t.statusSigning
            : t.statusPreparing))

  const activeAmount =
    active.kind === "confidentialTransfer"
      ? summary.amountText
      : (summary.shieldAmountText ?? summary.amountText)
  const activeTo =
    active.kind === "confidentialTransfer"
      ? summary.recipientText
      : t.yourPrivateBalance

  const badgeFor = (status: PrivateStepStatus, index: number) => {
    if (status === "done") {
      return { text: t.statusDone, className: styles.pillDone }
    }
    if (status === "failed") {
      return { text: t.statusFailed, className: styles.pillFailed }
    }
    if (isRunningStatus(status)) {
      return { text: t.statusInProgress, className: styles.pillActive }
    }
    return index > activeIndex
      ? { text: t.statusUpNext, className: styles.pillMuted }
      : undefined
  }

  return (
    <div className={`${styles.root} ${styles.screen}`}>
      <div className={styles.stepper}>
        <div className={styles.cardHeader}>
          <Text style="16-600">{t.progressTitle}</Text>
          <span className={styles.stepsBadge} aria-live="polite">
            {t.stepOf(activeIndex + 1, steps.length)}
          </span>
        </div>
        <div className={styles.stepperBar} aria-hidden>
          {steps.map((step, index) => (
            <span
              key={step.kind}
              className={[
                styles.stepperSegment,
                step.status === "done" && styles.segmentDone,
                step.status === "failed" && styles.segmentFailed,
                index === activeIndex &&
                  isRunningStatus(step.status) &&
                  styles.segmentActive,
              ]
                .filter(Boolean)
                .join(" ")}
            />
          ))}
        </div>
      </div>

      <ol className={`${styles.card} ${styles.stepList} ${styles.stepCard}`}>
        {steps.map((step, index) => {
          const badge = badgeFor(step.status, index)
          const isCurrent = index === activeIndex && !hasFailed
          return (
            <li
              key={step.kind}
              className={[
                styles.stepItem,
                isCurrent &&
                  isRunningStatus(step.status) &&
                  styles.stepItemActive,
                step.status === "failed" && styles.stepItemFailed,
              ]
                .filter(Boolean)
                .join(" ")}
              aria-current={isCurrent ? "step" : undefined}
            >
              <StatusIcon status={step.status} number={index + 1} />
              <span className={styles.stepText}>
                <Text style="14-600">{step.title}</Text>
                <Text style="12-400" color="text-soft" translate="no">
                  {step.description}
                </Text>
              </span>
              {badge && (
                <span className={`${styles.statusPill} ${badge.className}`}>
                  {badge.text}
                </span>
              )}
            </li>
          )
        })}
      </ol>

      {hasFailed ? (
        <>
          <div className={styles.errorCard} role="alert">
            <span className={styles.errorIcon}>
              <Icon name="BsExclamationTriangleFill" />
            </span>
            <span className={styles.stepText}>
              <Text style="14-600" color="--pv-red">
                {flow.unconfirmedTransferHash
                  ? t.maybeSentTitle
                  : flow.confirmationPending
                    ? t.stillConfirmingTitle
                    : t.failedTitle}
              </Text>
              <Text style="12-400" color="text-soft">
                {flow.error}
              </Text>
              {flow.unconfirmedTransferHash && (
                <Text style="12-400" color="text-soft">
                  {t.maybeSentNote}
                </Text>
              )}
            </span>
          </div>
          <div className={styles.actions}>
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
            <Button
              variant="solid"
              full
              icon="BsArrowRepeat"
              text={t.retry}
              loading={flow.isRunning}
              onClick={() => void runPrivateSend()}
            />
            <Button
              variant="ghost"
              full
              text={t.back}
              disabled={flow.isRunning}
              onClick={resetPrivateFlow}
            />
          </div>
        </>
      ) : (
        <div className={`${styles.card} ${styles.activePanel}`}>
          <Text style="14-600" translate="no">
            {active.signing}
          </Text>
          <div className={styles.detailRows}>
            <div className={styles.row}>
              <Text style="12-600" color="text-secondary">
                {t.action}
              </Text>
              <Text style="12-400" className={styles.rowValue}>
                {active.title}
              </Text>
            </div>
            <div className={styles.row}>
              <Text style="12-600" color="text-secondary">
                {t.amount}
              </Text>
              <Text style="12-400" translate="no" className={styles.rowValue}>
                {activeAmount}
              </Text>
            </div>
            <div className={styles.row}>
              <Text style="12-600" color="text-secondary">
                {t.to}
              </Text>
              <Text style="12-400" translate="no" className={styles.rowValue}>
                {activeTo}
              </Text>
            </div>
            <div className={styles.row}>
              <Text style="12-600" color="text-secondary">
                {t.networkFee}
              </Text>
              <Text style="12-400" translate="no" className={styles.rowValue}>
                {summary.feeText ?? "…"}
              </Text>
            </div>
          </div>
          <div className={styles.note}>
            <Icon name="BsLockFill" size="small" />
            <Text style="12-400" color="text-secondary">
              {t.fundsStay}
            </Text>
          </div>
          <div className={styles.liveStatus} aria-live="polite">
            <span className={styles.liveDot} aria-hidden />
            <Text style="12-600" color="--pv-cyan-soft">
              {statusText}
            </Text>
          </div>
        </div>
      )}
    </div>
  )
}
