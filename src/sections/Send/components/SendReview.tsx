"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button, createToast, updateToast } from "ui"

import { normalizeEvmAddress } from "ethers-utils"
import { AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { UncertainBroadcastError } from "@/chain/provider/Bitcoin/bitcoinProvider"
import { getChainProvider } from "@/chain/provider/provider"
import {
  BITCOIN_FAMILY,
  BITCOIN_TESTNET_FAMILY,
  DOGE_FAMILY,
  DOGE_TESTNET_FAMILY,
  EVM_FAMILY,
  SOLANA_DEVNET_FAMILY,
  SOLANA_FAMILY,
  XRP_FAMILY,
  XRP_TESTNET_FAMILY,
} from "@/chain/types"
import { formatTokenAmount } from "@/components/Utils/tokenFormat"
import { toFriendlyTxError } from "@/components/Utils/txErrors"
import { useRouteTransition } from "@/hooks/useRouteTransition"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSelectedCurrency } from "@/stores/currencyStore"
import { useTranslation } from "@/translations"

import { SendAmount } from "../components/SendAmount"
import {
  openSendDialog,
  SendConfirmDialog,
} from "../components/SendConfirmDialog/SendConfirmDialog"
import { resetFormData, useFormSnapshot } from "../hooks/form"
import { useNetworkFee } from "../hooks/networkFee"
import { openPrivateReview } from "../hooks/privateSend"
import { usePrivateSendState, useSelectedTokens } from "../hooks/transaction"
import { BTCDialogDetails } from "./SendConfirmDialog/BTCDialogDetails"
import { EVMDialogDetails } from "./SendConfirmDialog/EVMDialogDetails"
import { SVMDialogDetails } from "./SendConfirmDialog/SVMDialogDetails"
import { XRPDialogDetails } from "./SendConfirmDialog/XRPDialogDetails"

export function SendReview() {
  const { translations, locale } = useTranslation()
  const sendTranslations = translations.send

  const gotoHome = useRouteTransition(`/${locale}`)

  const useFormSnap = useFormSnapshot()
  const { amountInCrypto, amountInSelectedCurrency, toAddress, show } =
    useFormSnap

  const selectedCurrency = useSelectedCurrency()

  const { mutateBalancesForChain } = useTokenBalances()

  const { selectedToken } = useSelectedTokens()

  const [isSending, setIsSending] = useState(false)
  const [isValid, setIsValid] = useState(false)

  const { isPrivateActive } = usePrivateSendState()
  const { isLow: isLowGas, nativeSymbol } = useNetworkFee()

  //TODO : Refactor later, this is a bit ugly but made like this to avoid changing EVM handling too much
  const submitTransaction = useRef<() => Promise<unknown>>(async () => {})
  const setSubmitTransaction = useCallback((fn: () => Promise<unknown>) => {
    submitTransaction.current = fn
  }, [])

  useEffect(() => {
    setIsValid(false)
  }, [selectedToken])

  const handleConfirm = async () => {
    if (
      !amountInCrypto ||
      !selectedToken ||
      (show === "selectedCurrency" && !amountInSelectedCurrency)
    ) {
      throw new Error("Amount or selectedToken is missing")
    }

    const status = await openSendDialog()
    if (status !== "accepted") return null

    const formattedAmount = formatTokenAmount(
      amountInCrypto,
      selectedToken.symbol,
    )
    const toastId = createToast({
      message: `${sendTranslations.sending} ${formattedAmount}`,
      status: "pending",
    })
    setIsSending(true)
    submitTransaction
      .current()
      .then(() => {
        const tokenAmount = Number(amountInCrypto)
        const usdAmount =
          Number(amountInSelectedCurrency) * selectedCurrency.usdExchangeRate

        captureEvent({
          type: AnalyticsEventTypes.SendSucceeded,
          chainId: selectedToken.chainId,
          symbol: selectedToken.symbol,
          tokenAddress: selectedToken.address,
          amount: tokenAmount,
          usdAmount: Number.isFinite(usdAmount) ? usdAmount : 0,
        })
        updateToast({
          id: toastId,
          message: `${sendTranslations.sendSuccess} ${formattedAmount}`,
          status: "success",
          autoClose: true,
        })

        mutateBalancesForChain(selectedToken.chainId)
        gotoHome()
        resetFormData()
      })
      .catch((error) => {
        if (error instanceof UncertainBroadcastError) {
          console.warn(error.message)
          updateToast({
            id: toastId,
            message: `Broadcast status pending for ${formattedAmount} (${error.txid.slice(0, 8)}…) — check activity before retrying`,
            status: "pending",
            autoClose: true,
          })
          mutateBalancesForChain(selectedToken.chainId)
          gotoHome()
          resetFormData()
          return
        }

        captureEvent({
          type: AnalyticsEventTypes.SendFailed,
          chainId: selectedToken.chainId,
          symbol: selectedToken.symbol,
          tokenAddress: selectedToken.address,
          amount: Number(amountInCrypto),
        })

        const msg = `${sendTranslations.sendFailure} ${formattedAmount}`
        // With Bubble privacy on, explain known failures (e.g. not enough gas) in plain words; raw RPC payloads
        // only go to the console.
        const friendly = BUBBLE_PRIVACY_ENABLED
          ? toFriendlyTxError(error, translations.bubble.txErrors, nativeSymbol)
          : undefined
        updateToast({
          id: toastId,
          message:
            !friendly || friendly.kind === "unknown"
              ? msg
              : `${msg}: ${friendly.message}`,
          status: "error",
          autoClose: false,
        })
        console.error(msg, error)
      })
      .finally(() => {
        setSubmitTransaction(async () => {})
        setIsSending(false)
      })
  }

  const chainProvider = selectedToken && getChainProvider(selectedToken.chainId)

  const isAddressValid =
    chainProvider &&
    toAddress &&
    chainProvider.isValidAddress(
      normalizeEvmAddress(toAddress, selectedToken.chainId),
    )
  const isAmountValid = amountInCrypto && Number(amountInCrypto) > 0

  return (
    <>
      <Button
        variant="solid"
        text={sendTranslations.reviewTxBtnLabel}
        full
        disabled={
          !isAddressValid ||
          !isAmountValid ||
          isSending ||
          (BUBBLE_PRIVACY_ENABLED && isLowGas)
        }
        // Private sends get their own Review -> Progress -> Receipt flow instead of the confirm dialog.
        onClick={
          BUBBLE_PRIVACY_ENABLED && isPrivateActive
            ? openPrivateReview
            : handleConfirm
        }
      />

      {chainProvider && (
        <SendConfirmDialog
          title={sendTranslations.reviewTxBtnLabel}
          acceptBtnLabel={sendTranslations.confirmBtnLabel}
          rejectBtnLabel={sendTranslations.cancelBtnLabel}
          disableAcceptBtn={!isAddressValid || !isAmountValid || !isValid}
          loading={isSending}
        >
          <SendAmount inert={true} />
          {chainProvider.family === EVM_FAMILY ? (
            <EVMDialogDetails
              setSubmitTransaction={setSubmitTransaction}
              setIsValid={setIsValid}
            />
          ) : chainProvider.family === BITCOIN_FAMILY ||
            chainProvider.family === BITCOIN_TESTNET_FAMILY ||
            chainProvider.family === DOGE_FAMILY ||
            chainProvider.family === DOGE_TESTNET_FAMILY ? (
            <BTCDialogDetails
              setSubmitTransaction={setSubmitTransaction}
              setIsValid={setIsValid}
            />
          ) : chainProvider.family === SOLANA_FAMILY ||
            chainProvider.family === SOLANA_DEVNET_FAMILY ? (
            <SVMDialogDetails
              setSubmitTransaction={setSubmitTransaction}
              setIsValid={setIsValid}
            />
          ) : chainProvider.family === XRP_FAMILY ||
            chainProvider.family === XRP_TESTNET_FAMILY ? (
            <XRPDialogDetails
              setSubmitTransaction={setSubmitTransaction}
              setIsValid={setIsValid}
            />
          ) : null}
        </SendConfirmDialog>
      )}
    </>
  )
}
