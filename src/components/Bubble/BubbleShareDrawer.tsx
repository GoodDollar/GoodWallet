"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Box, Button, Drawer, Icon, Text } from "ui"
import { isAddress } from "viem"

import { truncateString } from "@/components/Utils/format"
import { formatTokenAmount } from "@/components/Utils/tokenFormat"
import { toFriendlyTxError } from "@/components/Utils/txErrors"
import type {
  ShareTransactionResult,
  SodaClient,
  VerifySharedTransactionResult,
} from "@/lib/soda/client"
import { CELO_BUBBLE, CELO_MAINNET_CHAIN_ID } from "@/lib/soda/config"
import { buildShareLink, normalizeTxHash, ShareError } from "@/lib/soda/sharing"
import { useSodaClient } from "@/lib/soda/useSodaBalances"
import {
  recordSharedTransaction,
  useSharedTransactions,
} from "@/stores/sharedTransactions"
import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"
import { BubbleUnlockError } from "./BubbleUnlockButton"
import { canVerify } from "./bubbleUiState"
import { useBubbleUnlock } from "./useBubbleUnlock"

export type ShareDrawerTab = "share" | "verify"

export type RecentPrivateTx = {
  txHash: string
  symbol: string
  /** Empty for an entry restored after a reload (private amounts are never stored on the device). */
  amount: string
  to: string
  timeStamp: Date
}

const RECENT_LIMIT = 4
const SHARED_LIST_LIMIT = 5
const COPIED_RESET_MS = 1600
/** Unlocking is per account, not per token: any Celo Bubble token selects the network. */
const UNLOCK_TOKEN = CELO_BUBBLE.tokens[0]

const shortAddress = (address: string) => truncateString(address, 6, 4)
const shortHash = (hash: string) => truncateString(hash, 8, 6)

/** Copies text and remembers which control did it, for a short "Copied!" state. */
const useCopyFeedback = () => {
  const [copiedKey, setCopiedKey] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return
    }
    setCopiedKey(key)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopiedKey(undefined), COPIED_RESET_MS)
  }, [])
  return { copiedKey, copy }
}

type BubbleShareDrawerProps = {
  isOpen: boolean
  onClose: () => void
  initialTab?: ShareDrawerTab
  initialTxHash?: string
  recentPrivateTxs?: readonly RecentPrivateTx[]
}

/**
 * Direct on-chain sharing of Bubble private transfers: grant one wallet read access to one transfer's encrypted
 * amount (`GCACL.permit`), and verify + decrypt a transfer someone shared with this wallet.
 *
 * Its state is keyed by account: a decrypted amount, a permission result or a verification still in flight belongs
 * to the wallet that asked, and must not carry over if the account changes while the drawer is mounted.
 */
export const BubbleShareDrawer = (props: BubbleShareDrawerProps) => {
  const client = useSodaClient(CELO_MAINNET_CHAIN_ID)
  return <ShareDrawer key={client?.account ?? ""} client={client} {...props} />
}

const ShareDrawer = ({
  client,
  isOpen,
  onClose,
  initialTab = "share",
  initialTxHash,
  recentPrivateTxs,
}: BubbleShareDrawerProps & { client: SodaClient | undefined }) => {
  const { translations, locale } = useTranslation()
  const t = translations.bubble.share
  const txErrors = translations.bubble.txErrors
  const bubbleUnlock = useBubbleUnlock(UNLOCK_TOKEN)
  const { unlock, isUnlocking, error: unlockError } = bubbleUnlock
  const sharedList = useSharedTransactions(
    CELO_MAINNET_CHAIN_ID,
    client?.account,
  )
  const { copiedKey, copy } = useCopyFeedback()

  const [tab, setTab] = useState<ShareDrawerTab>(initialTab)
  const [shareTx, setShareTx] = useState("")
  const [viewer, setViewer] = useState("")
  const [shareBusy, setShareBusy] = useState(false)
  const [shareError, setShareError] = useState<string>()
  const [shareResult, setShareResult] = useState<ShareTransactionResult>()

  const [verifyTx, setVerifyTx] = useState("")
  const [verifyBusy, setVerifyBusy] = useState(false)
  const [verifyError, setVerifyError] = useState<string>()
  const [verifyResult, setVerifyResult] =
    useState<VerifySharedTransactionResult>()

  const busy = shareBusy || verifyBusy || isUnlocking

  const describeError = (error: unknown) =>
    error instanceof ShareError
      ? t.errors[error.code]
      : toFriendlyTxError(error, txErrors, CELO_BUBBLE.nativeSymbol).message

  const shareLink = (txHash: string) =>
    buildShareLink(window.location.origin, `/${locale}`, txHash)

  const runVerify = async (rawHash: string) => {
    const hash = normalizeTxHash(rawHash)
    setVerifyResult(undefined)
    if (!hash) {
      setVerifyError(t.errors.invalidHash)
      return
    }
    if (!client) {
      setVerifyError(t.signInRequired)
      return
    }
    setVerifyError(undefined)
    setVerifyBusy(true)
    try {
      setVerifyResult(await client.verifySharedTransaction(hash))
    } catch (e) {
      console.error("Bubble: verifying a shared transaction failed", e)
      setVerifyError(`${t.verifyFailed}: ${describeError(e)}`)
    } finally {
      setVerifyBusy(false)
    }
  }

  // Each opening starts fresh from the entry point's tab and hash; a verify link checks itself right away.
  const autoVerified = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!isOpen) {
      autoVerified.current = undefined
      return
    }
    const hash = initialTxHash?.trim() ?? ""
    setTab(initialTab)
    setShareTx(initialTab === "share" ? hash : "")
    setVerifyTx(initialTab === "verify" ? hash : "")
    setViewer("")
    setShareError(undefined)
    setShareResult(undefined)
    setVerifyError(undefined)
    setVerifyResult(undefined)
  }, [isOpen, initialTab, initialTxHash])

  useEffect(() => {
    if (!isOpen || initialTab !== "verify" || !client) return
    const hash = normalizeTxHash(initialTxHash)
    if (!hash || autoVerified.current === hash) return
    autoVerified.current = hash
    void runVerify(hash)
  }, [isOpen, initialTab, initialTxHash, client])

  const onGrant = async () => {
    const hash = normalizeTxHash(shareTx)
    if (!hash) {
      setShareError(t.errors.invalidHash)
      return
    }
    const viewerAddress = viewer.trim()
    if (!isAddress(viewerAddress)) {
      setShareError(t.errors.invalidViewer)
      return
    }
    if (!client) {
      setShareError(t.signInRequired)
      return
    }
    if (viewerAddress.toLowerCase() === client.account.toLowerCase()) {
      setShareError(t.errors.selfViewer)
      return
    }
    setShareError(undefined)
    setShareBusy(true)
    try {
      const result = await client.shareTransaction(hash, viewerAddress)
      const known = recentPrivateTxs?.find(
        (tx) => tx.txHash.toLowerCase() === hash,
      )
      recordSharedTransaction(CELO_MAINNET_CHAIN_ID, client.account, {
        txHash: hash,
        viewer: result.viewer,
        tokenSymbol: known?.symbol ?? result.token.underlyingSymbol,
        ...(result.permitTxHash && { permitTxHash: result.permitTxHash }),
        ...(result.alreadyPermitted && { alreadyPermitted: true }),
        createdAt: Date.now(),
      })
      setShareResult(result)
    } catch (e) {
      console.error("Bubble: sharing a private transaction failed", e)
      setShareError(`${t.grantFailed}: ${describeError(e)}`)
    } finally {
      setShareBusy(false)
    }
  }

  const onUnlockAndDecrypt = async () => {
    if (await unlock()) await runVerify(verifyTx)
  }

  const resetShare = () => {
    setShareResult(undefined)
    setShareError(undefined)
    setShareTx("")
    setViewer("")
  }

  const recent = (recentPrivateTxs ?? []).slice(0, RECENT_LIMIT)
  const selectedHash = normalizeTxHash(shareTx)

  return (
    <Drawer open={isOpen} onClose={onClose} dismissible={!busy}>
      <Box vertical gap="default" scroll>
        <Text style="20-600" align="center">
          {t.title}
        </Text>

        <div className={styles.tabs} role="group" aria-label={t.tabsLabel}>
          {(["share", "verify"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              className={`${styles.tab} ${tab === value ? styles.tabActive : ""}`}
              disabled={busy}
              onClick={() => setTab(value)}
            >
              <Icon
                name={value === "share" ? "BsBoxArrowUp" : "BsShieldCheck"}
                size="small"
              />
              <span className={styles.tabLabel}>
                {value === "share" ? t.tabShare : t.tabVerify}
              </span>
            </button>
          ))}
        </div>

        {tab === "share" ? (
          shareResult ? (
            <div className={`${styles.resultCard} ${styles.resultCardOk}`}>
              <div className={styles.resultHeader}>
                <span className={styles.resultIcon}>
                  <Icon name="BsCheckCircleFill" />
                </span>
                <span className={styles.resultHeaderText}>
                  <Text style="16-600">
                    {shareResult.alreadyPermitted
                      ? t.alreadyPermittedTitle
                      : t.grantedTitle}
                  </Text>
                  <Text style="12-400" color="text-secondary">
                    {shareResult.alreadyPermitted
                      ? t.alreadyPermittedDescription
                      : t.grantedDescription}
                  </Text>
                </span>
              </div>
              <dl className={styles.detailList}>
                <div className={styles.detailRow}>
                  <dt>{t.viewer}</dt>
                  <dd translate="no" title={shareResult.viewer}>
                    {shortAddress(shareResult.viewer)}
                  </dd>
                </div>
                <div className={styles.detailRow}>
                  <dt>{t.transaction}</dt>
                  <dd translate="no" title={shareResult.txHash}>
                    {`${shareResult.token.underlyingSymbol} · ${shortHash(shareResult.txHash)}`}
                  </dd>
                </div>
              </dl>
              <Button
                variant="solid"
                full
                icon={copiedKey === "result" ? "BsCheckLg" : "BsLink45Deg"}
                text={copiedKey === "result" ? t.copied : t.copyLink}
                onClick={() =>
                  void copy("result", shareLink(shareResult.txHash))
                }
              />
              <div className={styles.inlineActions}>
                {shareResult.permitTxHash && client && (
                  <a
                    className={styles.linkButton}
                    href={client.explorerTxUrl(shareResult.permitTxHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Icon name="BsBoxArrowUpRight" size="small" />
                    {t.viewPermitTx}
                  </a>
                )}
                <button
                  type="button"
                  className={styles.linkButton}
                  onClick={resetShare}
                >
                  <Icon name="BsArrowRepeat" size="small" />
                  {t.shareAnother}
                </button>
              </div>
            </div>
          ) : (
            <>
              {recent.length > 0 && (
                <div className={styles.fieldGroup}>
                  <Text style="12-600" color="text-secondary">
                    {t.recentLabel}
                  </Text>
                  <div className={styles.recentList}>
                    {recent.map((tx) => {
                      const selected = selectedHash === tx.txHash.toLowerCase()
                      return (
                        <button
                          key={tx.txHash}
                          type="button"
                          aria-pressed={selected}
                          className={`${styles.recentItem} ${selected ? styles.recentItemActive : ""}`}
                          disabled={busy}
                          onClick={() => {
                            setShareTx(tx.txHash)
                            setShareError(undefined)
                          }}
                        >
                          <span className={styles.recentIcon}>
                            <Icon name="BsShieldLock" size="small" />
                          </span>
                          <span className={styles.recentText}>
                            <span
                              className={styles.recentAmount}
                              translate="no"
                            >
                              {tx.amount
                                ? formatTokenAmount(tx.amount, tx.symbol)
                                : `${tx.symbol} · ${translations.bubble.amountHidden}`}
                            </span>
                            <span className={styles.recentMeta} translate="no">
                              {`${t.to} ${shortAddress(tx.to)} · ${tx.timeStamp.toLocaleDateString()}`}
                            </span>
                          </span>
                          {selected && (
                            <span className={styles.recentCheck}>
                              <Icon name="BsCheckCircleFill" size="small" />
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <ShareInput
                value={shareTx}
                placeholder={t.txHashLabel}
                disabled={busy}
                onChange={(value) => {
                  setShareTx(value)
                  setShareError(undefined)
                }}
              />
              <ShareInput
                value={viewer}
                placeholder={t.viewerLabel}
                disabled={busy}
                onChange={(value) => {
                  setViewer(value)
                  setShareError(undefined)
                }}
              />

              <Text style="12-400" color="text-secondary">
                {t.shareExplanation}
              </Text>

              {shareError && (
                <p className={styles.formError} role="alert">
                  {shareError}
                </p>
              )}

              <Button
                variant="solid"
                full
                icon="BsShieldCheck"
                text={t.grant}
                loading={shareBusy}
                disabled={busy || !shareTx.trim() || !viewer.trim()}
                onClick={() => void onGrant()}
              />
            </>
          )
        ) : (
          <>
            <ShareInput
              value={verifyTx}
              placeholder={t.verifyTxHashLabel}
              disabled={busy}
              onChange={(value) => {
                setVerifyTx(value)
                setVerifyError(undefined)
                setVerifyResult(undefined)
              }}
            />
            <Text style="12-400" color="text-secondary">
              {t.verifyExplanation}
            </Text>
            {verifyError && (
              <p className={styles.formError} role="alert">
                {verifyError}
              </p>
            )}
            {canVerify(verifyResult) && (
              <Button
                variant="solid"
                full
                icon="BsShieldCheck"
                text={t.verify}
                loading={verifyBusy}
                disabled={busy || !verifyTx.trim()}
                onClick={() => void runVerify(verifyTx)}
              />
            )}

            {verifyResult && !verifyResult.permitted && (
              <div className={`${styles.resultCard} ${styles.resultCardWarn}`}>
                <div className={styles.resultHeader}>
                  <span className={`${styles.resultIcon} ${styles.warnIcon}`}>
                    <Icon name="BsExclamationTriangleFill" />
                  </span>
                  <span className={styles.resultHeaderText}>
                    <Text style="16-600">{t.notPermittedTitle}</Text>
                    <Text style="12-400" color="text-secondary">
                      {t.notPermittedDescription}
                    </Text>
                  </span>
                </div>
                <dl className={styles.detailList}>
                  <div className={styles.detailRow}>
                    <dt>{t.yourWallet}</dt>
                    <dd translate="no" title={verifyResult.viewer}>
                      {shortAddress(verifyResult.viewer)}
                    </dd>
                  </div>
                </dl>
                <Button
                  variant="outlined"
                  full
                  icon={copiedKey === "me" ? "BsCheckLg" : "BsCopy"}
                  text={copiedKey === "me" ? t.copied : t.copyMyAddress}
                  onClick={() => void copy("me", verifyResult.viewer)}
                />
              </div>
            )}

            {verifyResult?.permitted && verifyResult.needsUnlock && (
              <div className={styles.resultCard}>
                <div className={styles.resultHeader}>
                  <span className={styles.resultIcon}>
                    <Icon name="BsShieldCheck" />
                  </span>
                  <span className={styles.resultHeaderText}>
                    <Text style="16-600">{t.permittedLockedTitle}</Text>
                    <Text style="12-400" color="text-secondary">
                      {t.permittedLockedDescription}
                    </Text>
                  </span>
                </div>
                <Button
                  variant="solid"
                  full
                  icon="BsUnlockFill"
                  text={t.unlockToDecrypt}
                  loading={isUnlocking || verifyBusy}
                  disabled={busy || !client}
                  onClick={() => void onUnlockAndDecrypt()}
                />
                <BubbleUnlockError error={unlockError} />
              </div>
            )}

            {verifyResult?.permitted && !verifyResult.needsUnlock && (
              <div className={`${styles.resultCard} ${styles.resultCardOk}`}>
                <span className={styles.verifiedBadge}>
                  <Icon name="BsShieldCheck" size="small" />
                  {t.verifiedBadge}
                </span>
                <div className={styles.receiptAmount}>
                  <Text style="12-600" color="text-secondary">
                    {t.amount}
                  </Text>
                  <span className={styles.bigAmount} translate="no">
                    {verifyResult.formattedAmount}
                    <span className={styles.bigAmountSymbol}>
                      {verifyResult.token.underlyingSymbol}
                    </span>
                  </span>
                </div>
                <dl className={styles.detailList}>
                  <div className={styles.detailRow}>
                    <dt>{t.from}</dt>
                    <dd translate="no" title={verifyResult.from}>
                      {shortAddress(verifyResult.from)}
                    </dd>
                  </div>
                  <div className={styles.detailRow}>
                    <dt>{t.to}</dt>
                    <dd translate="no" title={verifyResult.to}>
                      {shortAddress(verifyResult.to)}
                    </dd>
                  </div>
                  <div className={styles.detailRow}>
                    <dt>{t.network}</dt>
                    <dd>{CELO_BUBBLE.chainName}</dd>
                  </div>
                  <div className={styles.detailRow}>
                    <dt>{t.timestamp}</dt>
                    <dd>
                      {new Date(verifyResult.timestamp * 1000).toLocaleString()}
                    </dd>
                  </div>
                </dl>
                {client && (
                  <a
                    className={styles.explorerButton}
                    href={client.explorerTxUrl(verifyResult.txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Icon name="BsBoxArrowUpRight" size="small" />
                    {t.viewOnExplorer}
                  </a>
                )}
              </div>
            )}
          </>
        )}

        {tab === "share" && sharedList.length > 0 && (
          <div className={styles.fieldGroup}>
            <Text style="12-600" color="text-secondary">
              {t.sharedByYou}
            </Text>
            <ul className={styles.sharedList}>
              {sharedList.slice(0, SHARED_LIST_LIMIT).map((share) => {
                const key = `${share.txHash}:${share.viewer}`
                return (
                  <li key={key} className={styles.sharedItem}>
                    <span className={styles.recentText}>
                      <span className={styles.recentAmount} translate="no">
                        {`${t.viewer} ${shortAddress(share.viewer)}`}
                      </span>
                      <span className={styles.recentMeta} translate="no">
                        {`${share.tokenSymbol} · ${shortHash(share.txHash)} · ${new Date(share.createdAt).toLocaleDateString()}`}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={styles.chipButton}
                      onClick={() => void copy(key, shareLink(share.txHash))}
                    >
                      <Icon
                        name={copiedKey === key ? "BsCheckLg" : "BsLink45Deg"}
                        size="small"
                      />
                      {copiedKey === key ? t.copied : t.copyLinkShort}
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        <Text style="12-400" color="text-tertiary" align="center">
          {translations.bubble.poweredBy}
        </Text>
      </Box>
    </Drawer>
  )
}

const ShareInput = ({
  value,
  placeholder,
  disabled,
  onChange,
}: {
  value: string
  placeholder: string
  disabled: boolean
  onChange: (value: string) => void
}) => (
  <div className={styles.textField}>
    <input
      className={styles.textInput}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      translate="no"
      onChange={(e) => onChange(e.currentTarget.value)}
    />
  </div>
)
