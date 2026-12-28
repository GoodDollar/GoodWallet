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
        const unresolved = new Set(failedSet)

        try {
          const [alchemyResult, nativeBalanceWei] = await Promise.all([
            alchemy.getTokenBalancesWithFailures(rpc, address, failedSet),
            nativeFailed && nativeToken
              ? getViemClient(chainId, rpc).then((client) =>
                  client.getBalance({ address: address as Address }),
                )
              : Promise.resolve(undefined),
          ])
          if (nativeFailed && nativeToken && nativeBalanceWei !== undefined) {
            unresolved.delete(nativeToken.address.toLowerCase())
            if (nativeBalanceWei > BigInt(0)) {
              balances.set(
                nativeToken.address,
                parseAmount(nativeBalanceWei, nativeToken.decimals),
              )
            }
          }
          const alchemyFailedSet = new Set(
            alchemyResult.failedTokens.map((t) => t.toLowerCase()),
          )
          for (const failedAddress of failedSet) {
            if (nativeToken?.address.toLowerCase() === failedAddress) continue
            if (!alchemyFailedSet.has(failedAddress)) {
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
        } catch {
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
        const [alchemyResult, nativeBalanceWei] = await Promise.all([
          alchemy.getTokenBalancesWithFailures(
            rpc,
            address,
            new Set([...tokensOfChain.keys()].map((key) => key.toLowerCase())),
          ),
          nativeToken
            ? getViemClient(chainId, rpc).then((client) =>
                client.getBalance({ address: address as Address }),
              )
            : Promise.resolve(BigInt(0)),
        ])
        if (nativeToken && nativeBalanceWei > BigInt(0)) {
          amountsForChain.set(
            nativeToken.address,
            parseAmount(nativeBalanceWei, nativeToken.decimals),
          )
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
        setFailedTokenAddresses(amountsForChain, alchemyResult.failedTokens)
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
