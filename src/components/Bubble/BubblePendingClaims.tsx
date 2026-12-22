"use client"

import { Box, Icon, Text } from "ui"
import type { Hex } from "viem"

import type { PendingUnwrap } from "@/lib/soda/pendingUnwraps"
import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"

/**
 * The saved unshield claims of one token (`usePendingUnwraps`): a link to each request, "Claim", and a way to take a
 * stale entry off the list.
 *
 * An entry is the only handle GoodWallet has on a parked payout, so removing one takes two steps: the ✕ button only
 * asks (`onRemoveRequest`), and the entry is deleted from the confirmation that then opens under it
 * (`onRemoveConfirm`), which says what removing means. No single tap deletes a record.
 *
 * The confirmation state is the caller's (`removing`), so this component only renders and reports taps.
 */
export const BubblePendingClaims = ({
  pending,
  removing,
  disabled,
  explorerTxUrl,
  onClaim,
  onRemoveRequest,
  onRemoveConfirm,
  onRemoveCancel,
}: {
  pending: readonly PendingUnwrap[]
  /** The entry whose removal confirmation is open, if any. */
  removing: Hex | undefined
  disabled?: boolean
  explorerTxUrl: (hash: Hex) => string | undefined
  onClaim: (entry: PendingUnwrap) => void
  /** ✕ tapped: open the confirmation. Must not delete anything. */
  onRemoveRequest: (unwrapRequestId: Hex) => void
  /** Removal confirmed: delete the record. */
  onRemoveConfirm: (unwrapRequestId: Hex) => void
  onRemoveCancel: () => void
}) => {
  const t = useTranslation().translations.bubble
  if (!pending.length) return null

  return (
    <div className={styles.notice}>
      <Icon name="BsInfoCircleFill" />
      <Box vertical gap="small">
        <Text style="12-600">{t.pendingClaims(pending.length)}</Text>
        {pending.map((entry) => {
          const { hash, unwrapRequestId } = entry
          const confirming = removing === unwrapRequestId
          return (
            <div key={unwrapRequestId} className={styles.pendingEntry}>
              <div className={styles.pendingItem}>
                <a
                  href={explorerTxUrl(hash)}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.linkButton}
                >
                  {`${hash.slice(0, 8)}…${hash.slice(-6)}`}
                </a>
                <Box width="content" gap="small">
                  <button
                    type="button"
                    className={styles.linkButton}
                    disabled={disabled}
                    onClick={() => onClaim(entry)}
                  >
                    {t.claim}
                  </button>
                  {!confirming && (
                    <button
                      type="button"
                      className={styles.linkButton}
                      aria-label={t.claimRemove}
                      title={t.claimRemove}
                      disabled={disabled}
                      onClick={() => onRemoveRequest(unwrapRequestId)}
                    >
                      <Icon name="BsXCircle" />
                    </button>
                  )}
                </Box>
              </div>
              {confirming && (
                <div className={styles.pendingConfirm} role="alert">
                  <Text style="12-600">{t.claimRemoveTitle}</Text>
                  <Text style="12-400" color="text-secondary">
                    {t.claimRemoveWarning}
                  </Text>
                  <div className={styles.pendingConfirmActions}>
                    <button
                      type="button"
                      className={styles.linkButton}
                      onClick={onRemoveCancel}
                    >
                      {t.cancel}
                    </button>
                    <button
                      type="button"
                      className={`${styles.linkButton} ${styles.dangerLink}`}
                      disabled={disabled}
                      onClick={() => onRemoveConfirm(unwrapRequestId)}
                    >
                      {t.claimRemoveConfirm}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </Box>
    </div>
  )
}
