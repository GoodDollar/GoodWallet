import type { FixedNumber } from "ethers/utils"
import { type Address, isAddress } from "viem"

import { AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { ETHEREUM_CHAIN_ID } from "@/chain/chain-ids"
import { EVM_FAMILY } from "@/chain/types"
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
import type { EVMProvider } from "./types"
import { getViemClient } from "./viemClients"

const alchemySupportedChainIds = config.alchemyConfig.chainIds as number[]

function isAlchemyRpc(value: string): boolean {
  try {
    return /(^|\.)alchemy(?:api)?\.io$|(^|\.)alchemy\.com$/.test(
      new URL(value).hostname,
    )
  } catch {
    return false
  }
}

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
      try {
        // Prefer standard ERC-20 multicall reads over public/configured fallback RPCs.
        return await multicall.getAmounts(chainId, tokensOfChain, address)
      } catch (multicallError) {
        const rpc = config.rpcUrls[chainId]
        if (
          !alchemySupportedChainIds.includes(chainId) ||
          !rpc ||
          !isAlchemyRpc(rpc)
        ) {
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
        const nativeToken = tokensOfChain.native
        const [alchemyAmounts, nativeBalanceWei] = await Promise.all([
          alchemy.getTokenBalances(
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
        for (const [tokenAddress, amountWei] of alchemyAmounts) {
          const token = tokensOfChain.get(tokenAddress)
          if (token) {
            amountsForChain.set(
              tokenAddress,
              parseAmountBytes(amountWei, token.decimals),
            )
          }
        }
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
