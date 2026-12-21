"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import useSWR, { mutate as globalMutate } from "swr"

import { useSessionContext } from "@/login"

import { getSodaClient, type SodaClient } from "./client"
import {
  type BubbleToken,
  CELO_MAINNET_CHAIN_ID,
  findBubbleToken,
  getBubbleNetwork,
} from "./config"
import { getBubbleKeysVersion, subscribeBubbleKeys } from "./keyStore"
import { unlockBubbleClient } from "./unlock"

export type SodaTokenBalance = {
  token: BubbleToken
  /** Public ERC-20 balance, in underlying units. */
  publicBalance: bigint
  /** Decrypted private balance in underlying units; `null` when not onboarded or not decryptable right now. */
  privateBalance: bigint | null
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

/** Revalidates every cached Bubble balance (after a shield, unshield or private send). */
export const refreshSodaBalances = () =>
  globalMutate((key) => Array.isArray(key) && key[0] === SWR_KEY, undefined, {
    revalidate: true,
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
    async () => {
      if (!client) return new Map<string, SodaTokenBalance>()
      const results = await Promise.allSettled(
        client.network.tokens.map(async (token) => {
          const [publicBalance, privateBalance] = await Promise.all([
            client.readPublicBalance(token),
            client.readPrivateBalance(token).catch((e) => {
              console.warn(
                `Bubble: could not decrypt ${token.confidentialSymbol}`,
                e,
              )
              return null
            }),
          ])
          return { token, publicBalance, privateBalance }
        }),
      )
      const balances = new Map<string, SodaTokenBalance>()
      for (const result of results) {
        if (result.status === "fulfilled") {
          balances.set(
            result.value.token.underlying.toLowerCase(),
            result.value,
          )
        }
      }
      return balances
    },
    {
      refreshInterval: 60_000,
      dedupingInterval: 10_000,
      keepPreviousData: true,
      revalidateOnFocus: false,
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
