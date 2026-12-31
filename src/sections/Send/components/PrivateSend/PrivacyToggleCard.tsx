"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Icon, Text } from "ui"

import bubbleStyles from "@/components/Bubble/Bubble.module.css"
import { BubbleUnlockError } from "@/components/Bubble/BubbleUnlockButton"
import { ManagePrivateBalanceButton } from "@/components/Bubble/ManagePrivateBalanceButton"
import { useBubbleUnlock } from "@/components/Bubble/useBubbleUnlock"
import { useTranslation } from "@/translations"

import { setIsPrivate, useFormSnapshot } from "../../hooks/form"
import { usePrivateSendState, useSelectedTokens } from "../../hooks/transaction"
import styles from "./PrivateSend.module.css"

/**
 * "Send privately" toggle card with an (i) explainer and, below a hairline inside the same card, the "Manage private
 * balance" row that opens the manual Shield / Unshield drawer. Before a token is selected, or for a token without a
 * Bubble wrapper, the card holds only the "Manage private balance" row (drawer defaults to G$ on Celo).
 */
export const PrivacyToggleCard = () => {
  const bubbleT = useTranslation().translations.bubble
  const t = bubbleT.privateSend
  const { isPrivate, tokenId } = useFormSnapshot()
  const { selectedToken } = useSelectedTokens()
  const { isSupported, bubbleToken, soda, publicUnits, privateUnits } =
    usePrivateSendState()
  const { unlock, isUnlocking, error } = useBubbleUnlock(bubbleToken)
  const [showInfo, setShowInfo] = useState(false)
  const infoId = useId()

  // With no public balance but a private one, a public send cannot succeed: switch to private once per token
  // (the user can still turn it off).
  const autoEnabledFor = useRef<string>(undefined)
  const tokenKey = tokenId ? `${tokenId.chainId}:${tokenId.address}` : undefined
  useEffect(() => {
    if (!isSupported || !tokenKey || autoEnabledFor.current === tokenKey) return
    if (publicUnits === 0n && privateUnits !== null && privateUnits > 0n) {
      autoEnabledFor.current = tokenKey
      if (!isPrivate) setIsPrivate(true)
    }
  }, [isSupported, tokenKey, publicUnits, privateUnits, isPrivate])

  // No token yet, or one without a Bubble wrapper: no toggle, but "Manage private balance" stays reachable (G$).
  if (!isSupported || !bubbleToken) {
    return (
      <div className={styles.root}>
        <div className={`${styles.toggleCard} ${styles.manageOnlyCard}`}>
          <ManagePrivateBalanceButton />
        </div>
      </div>
    )
  }

  const onToggle = async () => {
    const next = !isPrivate
    setIsPrivate(next)
    if (next && !soda.isOnboarded) {
      // Onboarding is one signature; unlocking now shows the private balance before the user commits to an amount.
      await unlock()
    }
  }

  return (
    <div className={styles.root}>
      <div
        className={`${styles.toggleCard} ${isPrivate ? styles.toggleCardOn : ""}`}
      >
        <div className={styles.toggleRow}>
          <span
            className={`${styles.shieldIcon} ${isPrivate ? styles.shieldIconOn : ""}`}
          >
            <Icon name="BsShieldLock" />
          </span>

          <div className={styles.toggleText}>
            <div className={styles.toggleTitleRow}>
              <Text style="14-600" noWrap>
                {t.toggleTitle}
              </Text>
              <span
                className={`${styles.badge} ${isPrivate ? styles.badgeOn : ""}`}
              >
                {isPrivate ? t.on : t.off}
              </span>
            </div>
            <div className={styles.subtitleRow}>
              <Text style="12-400" color="text-secondary" truncate>
                {t.toggleSubtitle}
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
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isPrivate}
            aria-label={t.toggleTitle}
            className={`${styles.switch} ${isPrivate ? styles.switchOn : ""}`}
            disabled={isUnlocking || !soda.client}
            onClick={onToggle}
          />
        </div>

        {isUnlocking && (
          <span className={bubbleStyles.linkButton} role="status" aria-busy>
            <Icon name="BsArrowRepeat" size="small" spin />
            {bubbleT.unlocking}
          </span>
        )}
        {isPrivate && !soda.isOnboarded && !isUnlocking && (
          <BubbleUnlockError error={error} />
        )}

        {showInfo && (
          <div id={infoId} className={styles.infoPanel}>
            <Text style="12-400" color="white">
              {t.infoToday}
            </Text>
            <Text style="12-400" color="text-soft">
              {t.infoFuture}
            </Text>
          </div>
        )}

        <hr className={styles.manageDivider} />
        <ManagePrivateBalanceButton
          token={bubbleToken}
          symbol={selectedToken?.symbol}
        />
      </div>
    </div>
  )
}
