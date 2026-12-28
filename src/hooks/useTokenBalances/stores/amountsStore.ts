import type { FixedNumber } from "ethers"
import { proxy } from "valtio"
import { proxyMap, subscribeKey } from "valtio/utils"

import { getChainProvider } from "@/chain/provider/provider"
import { getFailedTokenAddresses } from "@/chain/types"
import { sessionState } from "@/login/context/SessionContext/storage"
import type { Addresses } from "@/login/types"
import type { Tokens } from "@/tokens/types"

import type { NormalizedAddressMap } from "../NormalizedAddressMap"
import { focusStore } from "./focusStore"
import { inactivityStore } from "./inactivityStore"
import { tokensStore } from "./tokensStore"

const AMOUNTS_REFRESH_INTERVAL_MS = 1000 * 60 * 3

type AmountsStore = {
  amounts: Map<number, NormalizedAddressMap<string, FixedNumber>>
  isLoading: boolean
  isValidating: boolean
  lastRefreshAllTimestamp: number
  walletRevision: number
}

export const amountsStore = proxy<AmountsStore>({
  amounts: proxyMap(),
  isLoading: true,
  isValidating: false,
  lastRefreshAllTimestamp: 0,
  walletRevision: 0,
})

export type TokensOfChain = NonNullable<ReturnType<Tokens["get"]>>

async function getAmountsForChain(
  tokensOfChain: TokensOfChain,
  addresses: Addresses,
  chainId: number,
): Promise<NormalizedAddressMap<string, FixedNumber>> {
  const provider = getChainProvider(chainId)
  const address = addresses.get(provider.family)
  if (!address) {
    throw new Error(`Address not found for chainId ${chainId}`)
  }
  return provider.getAmounts(chainId, tokensOfChain, address)
}

// Include every supported address family, not just EVM. A snapshot passed
// by a rendered callback may belong to an older session.
function walletKey(addresses: Addresses | undefined): string | undefined {
  return addresses
    ? JSON.stringify(
        [...addresses.entries()].sort(([a], [b]) => a.localeCompare(b)),
      )
    : undefined
}

let activeWallet: string | undefined
const pending = new Map<number, object>()

export const refreshAmounts = async (
  tokens: Tokens | undefined,
  addresses: Addresses | undefined,
  chainId: number | "all",
) => {
  const key = walletKey(addresses)
  if (key !== walletKey(sessionState.addresses)) return

  if (key !== activeWallet || !tokens || !addresses) {
    activeWallet = key
    // Invalidate all previous results, including an A -> B -> A switch.
    pending.clear()
    amountsStore.amounts.clear()
    amountsStore.isLoading = true
    amountsStore.isValidating = false
    amountsStore.lastRefreshAllTimestamp = 0
    amountsStore.walletRevision += 1
  }
  if (!tokens || !addresses) return

  const entries =
    chainId === "all"
      ? [...tokens.entries()]
      : [...tokens.entries()].filter(([id]) => id === chainId)

  const requests = entries.map(([id, tokensOfChain]) => {
    const attempt = {}
    pending.set(id, attempt)
    const isCurrent = () =>
      pending.get(id) === attempt &&
      activeWallet === key &&
      walletKey(sessionState.addresses) === key
    return { id, tokensOfChain, isCurrent }
  })
  amountsStore.isValidating = pending.size > 0
  if (requests.length === 0) {
    if (pending.size === 0) amountsStore.isLoading = false
    return
  }

  await Promise.all(
    requests.map(async ({ id, tokensOfChain, isCurrent }) => {
      try {
        const amounts = await getAmountsForChain(tokensOfChain, addresses, id)
        if (isCurrent()) {
          const failedTokens = getFailedTokenAddresses(amounts)
          const previousAmounts = amountsStore.amounts.get(id)
          if (failedTokens.length > 0 && previousAmounts) {
            for (const tokenAddress of failedTokens) {
              if (amounts.has(tokenAddress)) continue
              const previousBalance = previousAmounts.get(tokenAddress)
              if (previousBalance !== undefined) {
                amounts.set(tokenAddress, previousBalance)
              }
            }
          }
          amountsStore.amounts.set(id, amounts)
        }
      } catch (error) {
        // Keep the last successful balance only for the current wallet.
        if (isCurrent()) console.error(error)
      } finally {
        if (isCurrent()) {
          pending.delete(id)
          amountsStore.isValidating = pending.size > 0
          if (pending.size === 0) amountsStore.isLoading = false
        }
      }
    }),
  )
}
refreshAmounts(tokensStore.tokens, sessionState.addresses, "all")
subscribeKey(tokensStore, "tokens", (tokens) => {
  refreshAmounts(tokens, sessionState.addresses, "all")
})

subscribeKey(
  sessionState,
  "addresses",
  (addresses) => {
    refreshAmounts(tokensStore.tokens, addresses, "all")
  },
  true,
)

setInterval(() => {
  const now = Date.now()

  // Skip if not focused OR inactive
  if (!focusStore.isWalletInFocus || !inactivityStore.isActive) {
    return
  }

  if (
    now - amountsStore.lastRefreshAllTimestamp <
    AMOUNTS_REFRESH_INTERVAL_MS
  ) {
    return
  }
  refreshAmounts(tokensStore.tokens, sessionState.addresses, "all")
  amountsStore.lastRefreshAllTimestamp = now
}, 10_000)
