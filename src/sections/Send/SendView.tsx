"use client"

import { useEffect } from "react"

import { setBottomSheetProps } from "@/components/Snippet/BottomSheet/bottomSheetStore"
import { Fallback } from "@/components/Snippet/Fallback"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useTranslation } from "@/translations"

import { LowGasBanner } from "./components/PrivateSend/LowGasBanner"
import { PrivacyToggleCard } from "./components/PrivateSend/PrivacyToggleCard"
import { PrivateSendFlow } from "./components/PrivateSend/PrivateSendFlow"
import { SendAmount } from "./components/SendAmount"
import { SendRecipient } from "./components/SendRecipient"
import { SendReview } from "./components/SendReview"
import { resetFormData } from "./hooks/form"
import {
  privateFlow,
  resetPrivateFlow,
  usePrivateFlow,
} from "./hooks/privateSend"
import styles from "./SendView.module.css"

export default function SendView() {
  const sendTranslations = useTranslation().translations.send
  const { tokens, balances, isLoading } = useTokenBalances()
  const { stage } = usePrivateFlow()

  setBottomSheetProps({
    title: sendTranslations.title,
  })

  // Leaving Send drops a finished or abandoned private flow; one still running keeps going and shows on return.
  useEffect(
    () => () => {
      if (!BUBBLE_PRIVACY_ENABLED) return
      if (privateFlow.stage === "receipt") resetFormData()
      resetPrivateFlow()
    },
    [],
  )

  if (isLoading) return <Fallback showLoading={true} />
  if (!tokens || !balances?.byChain)
    return <Fallback showText={sendTranslations.noTokens} />

  if (BUBBLE_PRIVACY_ENABLED && stage !== "form") {
    return (
      <div className={styles.container}>
        <PrivateSendFlow />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      <SendAmount />
      <SendRecipient />
      {BUBBLE_PRIVACY_ENABLED && (
        <>
          <PrivacyToggleCard />
          <LowGasBanner />
        </>
      )}
      <SendReview />
    </div>
  )
}
