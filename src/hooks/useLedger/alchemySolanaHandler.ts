"use server"

import { SOLANA_CHAIN_ID, SOLANA_DEVNET_CHAIN_ID } from "@/chain/chain-ids"
import {
  SOLANA_DEVNET_FAMILY,
  SOLANA_FAMILY,
  type SUPPORTED_FAMILIES,
} from "@/chain/provider/Solana/types"
import { rpcConfig } from "@/configServerless"

import { fetchSolanaTransactionsFromRpc } from "./solanaHistoryParser"
import type { Tx } from "./types"

const getChainId = (family: SUPPORTED_FAMILIES): number => {
  switch (family) {
    case SOLANA_FAMILY:
      return SOLANA_CHAIN_ID
    case SOLANA_DEVNET_FAMILY:
      return SOLANA_DEVNET_CHAIN_ID
  }
}

export const getAllSolanaTransactions = async (
  address: string,
  family: SUPPORTED_FAMILIES,
): Promise<Tx[]> => {
  try {
    const chainId = getChainId(family)
    const rpc = rpcConfig[chainId]
    if (!rpc) {
      throw new Error(`RPC config missing for Solana chain ID: ${chainId}`)
    }
    return (
      (await fetchSolanaTransactionsFromRpc(rpc.url, chainId, address)) ?? []
    )
  } catch (error) {
    console.error("Failed to fetch Solana transactions:", error)
    return []
  }
}
