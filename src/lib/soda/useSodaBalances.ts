"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import useSWR, { mutate as globalMutate } from "swr"

import { useSessionContext } from "@/login"

import { readSodaBalances, type SodaTokenBalance } from "./balances"
import { getSodaClient, type SodaClient } from "./client"
import {
  CELO_MAINNET_CHAIN_ID,
  findBubbleToken,
  getBubbleNetwork,
} from "./config"
import { getBubbleKeysVersion, subscribeBubbleKeys } from "./keyStore"
import { unlockBubbleClient } from "./unlock"

export type { SodaTokenBalance }

/**
 * SWR's default comparer (dequal/lite) treats any two Maps as equal, so a refreshed balance Map was dropped and
 * the cached one kept. Compare the entries instead.
 */
export const sameSodaBalances = (
  a?: Map<string, SodaTokenBalance>,
  b?: Map<string, SodaTokenBalance>,
) => {
  if (a === b) return true
  if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size)
    return false
  for (const [key, x] of a) {
    const y = b.get(key)
    if (
      !y ||
      x.token !== y.token ||
      x.publicBalance !== y.publicBalance ||
      x.privateBalance !== y.privateBalance ||
      x.privateBalanceError !== y.privateBalanceError
    )
      return false
  }
  return true
}

const SWR_KEY = "sodaBalances"

/** Re-renders when a Bubble key is stored or forgotten (onboarding, logout). */
export const useBubbleKeysVersion = () =>
  useSyncExternalStore(subscribeBubbleKeys, getBubbleKeysVersion, () => 0)

const notOnboarded = () => false

/**
 * Whether `client`'s account has its Bubble key, read live from the key store.
 *
 * It must be a store subscription, not `client.isOnboarded()` in the render body: the React Compiler
 * (`reactCompiler: true`) memoizes that call on `client` alone, and the client is cached per signer, so the value
 * never changed after the key was stored and "Unlock private" stayed on screen after a successful unlock.
 */
export const useIsBubbleOnboarded = (client: SodaClient | undefined) =>
  useSyncExternalStore(
    subscribeBubbleKeys,
    client ? () => client.isOnboarded() : notOnboarded,
    notOnboarded,
  )

/** The Bubble client for the active GoodWallet EVM signer (undefined when logged out). */
export const useSodaClient = (
  chainId: number = CELO_MAINNET_CHAIN_ID,
): SodaClient | undefined => {
  const { signer } = useSessionContext()
  const evmSigner = signer?.EVM
  return useMemo(
    () =>
      evmSigner && getBubbleNetwork(chainId)
        ? getSodaClient(evmSigner, chainId)
        : undefined,
    [evmSigner, chainId],
  )
}

/**
 * Revalidates every cached Bubble balance (after a shield, unshield or private send). `populateCache: false` keeps
 * the cached balances in place until the refetch lands (and when it fails); without it SWR first writes the
 * `undefined` passed as data into the cache.
 */
export const refreshSodaBalances = () =>
  globalMutate((key) => Array.isArray(key) && key[0] === SWR_KEY, undefined, {
    revalidate: true,
    populateCache: false,
  })

/**
 * Public + decrypted private balances of every Bubble token on `chainId` for the active signer.EVM, keyed by the
 * lower-cased underlying address.
 */
export const useSodaBalances = (
  chainId: number = CELO_MAINNET_CHAIN_ID,
  enabled = true,
) => {
  const client = useSodaClient(chainId)
  const keysVersion = useBubbleKeysVersion()
  const isOnboarded = useIsBubbleOnboarded(client)

  const { data, error, isLoading, isValidating, mutate } = useSWR(
    client && enabled
      ? [SWR_KEY, chainId, client.account, isOnboarded, keysVersion]
      : null,
    // Rejects when every token read fails, so SWR keeps the last good balances and sets `error`.
    () =>
      client ? readSodaBalances(client) : new Map<string, SodaTokenBalance>(),
    {
      refreshInterval: 60_000,
      dedupingInterval: 10_000,
      // No `keepPreviousData`: a new key means another account or key state, whose balances must never show the
      // previous one's decrypted amounts.
      revalidateOnFocus: false,
      compare: sameSodaBalances,
    },
  )

  /** Bubble onboarding through the shared path; rejects on any failure (see `unlockBubbleClient`). */
  const unlock = useCallback(async () => {
    await unlockBubbleClient(client)
    // The key store change re-keys every balance query; refresh the rest without blocking the caller.
    void refreshSodaBalances()
  }, [client])

  return {
    client,
    balances: data,
    isOnboarded,
    isLoading,
    isValidating,
    error: error as Error | undefined,
    unlock,
    refresh: mutate,
  }
}

/** Bubble balance for one wallet token (`{ chainId, address }` of the public ERC-20); undefined if unsupported. */
export const useSodaTokenBalance = (
  tokenId: { chainId: number; address: string } | undefined,
) => {
  const token = findBubbleToken(tokenId?.chainId, tokenId?.address)
  const state = useSodaBalances(
    token?.chainId ?? CELO_MAINNET_CHAIN_ID,
    token !== undefined,
  )
  return {
    ...state,
    token,
    balance: token
      ? state.balances?.get(token.underlying.toLowerCase())
      : undefined,
  }
}
