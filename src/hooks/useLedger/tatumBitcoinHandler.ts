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

const BACKEND_HISTORY_TIMEOUT_MS = 10_000

const inFlightHistoryRequests = new Map<
  string,
  { generation: number; promise: Promise<Tx[]> }
>()

export const getAllBitcoinTransactions = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<Tx[]> => {
  if (!shouldFetchUtxoHistory(family, address)) {
    return getCachedUtxoHistory(family, address)?.txs ?? []
  }

  const key = `${family}:${address}`
  const requestGeneration = getUtxoCacheGeneration(family, address)
  const existingRequest = inFlightHistoryRequests.get(key)
  if (existingRequest && existingRequest.generation === requestGeneration) {
    return existingRequest.promise
  }

  const isStale = () =>
    getUtxoCacheGeneration(family, address) !== requestGeneration

  const request = (async (): Promise<Tx[]> => {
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
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      BACKEND_HISTORY_TIMEOUT_MS,
    )

    let tatumTxs: unknown
    try {
      const res = await fetch(
        `/api/chains/${family}/addresses/${address}/history`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          signal: controller.signal,
        },
      )

      if (isStale()) {
        return getCachedUtxoHistory(family, address)?.txs ?? []
      }

      if (!res.ok) {
        return getCachedUtxoHistory(family, address)?.txs ?? []
      }

      tatumTxs = await res.json()
    } catch {
      return getCachedUtxoHistory(family, address)?.txs ?? []
    } finally {
      clearTimeout(timeout)
    }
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
  })()

  inFlightHistoryRequests.set(key, {
    generation: requestGeneration,
    promise: request,
  })
  try {
    return await request
  } finally {
    if (inFlightHistoryRequests.get(key)?.promise === request) {
      inFlightHistoryRequests.delete(key)
    }
  }
}
