"use client"

import { useId, useState } from "react"
import { Icon } from "ui"

import type { BubbleToken } from "@/lib/soda/config"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import {
  getDefaultManageBubbleToken,
  getManageableBubbleTokens,
  manageCardAction,
  manageDrawerInitialMode,
} from "@/lib/soda/manageTokens"
import { useIsBubbleOnboarded, useSodaClient } from "@/lib/soda/useSodaBalances"
import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"
import { BubbleShieldDrawer, type ShieldMode } from "./BubbleShieldDrawer"
import { BubbleUnlockError } from "./BubbleUnlockButton"
import { useBubbleUnlock } from "./useBubbleUnlock"

type ManagePrivateBalanceButtonProps = {
  token?: BubbleToken
  /** Display symbol of the wallet token for a fixed `token`. */
  symbol?: string
  variant?: "row" | "card"
}

/**
 * "Manage private balance ›": opens the manual Shield / Unshield drawer. Visible whether or not the private balance
 * is unlocked: while locked the card unlocks directly (`useBubbleUnlock`), and the row opens the drawer on Unshield,
 * the tab with the unlock action.
 *
 * - With `token`, the drawer manages that token only.
 * - Without it, the drawer opens on G$ on Celo and, when several Bubble tokens are supported, lets the user pick.
 *
 * `variant="row"` is the borderless ⚙ row inside a card below a hairline; `variant="card"` is the standalone
 * Portfolio card: shield tile, a second line that says what tapping does, and a "Locked" status while the private
 * balance is not unlocked (private-only tokens cannot be listed until then).
 * While the wallet signer is not ready the button is disabled with a one-line explanation (never a silent no-op).
 *
 * Renders nothing while Bubble privacy is disabled.
 */
export const ManagePrivateBalanceButton = (
  props: ManagePrivateBalanceButtonProps,
) => (BUBBLE_PRIVACY_ENABLED ? <ManagePrivateBalance {...props} /> : null)

const ManagePrivateBalance = ({
  token: fixedToken,
  symbol,
  variant = "row",
}: ManagePrivateBalanceButtonProps) => {
  const t = useTranslation().translations.bubble
  /** The tab the open drawer started on; undefined while closed. Fixed at opening so unlocking inside keeps the tab. */
  const [drawerMode, setDrawerMode] = useState<ShieldMode>()
  const [pickedToken, setPickedToken] = useState(() =>
    getDefaultManageBubbleToken(),
  )
  const token = fixedToken ?? pickedToken
  const client = useSodaClient(token?.chainId)
  const isOnboarded = useIsBubbleOnboarded(client)
  const { unlock, isUnlocking, error } = useBubbleUnlock(token)
  const hintId = useId()

  if (!token) return null

  const notReady = !client
  const isCard = variant === "card"
  const variantClass = isCard ? styles.manageCard : styles.manageRow
  const action = manageCardAction(isOnboarded, variant)

  return (
    <div className={styles.manageWrap}>
      <button
        type="button"
        className={`${styles.manageButton} ${variantClass}`}
        disabled={notReady || isUnlocking}
        aria-busy={isUnlocking}
        aria-haspopup={action === "drawer" ? "dialog" : undefined}
        aria-describedby={notReady ? hintId : undefined}
        onClick={() => {
          if (action === "unlock") {
            void unlock()
            return
          }
          // Every opening starts on the default (G$) rather than the last token picked.
          if (!fixedToken) setPickedToken(getDefaultManageBubbleToken())
          setDrawerMode(manageDrawerInitialMode(isOnboarded))
        }}
      >
        {isCard ? (
          <>
            <span className={styles.manageTile} aria-hidden>
              <Icon name="BsShieldLock" />
            </span>
            <span className={styles.manageText}>
              <span className={styles.manageLabel}>{t.manage}</span>
              <span className={styles.manageSub}>
                {isOnboarded ? t.manageHintUnlocked : t.manageHintLocked}
              </span>
            </span>
            {!isOnboarded && !notReady && (
              <span className={styles.manageStatus}>
                <Icon
                  name={isUnlocking ? "BsArrowRepeat" : "BsLockFill"}
                  size="small"
                  spin={isUnlocking}
                />
                {isUnlocking ? t.unlocking : t.locked}
              </span>
            )}
          </>
        ) : (
          <>
            <span className={styles.manageGear} aria-hidden>
              <Icon name="BsGearFill" size="small" />
            </span>
            <span className={styles.manageLabel}>{t.manage}</span>
          </>
        )}
        <span className={styles.manageChevron} aria-hidden>
          <Icon name="BsChevronRight" size="small" />
        </span>
      </button>
      {notReady && (
        <span id={hintId} className={styles.manageHint}>
          {t.manageUnavailable}
        </span>
      )}
      {!isOnboarded && <BubbleUnlockError error={error} />}

      <BubbleShieldDrawer
        open={drawerMode !== undefined}
        onClose={() => setDrawerMode(undefined)}
        token={token}
        symbol={fixedToken ? symbol : undefined}
        initialMode={drawerMode ?? "shield"}
        tokenOptions={fixedToken ? undefined : getManageableBubbleTokens()}
        onTokenChange={fixedToken ? undefined : setPickedToken}
      />
    </div>
  )
}
