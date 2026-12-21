"use client"

import { useEffect, useState } from "react"
import { Box, Button, createToast, Drawer, Icon, Text, updateToast } from "ui"
import { formatUnits, type Hex, parseUnits } from "viem"

import {
  formatMaxLabel,
  formatTokenAmount,
} from "@/components/Utils/tokenFormat"
import { toFriendlyTxError } from "@/components/Utils/txErrors"
import { TxDirection } from "@/hooks/useLedger/types"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import type { BubbleStep } from "@/lib/soda/client"
import { type BubbleToken, getBubbleNetwork } from "@/lib/soda/config"
import {
  addPendingUnwrap,
  removePendingUnwrap,
  usePendingUnwraps,
} from "@/lib/soda/pendingUnwraps"
import {
  refreshSodaBalances,
  useSodaTokenBalance,
} from "@/lib/soda/useSodaBalances"
import { SHIELDED_METHOD, UNSHIELDED_METHOD } from "@/stores/localActivity"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"
import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"
import { BubbleUnlockError } from "./BubbleUnlockButton"
import { describeBubbleStep } from "./bubbleSteps"
import { useBubbleUnlock } from "./useBubbleUnlock"

export type ShieldMode = "shield" | "unshield"

const AMOUNT_PATTERN = /^\d*\.?\d*$/

/**
 * Bottom-sheet panel to move a Bubble token between the public ERC-20 balance and the private (confidential)
 * balance, and to claim unshield payouts the privacy service parked.
 */
export const BubbleShieldDrawer = ({
  open,
  onClose,
  token,
  symbol,
  initialMode = "shield",
  tokenOptions,
  onTokenChange,
}: {
  open: boolean
  onClose: () => void
  token: BubbleToken
  /** Display symbol of the wallet token (defaults to the underlying symbol). */
  symbol?: string
  initialMode?: ShieldMode
  /** With more than one option (and `onTokenChange`), a token picker lets the user choose which balance to manage. */
  tokenOptions?: readonly BubbleToken[]
  onTokenChange?: (token: BubbleToken) => void
}) => {
  const { translations } = useTranslation()
  const t = translations.bubble
  const txErrors = t.txErrors
  const nativeSymbol = getBubbleNetwork(token.chainId)?.nativeSymbol ?? ""
  const displaySymbol = symbol ?? token.underlyingSymbol
  const { mutateBalancesForChain } = useTokenBalances()
  const { client, balance, isOnboarded } = useSodaTokenBalance({
    chainId: token.chainId,
    address: token.underlying,
  })
  const { unlock, isUnlocking, error: unlockError } = useBubbleUnlock(token)
  const pending = usePendingUnwraps(
    token.chainId,
    client?.account,
    token.confidential,
  )

  const [mode, setMode] = useState<ShieldMode>(initialMode)
  const [amount, setAmount] = useState("")
  const [step, setStep] = useState<BubbleStep>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setMode(initialMode)
      setAmount("")
    }
  }, [open, initialMode])

  // A different token means a different balance and decimals: never carry an amount across.
  const [amountToken, setAmountToken] = useState(token.confidential)
  if (amountToken !== token.confidential) {
    setAmountToken(token.confidential)
    setAmount("")
  }

  const pickerOptions =
    onTokenChange && tokenOptions && tokenOptions.length > 1
      ? tokenOptions
      : undefined

  const available =
    mode === "shield"
      ? balance?.publicBalance
      : (balance?.privateBalance ?? undefined)
  const availableText =
    available === undefined
      ? undefined
      : formatUnits(available, token.underlyingDecimals)

  let amountUnits: bigint | undefined
  try {
    amountUnits =
      amount && Number(amount) > 0
        ? parseUnits(amount, token.underlyingDecimals)
        : undefined
  } catch {
    amountUnits = undefined
  }
  const exceeds =
    amountUnits !== undefined &&
    available !== undefined &&
    amountUnits > available
  const needsUnlock = mode === "unshield" && !isOnboarded
  const canSubmit =
    !!client && !busy && amountUnits !== undefined && !exceeds && !needsUnlock

  /** Records a shield / unshield in Activity (persisted locally: indexers don't label these). */
  const recordActivity = (hash: Hex, units: bigint, kind: ShieldMode) => {
    if (!client) return
    const account = client.account.toLowerCase()
    const shielding = kind === "shield"
    activityHistoryStore.addPropagatingTx({
      hash,
      chainId: token.chainId,
      method: shielding ? SHIELDED_METHOD : UNSHIELDED_METHOD,
      // Shield moves public G$ out of the wallet balance; unshield brings it back.
      txDirection: shielding ? TxDirection.OUTGOING : TxDirection.INCOMING,
      from: shielding ? account : token.confidential.toLowerCase(),
      to: shielding ? token.confidential.toLowerCase() : account,
      tokenAddress: token.underlying,
      amount: formatUnits(units, token.underlyingDecimals),
      timestamp: Date.now() / 1000,
      isPrivate: true,
    })
  }

  const afterChange = () => {
    refreshSodaBalances()
    mutateBalancesForChain(token.chainId)
  }

  const onAmountChange = (raw: string) => {
    const value = raw.replace(",", ".")
    if (!AMOUNT_PATTERN.test(value)) return
    const decimals = value.split(".")[1]
    if (decimals && decimals.length > token.underlyingDecimals) return
    setAmount(value)
  }

  /** Runs one action with a busy state; `pendingMessage` opens a toast the task finishes (errors finish it here). */
  const run = async (
    label: string,
    pendingMessage: string | undefined,
    task: (toastId: string | undefined) => Promise<void>,
  ) => {
    setBusy(true)
    const toastId = pendingMessage
      ? createToast({ message: pendingMessage, status: "pending" })
      : undefined
    try {
      await task(toastId)
    } catch (e) {
      console.error(`Bubble: ${label} failed`, e)
      // Never surface raw JSON-RPC payloads (e.g. "insufficient funds for gas * price + value").
      const reason = toFriendlyTxError(e, txErrors, nativeSymbol).message
      const message = `${t.failure(label)}: ${reason}`
      if (toastId) {
        updateToast({ id: toastId, message, status: "error", autoClose: false })
      } else {
        createToast({ message, status: "error", autoClose: false })
      }
    } finally {
      setStep(undefined)
      setBusy(false)
      afterChange()
    }
  }

  const onSubmit = () => {
    if (!client || amountUnits === undefined) return
    const units = amountUnits
    const formatted = formatTokenAmount(amount, displaySymbol)
    if (mode === "shield") {
      return run(t.shield, `${t.shield} ${formatted}`, async (toastId) => {
        const hash = await client.shield(token, units, setStep)
        recordActivity(hash, units, "shield")
        if (toastId) {
          updateToast({
            id: toastId,
            message: t.success(t.shield, formatted),
            status: "success",
            autoClose: true,
          })
        }
        setAmount("")
        onClose()
      })
    }

    return run(t.unshield, `${t.unshield} ${formatted}`, async (toastId) => {
      const result = await client.unshield(token, units, setStep)
      // `failed` paid nothing and left the private balance as it was; every other outcome moved the amount out.
      if (result.status !== "failed") {
        recordActivity(
          result.hash,
          result.paidAmount !== null && result.paidAmount > 0n
            ? result.paidAmount
            : units,
          "unshield",
        )
      }
      const finish = (
        message: string,
        status: "success" | "pending" | "error",
      ) => {
        if (!toastId) return
        updateToast({
          id: toastId,
          message,
          status,
          autoClose: status !== "error",
        })
      }
      const remember = (unwrapRequestId: Hex) =>
        addPendingUnwrap(token.chainId, client.account, {
          confidential: token.confidential,
          unwrapRequestId,
          hash: result.hash,
          createdAt: Date.now(),
        })

      switch (result.status) {
        case "success":
        case "claimed": {
          const paid =
            result.paidAmount !== null
              ? formatTokenAmount(
                  formatUnits(result.paidAmount, token.underlyingDecimals),
                  displaySymbol,
                )
              : formatted
          finish(t.success(t.unshield, paid), "success")
          setAmount("")
          onClose()
          break
        }
        case "parked":
          if (result.unwrapRequestId) remember(result.unwrapRequestId)
          finish(t.unshieldParked, "pending")
          break
        case "timeout":
          if (result.unwrapRequestId) remember(result.unwrapRequestId)
          finish(t.unshieldPending, "pending")
          setAmount("")
          break
        case "failed":
          finish(
            `${t.failure(t.unshield)}: ${t.exceedsPrivateBalance}`,
            "error",
          )
          break
      }
    })
  }

  const onClaim = (unwrapRequestId: Hex) =>
    run(t.claim, undefined, async () => {
      if (!client) return
      if (!(await client.canClaimUnwrapped(token, unwrapRequestId))) {
        createToast({
          message: t.claimNotReady,
          status: "error",
          autoClose: true,
        })
        return
      }
      await client.claimUnwrapped(token, unwrapRequestId, setStep)
      removePendingUnwrap(token.chainId, client.account, unwrapRequestId)
      createToast({
        message: t.claimSuccess(displaySymbol),
        status: "success",
        autoClose: true,
      })
    })

  const title =
    mode === "shield"
      ? t.shieldTitle(displaySymbol)
      : t.unshieldTitle(displaySymbol)

  return (
    <Drawer open={open} onClose={busy ? () => {} : onClose}>
      <Box vertical gap="default">
        <Text style="20-600" align="center">
          {title}
        </Text>

        {pickerOptions && onTokenChange && (
          <div
            className={styles.tokenPicker}
            role="radiogroup"
            aria-label={t.manageTokenLabel}
          >
            {pickerOptions.map((option) => {
              const selected = option.confidential === token.confidential
              return (
                <button
                  key={option.confidential}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`${styles.tokenChip} ${selected ? styles.tokenChipActive : ""}`}
                  disabled={busy}
                  translate="no"
                  onClick={() => onTokenChange(option)}
                >
                  {option.underlyingSymbol}
                </button>
              )
            })}
          </div>
        )}

        {/* Segmented control: two toggle buttons (aria-pressed). The previous role="tab" buttons had no tabpanel. */}
        <div className={styles.tabs} role="group" aria-label={t.shieldUnshield}>
          {(["shield", "unshield"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              className={`${styles.tab} ${mode === m ? styles.tabActive : ""}`}
              disabled={busy}
              onClick={() => {
                setMode(m)
                setAmount("")
              }}
            >
              <Icon
                name={m === "shield" ? "BsShieldLock" : "BsUnlockFill"}
                size="small"
              />
              {m === "shield" ? t.shield : t.unshield}
            </button>
          ))}
        </div>

        <Text style="12-400" color="text-secondary">
          {mode === "shield" ? t.shieldDescription : t.unshieldDescription}
        </Text>

        {needsUnlock ? (
          <>
            <Button
              variant="solid"
              full
              icon="BsUnlockFill"
              text={isUnlocking ? t.unlocking : t.unlock}
              loading={isUnlocking}
              disabled={busy || !client}
              onClick={() => void unlock()}
            />
            <BubbleUnlockError error={unlockError} />
          </>
        ) : (
          <>
            <div className={styles.amountField}>
              <input
                className={styles.amountInput}
                inputMode="decimal"
                placeholder="0"
                value={amount}
                disabled={busy}
                aria-label={title}
                translate="no"
                onChange={(e) => onAmountChange(e.currentTarget.value)}
              />
              <span className={styles.amountSymbol} translate="no">
                {displaySymbol}
              </span>
              <span className={styles.maxSlot}>
                <Button
                  variant="pill"
                  // The available amount lives on the pill itself; the symbol sits right beside it.
                  text={formatMaxLabel(t.max, availableText)}
                  disabled={busy || !availableText || available === 0n}
                  onClick={() => availableText && setAmount(availableText)}
                />
              </span>
            </div>

            {exceeds && (
              <Text style="12-400" color="error">
                {mode === "shield"
                  ? t.exceedsPublicBalance
                  : t.exceedsPrivateBalance}
              </Text>
            )}

            <Button
              variant="solid"
              full
              icon={mode === "shield" ? "BsShieldLock" : "BsUnlockFill"}
              text={mode === "shield" ? t.shield : t.unshield}
              loading={busy}
              disabled={!canSubmit}
              onClick={onSubmit}
            />
          </>
        )}

        {step && (
          <Text style="12-400" color="text-secondary" align="center">
            {describeBubbleStep(step, t.steps)}…
          </Text>
        )}

        {pending.length > 0 && (
          <div className={styles.notice}>
            <Icon name="BsInfoCircleFill" />
            <Box vertical gap="small">
              <Text style="12-600">{t.pendingClaims(pending.length)}</Text>
              {pending.map((p) => (
                <div key={p.unwrapRequestId} className={styles.pendingItem}>
                  <a
                    href={client?.explorerTxUrl(p.hash)}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.linkButton}
                  >
                    {`${p.hash.slice(0, 8)}…${p.hash.slice(-6)}`}
                  </a>
                  <Box width="content" gap="small">
                    <button
                      type="button"
                      className={styles.linkButton}
                      disabled={busy}
                      onClick={() => onClaim(p.unwrapRequestId)}
                    >
                      {t.claim}
                    </button>
                    <button
                      type="button"
                      className={styles.linkButton}
                      aria-label={t.cancel}
                      disabled={busy}
                      onClick={() =>
                        client &&
                        removePendingUnwrap(
                          token.chainId,
                          client.account,
                          p.unwrapRequestId,
                        )
                      }
                    >
                      <Icon name="BsXCircle" />
                    </button>
                  </Box>
                </div>
              ))}
            </Box>
          </div>
        )}

        <Text style="12-400" color="text-tertiary" align="center">
          {t.poweredBy}
        </Text>
      </Box>
    </Drawer>
  )
}
