import { proxy } from "valtio"
import { proxyMap } from "valtio/utils"

import { AVAILABLE_CHAINS_IDS } from "@/chain/chains"
import { getChainProvider } from "@/chain/provider/provider"
import type { Tx } from "@/hooks/useLedger/types"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import type { Addresses } from "@/login"

import {
  loadLocalActivity,
  removeLocalActivity,
  saveLocalActivity,
} from "./localActivity"

const REFRESH_INTERVAL_MS = 1000 * 60 * 10 // 10 minutes
const internalTxs = new Map<number, Tx[]>()
let lastRefreshAllTimestamp = 0
let refreshGeneration = 0

type ActivityHistoryStore = {
  perChain: Map<number, Tx[]>
  isLoading: boolean
  refreshHistory: (
    addresses: Addresses | undefined,
    force?: boolean,
  ) => Promise<void>
  addPropagatingTx: (tx: Tx) => void
  removePropagatingTx: (tx: Tx) => void
}

/**
 * Indexers don't know a transfer was private: keep the private flag (and label, e.g. "Shielded") of `a`'s entries
 * on the `b` entries that replace them.
 */
const keepPrivateContext = (a: Tx[], b: Tx[]) => {
  const privateByHash = new Map(
    a.filter((tx) => tx.isPrivate).map((tx) => [tx.hash.toLowerCase(), tx]),
  )
  if (!privateByHash.size) return b
  return b.map((tx) => {
    const local = privateByHash.get(tx.hash.toLowerCase())
    return local && !tx.isPrivate
      ? { ...tx, isPrivate: true, method: local.method ?? tx.method }
      : tx
  })
}

const combineTxs = (a: Tx[], b: Tx[]) => {
  const filteredA = a.filter(
    (tx) => !b.some((bTx) => bTx.hash.toLowerCase() === tx.hash.toLowerCase()),
  )
  const combined = filteredA.concat(
    BUBBLE_PRIVACY_ENABLED ? keepPrivateContext(a, b) : b,
  )
  return combined.sort((tx1, tx2) => tx2.timestamp - tx1.timestamp)
}

const addPropagatingTx = (tx: Tx) => {
  const internalTxsForChain = internalTxs.get(tx.chainId) || []
  const combinedInternalTxsForChain = combineTxs(internalTxsForChain, [tx])
  //If same length, no new internal txs added
  if (internalTxsForChain.length === combinedInternalTxsForChain.length) {
    return
  }
  internalTxs.set(tx.chainId, combinedInternalTxsForChain)
  // The indexer never returns these with their private context (encrypted amounts, shield operations): keep them
  // across reloads and logins. Amounts are redacted in storage (see localActivity.ts).
  if (BUBBLE_PRIVACY_ENABLED && tx.isPrivate) saveLocalActivity(tx)
  const externalTxsForChain =
    activityHistoryStore.perChain.get(tx.chainId) || []
  const combinedTxsForChain = combineTxs(
    combinedInternalTxsForChain,
    externalTxsForChain,
  )
  activityHistoryStore.perChain.set(tx.chainId, combinedTxsForChain)
}

/**
 * Takes back an entry added with `addPropagatingTx` whose transaction turned out not to have happened: it was
 * replaced by another transaction, reverted, or (a private transfer) moved nothing. Pass the entry that was added;
 * it is matched by chain and hash, and also removed from this device's stored private activity.
 */
const removePropagatingTx = (tx: Tx) => {
  const isOther = (other: Tx) =>
    other.hash.toLowerCase() !== tx.hash.toLowerCase()
  const internalTxsForChain = internalTxs.get(tx.chainId)
  if (internalTxsForChain) {
    internalTxs.set(tx.chainId, internalTxsForChain.filter(isOther))
  }
  if (BUBBLE_PRIVACY_ENABLED && tx.isPrivate) removeLocalActivity(tx)
  const txsForChain = activityHistoryStore.perChain.get(tx.chainId)
  if (txsForChain?.some((other) => !isOther(other))) {
    activityHistoryStore.perChain.set(tx.chainId, txsForChain.filter(isOther))
  }
}

const refreshHistory = async (
  addresses: Addresses | undefined,
  force = false,
) => {
  const now = Date.now()
  if (
    !addresses ||
    (!force && now - lastRefreshAllTimestamp < REFRESH_INTERVAL_MS)
  ) {
    return
  }

  lastRefreshAllTimestamp = now
  const generation = ++refreshGeneration
  activityHistoryStore.isLoading = true

  try {
    await refreshAllChains(addresses, generation)
  } catch (error) {
    console.error(error)
  } finally {
    if (generation === refreshGeneration) {
      activityHistoryStore.isLoading = false
    }
  }
}

const refreshAllChains = async (addresses: Addresses, generation: number) => {
  const promises = AVAILABLE_CHAINS_IDS.map((chainId) =>
    refreshHistorySingleChain(addresses, chainId, generation),
  )
  await Promise.allSettled(promises)
}

const refreshHistorySingleChain = async (
  addresses: Addresses,
  chainId: number,
  generation: number,
) => {
  const provider = getChainProvider(chainId)
  const address = addresses.get(provider.family)
  if (!address) {
    throw new Error(`Address not found for provider: ${provider.family}`)
  }
  const externalTxsForChain = await provider.getTransactions(chainId, address)
  if (generation !== refreshGeneration) {
    return
  }

  // With Bubble privacy on, entries persisted by earlier sessions (private sends, shield / unshield) come back on
  // reload. They are read per account on every refresh rather than cached in `internalTxs`, so switching accounts
  // never mixes histories. This page's own entries win over them: only those still carry their amount.
  const internalTxsForChain = BUBBLE_PRIVACY_ENABLED
    ? combineTxs(
        loadLocalActivity(chainId, address),
        internalTxs.get(chainId) || [],
      )
    : internalTxs.get(chainId) || []

  const combinedTxsForChain = combineTxs(
    internalTxsForChain,
    externalTxsForChain,
  )
  activityHistoryStore.perChain.set(chainId, combinedTxsForChain)
}

export const activityHistoryStore = proxy<ActivityHistoryStore>({
  perChain: proxyMap(),
  isLoading: false,
  refreshHistory: refreshHistory,
  addPropagatingTx: addPropagatingTx,
  removePropagatingTx: removePropagatingTx,
})

/**
 * Forgets the history of the current account (logout, account switch) so none of its rows show for the next one.
 * Refreshes still in flight for it are discarded, and the next refresh runs without waiting for the throttle.
 */
export const resetActivityHistory = () => {
  refreshGeneration++
  lastRefreshAllTimestamp = 0
  internalTxs.clear()
  activityHistoryStore.perChain.clear()
  activityHistoryStore.isLoading = false
}
