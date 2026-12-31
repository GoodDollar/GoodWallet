"use client"

import { useState } from "react"
import { Icon } from "ui"
import { formatUnits } from "viem"

import { formatTokenAmount } from "@/components/Utils/tokenFormat"
import type { BubbleToken } from "@/lib/soda/config"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSodaTokenBalance } from "@/lib/soda/useSodaBalances"
import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"
import { BubbleShieldDrawer, type ShieldMode } from "./BubbleShieldDrawer"
import { BubbleUnlockButton, BubbleUnlockError } from "./BubbleUnlockButton"
import { privateBadgeState } from "./bubbleUiState"
import { useBubbleUnlock } from "./useBubbleUnlock"

type BubblePrivateBadgeProps = {
  token: BubbleToken
  symbol?: string
}

/**
 * Home token-row add-on for Bubble tokens, under the row's total (public + private) balance: "incl. X private"
 * (opens Shield / Unshield) when there is a private balance, nothing when it is zero (the "Manage private balance"
 * action above the list covers shielding), otherwise a subtle "Unlock private" action.
 *
 * Renders nothing while Bubble privacy is disabled.
 */
export const BubblePrivateBadge = (props: BubblePrivateBadgeProps) =>
  BUBBLE_PRIVACY_ENABLED ? <PrivateBadge {...props} /> : null

const PrivateBadge = ({ token, symbol }: BubblePrivateBadgeProps) => {
  const t = useTranslation().translations.bubble
  const displaySymbol = symbol ?? token.underlyingSymbol
  const { client, balance, isOnboarded, isLoading } = useSodaTokenBalance({
    chainId: token.chainId,
    address: token.underlying,
  })
  const { unlock, isUnlocking, error } = useBubbleUnlock(token)
  const [drawerMode, setDrawerMode] = useState<ShieldMode>()

  if (!client) return null

  const privateBalance = balance?.privateBalance
  // Nothing private to report; the drawer stays mounted while open (e.g. right after unshielding everything).
  const hideBadge = isOnboarded && privateBalance === 0n
  if (hideBadge && drawerMode === undefined) return null

  return (
    // Keep clicks inside the badge (and its drawer) from selecting the token row.
    <span
      className={styles.badgeStack}
      onClick={(e) => e.stopPropagation()}
      translate="no"
    >
      {!hideBadge && (
        <span className={styles.badge}>
          {isOnboarded ? (
            <button
              type="button"
              className={styles.linkButton}
              title={t.shieldUnshield}
              onClick={() =>
                setDrawerMode(privateBalance ? "unshield" : "shield")
              }
            >
              <Icon name="BsShieldLock" />
              {privateBalance == null
                ? // Unknown is not zero: still loading, or the read failed (then say so instead of "…" forever).
                  privateBadgeState(privateBalance, isLoading) === "loading"
                  ? "…"
                  : t.privateBalanceUnavailable
                : t.includesPrivate(
                    formatTokenAmount(
                      formatUnits(privateBalance, token.underlyingDecimals),
                      displaySymbol,
                    ),
                  )}
            </button>
          ) : (
            <BubbleUnlockButton
              label={t.unlockShort}
              unlock={unlock}
              isUnlocking={isUnlocking}
            />
          )}
        </span>
      )}
      {!isOnboarded && <BubbleUnlockError error={error} />}
      <BubbleShieldDrawer
        open={drawerMode !== undefined}
        onClose={() => setDrawerMode(undefined)}
        token={token}
        symbol={displaySymbol}
        initialMode={drawerMode ?? "shield"}
      />
    </span>
  )
}
