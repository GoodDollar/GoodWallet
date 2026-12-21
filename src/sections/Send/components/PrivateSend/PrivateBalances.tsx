"use client"

import { Icon, type IconName } from "ui"
import { formatUnits } from "viem"

import {
  BubbleUnlockButton,
  BubbleUnlockError,
} from "@/components/Bubble/BubbleUnlockButton"
import { useBubbleUnlock } from "@/components/Bubble/useBubbleUnlock"
import { formatTokenAmount } from "@/components/Utils/tokenFormat"
import { useTranslation } from "@/translations"

import { useFormSnapshot } from "../../hooks/form"
import {
  useAmountUnits,
  usePrivateSendState,
  useSelectedTokens,
} from "../../hooks/transaction"
import {
  classifyPrivateReadiness,
  type PrivateReadiness,
} from "../../utils/privateSendUx"
import styles from "./PrivateSend.module.css"

const CUE: Record<PrivateReadiness, { className: string; icon: IconName }> = {
  ready: { className: styles.cueReady, icon: "BsCheckCircleFill" },
  needsShield: { className: styles.cueShort, icon: "BsShieldLock" },
  insufficient: {
    className: styles.cueInsufficient,
    icon: "BsExclamationCircleFill",
  },
  locked: { className: styles.cueShort, icon: "BsLockFill" },
}

/**
 * One frameless line under "available to send": "Public: 10 G$ · Private: 0 G$" (private tinted cyan, with an inline
 * Unlock while it is locked), plus (with "Send privately" on) whether the send takes 1 step (private balance covers
 * it) or 2 (shield first). Renders nothing unless the selected token is a Bubble token.
 */
export const PrivateBalances = () => {
  const t = useTranslation().translations.bubble.privateSend
  const { isPrivate } = useFormSnapshot()
  const { selectedToken } = useSelectedTokens()
  const { isSupported, bubbleToken, soda, publicUnits, privateUnits } =
    usePrivateSendState()
  const { unlock, isUnlocking, error } = useBubbleUnlock(bubbleToken)
  const amountUnits = useAmountUnits()

  if (!isSupported || !bubbleToken || !selectedToken) return null

  const format = (value: bigint) =>
    formatTokenAmount(
      formatUnits(value, selectedToken.decimals),
      selectedToken.symbol,
    )
  const publicText = publicUnits !== undefined ? format(publicUnits) : "…"

  // `null` private units while unlocked means "still decrypting": no cue until it is known.
  const readiness =
    publicUnits === undefined
      ? undefined
      : !soda.isOnboarded
        ? "locked"
        : privateUnits === null
          ? undefined
          : classifyPrivateReadiness({
              amount: amountUnits ?? 0n,
              publicBalance: publicUnits,
              privateBalance: privateUnits,
            })
  const cueText: Record<PrivateReadiness, string> = {
    ready: t.readyOneStep,
    needsShield: t.shortTwoSteps,
    insufficient: t.insufficient,
    locked: t.lockedCue,
  }

  return (
    <div className={`${styles.root} ${styles.balances}`}>
      <p className={styles.balanceLine}>
        <span className={styles.balancePublic}>
          {`${t.publicLabel}: `}
          <span className={styles.balanceValue} translate="no">
            {publicText}
          </span>
        </span>
        <span className={styles.balanceDot} aria-hidden>
          ·
        </span>
        <span className={styles.balancePrivate}>
          <Icon
            name={soda.isOnboarded ? "BsShieldLock" : "BsLockFill"}
            size="small"
          />
          {`${t.privateLabel}: `}
          {soda.isOnboarded ? (
            <span className={styles.balanceValue} translate="no">
              {privateUnits !== null ? format(privateUnits) : "…"}
            </span>
          ) : (
            <BubbleUnlockButton
              label={t.unlock}
              unlock={unlock}
              isUnlocking={isUnlocking}
              disabled={!soda.client}
              className={styles.unlockLink}
              iconSize="small"
              // The amount card focuses its input on click.
              stopPropagation
            />
          )}
        </span>
      </p>
      {!soda.isOnboarded && <BubbleUnlockError error={error} />}

      {isPrivate && readiness && (
        <p
          className={`${styles.cue} ${CUE[readiness].className}`}
          role="status"
        >
          <Icon name={CUE[readiness].icon} size="small" />
          {cueText[readiness]}
        </p>
      )}
    </div>
  )
}
