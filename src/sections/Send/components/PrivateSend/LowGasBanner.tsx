"use client"

import { useState } from "react"
import { Icon, Text } from "ui"

import { useTranslation } from "@/translations"

import { useNetworkFee } from "../../hooks/networkFee"
import { useSelectedTokens } from "../../hooks/transaction"
import styles from "./PrivateSend.module.css"
import { TopUpGasDrawer } from "./TopUpGasDrawer"

/** Amber "Add a little CELO for the network fee" banner; Top up explains where to send CELO (on Celo) for gas. */
export const LowGasBanner = () => {
  const t = useTranslation().translations.bubble.privateSend
  const { isLow, nativeSymbol, feeHint, neededHint } = useNetworkFee()
  const { selectedToken } = useSelectedTokens()
  const [topUpOpen, setTopUpOpen] = useState(false)

  if (!isLow || !nativeSymbol || !selectedToken) return null

  return (
    <div className={styles.root}>
      <div className={styles.lowGas} role="alert">
        <span className={styles.lowGasIcon}>
          <Icon name="BsFuelPump" />
        </span>
        <div className={styles.lowGasText}>
          <Text style="14-600" color="--pv-amber">
            {t.lowGasTitle(nativeSymbol)}
          </Text>
          <Text style="12-400" color="text-soft" translate="no">
            {/* What the wallet must hold to broadcast every step (unused gas is refunded). */}
            {t.lowGasSubtitle(neededHint ?? feeHint, nativeSymbol)}
          </Text>
        </div>
        <button
          type="button"
          className={styles.topUpButton}
          aria-haspopup="dialog"
          onClick={() => setTopUpOpen(true)}
        >
          {t.topUp}
        </button>
      </div>

      <TopUpGasDrawer
        open={topUpOpen}
        onClose={() => setTopUpOpen(false)}
        chainId={selectedToken.chainId}
        nativeSymbol={nativeSymbol}
        feeHint={feeHint}
      />
    </div>
  )
}
