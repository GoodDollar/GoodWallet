"use client"

import { Box, Button, Drawer, Icon, Text } from "ui"

import { AVAILABLE_CHAINS } from "@/chain/chains"
import { getBubbleNetwork } from "@/lib/soda/config"
import { useSessionContext } from "@/login"
import { QRCodeWithLogo } from "@/sections/Receive/components/QRCodeWithLogo"
import { useTranslation } from "@/translations"

import styles from "./PrivateSend.module.css"

/**
 * "Add CELO on the Celo network": where to send the native gas token, with the wallet's own address on that chain as
 * a QR code and a one-tap copy. Replaces the generic Receive screen, whose default "Ethereum" entry made users think
 * they needed ETH on Ethereum.
 */
export const TopUpGasDrawer = ({
  open,
  onClose,
  chainId,
  nativeSymbol,
  feeHint,
}: {
  open: boolean
  onClose: () => void
  chainId: number
  /** Native gas token of `chainId`, e.g. "CELO". */
  nativeSymbol: string
  /** Approximate fee per transfer, e.g. "$0.01". */
  feeHint: string
}) => {
  const t = useTranslation().translations.bubble.privateSend
  const { addresses } = useSessionContext()
  const chain = AVAILABLE_CHAINS.get(chainId)
  const networkName = getBubbleNetwork(chainId)?.chainName ?? chain?.name ?? ""
  const address = chain ? addresses?.get(chain.family) : undefined

  return (
    <Drawer open={open} onClose={onClose}>
      <Box vertical gap="default">
        <div className={styles.topUpHeader}>
          <span className={styles.topUpIcon}>
            <Icon name="BsFuelPump" />
          </span>
          <Text style="20-600" align="center">
            {t.topUpTitle(nativeSymbol, networkName)}
          </Text>
        </div>

        <Text style="14-400" color="text-secondary" align="center">
          {t.topUpExplanation(nativeSymbol, networkName, feeHint)}
        </Text>

        {address && (
          <>
            <div className={styles.topUpQr}>
              <QRCodeWithLogo value={address} logo="/icon.svg" />
              <Text style="12-400" color="text-soft" align="center">
                {t.topUpScan(nativeSymbol, networkName)}
              </Text>
            </div>

            <div className={styles.topUpAddress}>
              <Text style="12-600" color="text-secondary">
                {t.topUpAddressLabel(networkName)}
              </Text>
              <code className={styles.topUpAddressValue} translate="no">
                {address}
              </code>
              <Button
                variant="pill"
                icon="BsCopy"
                text={t.copyAddress}
                copyValue={address}
              />
            </div>
          </>
        )}

        <div className={styles.topUpNote}>
          <Icon name="BsInfoCircle" size="small" />
          <Text style="12-400" color="text-secondary">
            {t.topUpAddressNote(networkName)}
          </Text>
        </div>
      </Box>
    </Drawer>
  )
}
