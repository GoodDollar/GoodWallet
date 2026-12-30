import type { FixedNumber } from "ethers/utils"
import { type Address, isAddress } from "viem"

import { AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { ETHEREUM_CHAIN_ID } from "@/chain/chain-ids"
import { EVM_FAMILY, setFailedTokenAddresses } from "@/chain/types"
import { config } from "@/config"
import {
  getEthersProvider,
  parseAmount,
  parseAmountBytes,
} from "@/ethers-utils"
import type { Tx } from "@/hooks/useLedger/types"
import { NormalizedAddressMap } from "@/hooks/useTokenBalances/NormalizedAddressMap"

import * as alchemy from "../EVM/alchemy"
import * as multicall from "../EVM/multicall"
import { isAlchemyRpcUrl } from "./rpcConfiguration"
import type { EVMProvider } from "./types"
import { getViemClient } from "./viemClients"

const alchemySupportedChainIds = config.alchemyConfig.chainIds as number[]

export const getEVMProvider = (): EVMProvider => {
  return {
    family: EVM_FAMILY,
    getAddressForName: async (name) => {
      try {
        const ethersProvider = getEthersProvider(ETHEREUM_CHAIN_ID)
        return await ethersProvider.resolveName(name)
      } catch (e) {
        console.warn(`Failed to get address for ENS ${name}`, e)
        return null
      }
    },
    getNameForAddress: async (address) => {
      try {
        const ethersProvider = getEthersProvider(ETHEREUM_CHAIN_ID)
        return await ethersProvider.resolveName(address)
      } catch (e) {
        console.warn(`Failed to get Name for Address ${address}`, e)
        return null
      }
    },
    isValidAddress: isAddress,
    getAmounts: async (chainId, tokensOfChain, address) => {
      const rpc = config.rpcUrls[chainId]
      const canUseAlchemyFallback =
        alchemySupportedChainIds.includes(chainId) &&
        Boolean(rpc) &&
        isAlchemyRpcUrl(rpc)
      const nativeToken = tokensOfChain.native

      try {
        // Prefer standard ERC-20 multicall reads over public RPCs first.
        const { balances, failedTokens } =
          await multicall.getAmountsWithFailures(
            chainId,
            tokensOfChain,
            address,
          )

        if (failedTokens.length === 0) {
          return balances
        }

        if (!canUseAlchemyFallback || !rpc) {
          setFailedTokenAddresses(balances, failedTokens)
          return balances
        }

        // Recover only the token reads that failed in multicall.
        const failedSet = new Set(failedTokens.map((t) => t.toLowerCase()))
        const nativeFailed =
          nativeToken !== undefined &&
          failedSet.has(nativeToken.address.toLowerCase())
        const erc20FailedSet = new Set(
          nativeFailed && nativeToken
            ? [...failedSet].filter(
                (addr) => addr !== nativeToken.address.toLowerCase(),
              )
            : failedSet,
        )
        const unresolved = new Set(failedSet)

        const [alchemySettled, nativeSettled] = await Promise.allSettled([
          erc20FailedSet.size > 0
            ? alchemy.getTokenBalancesWithFailures(rpc, address, erc20FailedSet)
            : Promise.resolve(undefined),
          nativeFailed && nativeToken
            ? getViemClient(chainId, rpc).then((client) =>
                client.getBalance({ address: address as Address }),
              )
            : Promise.resolve(undefined),
        ])

        if (
          nativeFailed &&
          nativeToken &&
          nativeSettled.status === "fulfilled" &&
          nativeSettled.value !== undefined
        ) {
          unresolved.delete(nativeToken.address.toLowerCase())
          if (nativeSettled.value > BigInt(0)) {
            balances.set(
              nativeToken.address,
              parseAmount(nativeSettled.value, nativeToken.decimals),
            )
          }
        } else if (nativeFailed && nativeSettled.status === "rejected") {
          captureEvent({
            type: AnalyticsEventTypes.TokenBalanceError,
            chainId,
            reason: "Alchemy partial native balance recovery failed",
          })
        }

        if (
          alchemySettled.status === "fulfilled" &&
          alchemySettled.value !== undefined
        ) {
          const alchemyResult = alchemySettled.value
          // Only clear addresses Alchemy explicitly returned a valid balance for;
          // omitted tokens stay unresolved so prior balances are preserved.
          const alchemyResolvedSet = new Set(
            alchemyResult.resolvedTokens.map((t) => t.toLowerCase()),
          )
          for (const failedAddress of erc20FailedSet) {
            if (alchemyResolvedSet.has(failedAddress)) {
              unresolved.delete(failedAddress)
            }
          }
          for (const [tokenAddress, amountWei] of alchemyResult.balances) {
            const token = tokensOfChain.get(tokenAddress)
            if (token) {
              balances.set(
                tokenAddress,
                parseAmountBytes(amountWei, token.decimals),
              )
            }
          }
        } else if (
          erc20FailedSet.size > 0 &&
          alchemySettled.status === "rejected"
        ) {
          captureEvent({
            type: AnalyticsEventTypes.TokenBalanceError,
            chainId,
            reason: "Alchemy partial balance recovery failed",
          })
        }

        setFailedTokenAddresses(
          balances,
          failedTokens.filter((addr) => unresolved.has(addr.toLowerCase())),
        )
        return balances
      } catch (multicallError) {
        if (!canUseAlchemyFallback || !rpc) {
          throw multicallError
        }

        captureEvent({
          type: AnalyticsEventTypes.TokenBalanceError,
          chainId,
          reason: "Public multicall failed; falling back to Alchemy",
        })

        const amountsForChain = new NormalizedAddressMap<string, FixedNumber>(
          EVM_FAMILY,
        )
        const trackedTokens = new Set(
          [...tokensOfChain.keys()].map((key) => key.toLowerCase()),
        )
        const [alchemySettled, nativeSettled] = await Promise.allSettled([
          alchemy.getTokenBalancesWithFailures(rpc, address, trackedTokens),
          nativeToken
            ? getViemClient(chainId, rpc).then((client) =>
                client.getBalance({ address: address as Address }),
              )
            : Promise.resolve(undefined),
        ])

        if (alchemySettled.status === "rejected") {
          // If the proprietary Alchemy method rejects, try standard multicall
          // against the configured Alchemy RPC before giving up.
          captureEvent({
            type: AnalyticsEventTypes.TokenBalanceError,
            chainId,
            reason:
              "Alchemy token balances failed; falling back to multicall on configured RPC",
          })
          const { balances, failedTokens } =
            await multicall.getAmountsWithFailures(
              chainId,
              tokensOfChain,
              address,
              rpc,
            )
          setFailedTokenAddresses(balances, failedTokens)
          return balances
        }

        const alchemyResult = alchemySettled.value
        const failedTokens = [...alchemyResult.failedTokens]

        if (nativeToken) {
          if (
            nativeSettled.status === "fulfilled" &&
            nativeSettled.value !== undefined
          ) {
            if (nativeSettled.value > BigInt(0)) {
              amountsForChain.set(
                nativeToken.address,
                parseAmount(nativeSettled.value, nativeToken.decimals),
              )
            }
          } else {
            failedTokens.push(nativeToken.address)
            captureEvent({
              type: AnalyticsEventTypes.TokenBalanceError,
              chainId,
              reason: "Alchemy fallback native balance read failed",
            })
          }
        }

        for (const [tokenAddress, amountWei] of alchemyResult.balances) {
          const token = tokensOfChain.get(tokenAddress)
          if (token) {
            amountsForChain.set(
              tokenAddress,
              parseAmountBytes(amountWei, token.decimals),
            )
          }
        }
        setFailedTokenAddresses(amountsForChain, failedTokens)
        return amountsForChain
      }
    },
    // call this from the client, move the switch server side
    getTransactions: async (chainId, address) => {
      try {
        const res = await fetch(
          `/api/chains/EVM/addresses/${address}/history?chainId=${chainId}`,
        )
        if (res.status === 200) {
          const resParsed = (await res.json()) as Tx[]
          return resParsed
        } else {
          return []
        }
      } catch (error) {
        console.error(error)
      }
      return []
    },
  }
}
