"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Image from "next/image"
import { Box, Button, Drawer, Slide3, Text } from "ui"
import { useSnapshot } from "valtio"

import { CELO_ADDRESS, ZERO_ADDRESS } from "ethers-utils"
import { useTranslation } from "translations"
import { AnalyticsEventTypes } from "@/analytics/types"
import { useAnalytics } from "@/analytics/useAnalytics"
import { CELO_CHAIN_ID } from "@/chain/chain-ids"
import { AVAILABLE_CHAINS_IDS, getChainName } from "@/chain/chains"
import {
  BubbleShareDrawer,
  type ShareDrawerTab,
} from "@/components/Bubble/BubbleShareDrawer"
import { LoadingSpinner } from "@/components/Snippet/LoadingSpinner"
import { type Tx, TxDirection } from "@/hooks/useLedger/types"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { getBubbleNetwork } from "@/lib/soda/config"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSessionContext } from "@/login"
import {
  isShieldOperation,
  PRIVATE_SENT_METHOD,
  SHIELDED_METHOD,
  UNSHIELDED_METHOD,
} from "@/stores/localActivity"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"

import type { ActivityHistoryItem } from "./ActivityHistoryItem"
import { SliderItem } from "./ActivityHistorySliderItem"
import { ActivityList } from "./ActivityList"
import { ChainSelectorSliderRow } from "./ChainSelectorSliderRow"

export const ActivityHistory = () => {
  const [selectedChainId, setSelectedChainId] = useState<number | null>(null)
  const { translations } = useTranslation()
  const { captureEvent } = useAnalytics()

  const { addresses } = useSessionContext()
  const [isOpen, setIsOpen] = useState(false)
  const [isChainSelectorOpen, setIsChainSelectorOpen] = useState(false)
  const [item, setItem] = useState<ActivityHistoryItem>()
  const [shareDrawer, setShareDrawer] = useState<{
    open: boolean
    tab: ShareDrawerTab
    txHash?: string
  }>({ open: false, tab: "share" })
  const { isLoading, refreshHistory } = useSnapshot(activityHistoryStore)
  const perChain = useSnapshot(activityHistoryStore).perChain
  const { tokens, prices } = useTokenBalances()

  useEffect(() => {
    if (addresses) {
      refreshHistory(addresses)
    }
  }, [addresses, refreshHistory])

  const onExpandItem = useCallback(
    (item: ActivityHistoryItem) => () => {
      setItem(item)
      captureEvent({
        type: AnalyticsEventTypes.ActivityHistoryExpand,
        txHash: item.txHash,
      })
      setIsOpen(true)
    },
    [captureEvent],
  )

  const onSelectChain = useCallback(
    (chainId: number | null) => {
      setSelectedChainId(chainId)
      captureEvent({
        type: AnalyticsEventTypes.ActivityHistoryFilter,
        chainId: chainId ?? 0,
      })
      setIsChainSelectorOpen(false)
    },
    [captureEvent, setSelectedChainId],
  )

  const mapTxListToActivityHistoryItemList = useCallback(
    (txList: Tx[]): ActivityHistoryItem[] => {
      const activityLabel = (tx: Tx) => {
        if (BUBBLE_PRIVACY_ENABLED && tx.isPrivate) {
          if (tx.method === SHIELDED_METHOD) {
            return translations.bubble.activityShielded
          }
          if (tx.method === UNSHIELDED_METHOD) {
            return translations.bubble.activityUnshielded
          }
          if (tx.method === PRIVATE_SENT_METHOD) {
            return translations.bubble.activitySentPrivately
          }
        }
        return (
          tx.method ??
          (tx.txDirection === TxDirection.INCOMING ? "Received" : "Sent")
        )
      }
      return txList
        .map((tx) => {
          if (
            tx.chainId === CELO_CHAIN_ID &&
            tx.tokenAddress.toLowerCase() === CELO_ADDRESS.toLowerCase()
          ) {
            return {
              ...tx,
              tokenAddress: ZERO_ADDRESS,
            }
          }
          return tx
        })
        .filter(
          (tx) =>
            tokens?.getBy({
              chainId: tx.chainId,
              address: tx.tokenAddress,
            }) !== undefined,
        )
        .map((tx) => {
          const token = tokens?.getBy({
            chainId: tx.chainId,
            address: tx.tokenAddress,
          })
          return {
            chainId: tx.chainId,
            symbol: token?.symbol ?? "",
            amount: tx.amount,
            tokenAddress: tx.tokenAddress,
            direction: tx.txDirection,
            timeStamp: new Date(tx.timestamp * 1000),
            label: activityLabel(tx),
            name: token?.name ?? "",
            from: tx.from,
            to: tx.to,
            gas: tx.gas,
            txHash: tx.hash,
            nativeToken: tokens?.getNativeBy({ chainId: tx.chainId }),
            priceNative: prices?.getNativeBy({ chainId: tx.chainId }),
            priceToken: prices?.getBy({
              chainId: tx.chainId,
              address: tx.tokenAddress,
            }),
            incoming: tx.txDirection === TxDirection.INCOMING,
            showChainName: selectedChainId === null,
            isPrivate: BUBBLE_PRIVACY_ENABLED && !!tx.isPrivate,
            isShieldOperation: isShieldOperation(tx.method),
            isPrivateTransfer:
              BUBBLE_PRIVACY_ENABLED &&
              !!tx.isPrivate &&
              getBubbleNetwork(tx.chainId) !== undefined &&
              tx.method !== SHIELDED_METHOD &&
              tx.method !== UNSHIELDED_METHOD,
          }
        })
    },
    [tokens, prices, selectedChainId, translations],
  )

  const normalizedTransactions = useMemo(() => {
    return Array.from(perChain.values())
      .flatMap((transactionsPerChain) =>
        mapTxListToActivityHistoryItemList(transactionsPerChain),
      )
      .sort((a, b) => b.timeStamp.getTime() - a.timeStamp.getTime())
  }, [perChain, mapTxListToActivityHistoryItemList])

  const normalizedTransactionFilteredBySelectedChain = useMemo(() => {
    return normalizedTransactions
      .filter((e) => selectedChainId === null || selectedChainId === e.chainId)
      .splice(0, 50)
  }, [normalizedTransactions, selectedChainId])

  const activeChains = useMemo(() => {
    return [
      null,
      ...AVAILABLE_CHAINS_IDS.filter((chainId) =>
        normalizedTransactions.some((e) => e.chainId === chainId),
      ),
    ]
  }, [normalizedTransactions])

  // Outgoing private transfers, newest first: one-click picks in the share drawer.
  const recentPrivateTxs = useMemo(
    () =>
      normalizedTransactions
        .filter((tx) => tx.isPrivateTransfer && !tx.incoming)
        .map((tx) => ({
          txHash: tx.txHash,
          symbol: tx.symbol,
          amount: tx.amount,
          to: tx.to,
          timeStamp: tx.timeStamp,
        })),
    [normalizedTransactions],
  )

  const openShare = (tab: ShareDrawerTab, txHash?: string) =>
    setShareDrawer({ open: true, tab, txHash })

  return (
    <div className="h-full">
      <div
        className={
          BUBBLE_PRIVACY_ENABLED
            ? "flex flex-wrap items-center gap-2 py-2"
            : "flex py-2"
        }
      >
        <Button
          variant="pill"
          text={
            selectedChainId === null
              ? translations.home.allTokens
              : getChainName(selectedChainId)
          }
          icon={isChainSelectorOpen ? "ArrowUp" : "ArrowDown"}
          onClick={() => setIsChainSelectorOpen(true)}
        />
        {BUBBLE_PRIVACY_ENABLED && (
          <Button
            variant="pill"
            icon="BsShieldCheck"
            text={translations.bubble.share.openShare}
            onClick={() => openShare("share")}
          />
        )}
      </div>

      {isLoading &&
      normalizedTransactionFilteredBySelectedChain.length === 0 ? (
        <div style={{ marginTop: "20%" }}>
          <LoadingSpinner />
        </div>
      ) : normalizedTransactionFilteredBySelectedChain.length > 0 ? (
        <ActivityList
          items={normalizedTransactionFilteredBySelectedChain}
          onExpandItem={onExpandItem}
          renderingAllTokens={selectedChainId == null}
        />
      ) : (
        <div className="flex flex-col items-center justify-center min-h-[300px] gap-4 mt-[5%] filter grayscale">
          <Image src={Slide3} alt="" width={64} height={64} />
          <Text align="center" style="20-600" color="text-tertiary">
            {translations.home.noActivity.title}
          </Text>
          <Text align="center" style="14-400" color="text-tertiary">
            {translations.home.noActivity.description}
          </Text>
        </div>
      )}

      <Drawer
        open={isChainSelectorOpen}
        onClose={() => setIsChainSelectorOpen(false)}
      >
        <Box vertical gap="none">
          {activeChains.map((chainId) => (
            <ChainSelectorSliderRow
              key={chainId ?? 0}
              chainId={chainId}
              onClick={() => onSelectChain(chainId)}
              selected={chainId === selectedChainId}
            />
          ))}
        </Box>
      </Drawer>

      <Drawer open={isOpen} onClose={() => setIsOpen(false)}>
        {item && (
          <SliderItem
            {...item}
            onShare={
              item.isPrivateTransfer
                ? () => {
                    setIsOpen(false)
                    openShare("share", item.txHash)
                  }
                : undefined
            }
          />
        )}
      </Drawer>

      {BUBBLE_PRIVACY_ENABLED && (
        <BubbleShareDrawer
          isOpen={shareDrawer.open}
          onClose={() => setShareDrawer((state) => ({ ...state, open: false }))}
          initialTab={shareDrawer.tab}
          initialTxHash={shareDrawer.txHash}
          recentPrivateTxs={recentPrivateTxs}
        />
      )}
    </div>
  )
}
