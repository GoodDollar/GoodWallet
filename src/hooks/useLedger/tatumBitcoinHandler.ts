import {
  fetchAndCacheUtxoBalance,
  getCachedUtxoBalance,
  getCachedUtxoHistory,
  getUtxoBalanceValue,
  getUtxoCacheGeneration,
  setCachedUtxoHistory,
  shouldFetchUtxoBalance,
  shouldFetchUtxoHistory,
} from "@/chain/provider/Bitcoin/balanceCache"
import {
  fetchPublicUtxoHistory,
  normalizeUtxoTxToTx,
} from "@/chain/provider/Bitcoin/publicApi"
import type { SUPPORTED_UTXO_FAMILIES } from "@/chain/provider/Bitcoin/types"

import type { Tx } from "./types"

const historyRequestSequences = new Map<string, number>()

export const getAllBitcoinTransactions = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
) => {
  if (!shouldFetchUtxoHistory(family, address)) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  const seqKey = `${family}:${address}`
  const requestSeq = (historyRequestSequences.get(seqKey) ?? 0) + 1
  historyRequestSequences.set(seqKey, requestSeq)
  const isStale = () =>
    getUtxoCacheGeneration(family, address) !== requestGeneration ||
    historyRequestSequences.get(seqKey) !== requestSeq

  const requestGeneration = getUtxoCacheGeneration(family, address)
  let balanceEntry = getCachedUtxoBalance(family, address)
  if (
    !balanceEntry ||
    (getUtxoBalanceValue(balanceEntry) <= 0 &&
      shouldFetchUtxoBalance(family, address))
  ) {
    balanceEntry = await fetchAndCacheUtxoBalance(family, address)
  }

  if (isStale()) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  if (balanceEntry && balanceEntry.incoming <= 0) {
    setCachedUtxoHistory(family, address, [], Date.now(), balanceEntry)
    return []
  }

  const publicTxs = await fetchPublicUtxoHistory(family, address)
  if (isStale()) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  if (publicTxs !== undefined) {
    setCachedUtxoHistory(family, address, publicTxs, Date.now(), balanceEntry)
    return publicTxs
  }

  // Backend fallback: Tatum history (20 credits)
  const txs: Tx[] = []

  const res = await fetch(
    `/api/chains/${family}/addresses/${address}/history`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
    },
  )

  if (isStale()) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  if (!res.ok) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  const tatumTxs = await res.json()
  if (isStale()) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  if (!Array.isArray(tatumTxs)) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }
  for (const tatumTx of tatumTxs) {
    const normalized = normalizeUtxoTxToTx(
      {
        hash: tatumTx.hash,
        timestamp: tatumTx.time,
        inputs: tatumTx.inputs.map(
          (input: { coin: { address: string | null; value: number } }) => ({
            address: input.coin.address,
            value: input.coin.value,
          }),
        ),
        outputs: tatumTx.outputs,
      },
      family,
      address,
    )
    if (normalized) {
      txs.push(normalized)
    }
  }
  setCachedUtxoHistory(family, address, txs, Date.now(), balanceEntry)
  return txs
}
