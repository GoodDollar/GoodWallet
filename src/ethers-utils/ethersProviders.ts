import { type AbstractProvider, BrowserProvider } from "ethers/providers"

import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import { requestWalletRpc } from "@/chain/provider/EVM/viemClients"

const cache: Map<number, AbstractProvider> = new Map()

/**
 * Compatibility provider for existing ethers contracts/signing flows.
 * All standard reads share the same viem fallback transport as native viem
 * clients. Broadcasts and node-local methods remain on the primary RPC.
 */
export const getEthersProvider = (chainId: number): AbstractProvider => {
  const cachedElement = cache.get(chainId)
  if (cachedElement) return cachedElement
  if (!AVAILABLE_EVM_CHAINS.has(chainId)) {
    throw new Error(`Chain ID '${chainId}' is not supported`)
  }

  const provider = new BrowserProvider(
    { request: (request) => requestWalletRpc(chainId, request) },
    chainId,
    { staticNetwork: true, polling: true },
  )
  cache.set(chainId, provider)
  return provider
}
