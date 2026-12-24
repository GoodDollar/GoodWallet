import { type AbstractProvider, BrowserProvider } from "ethers/providers"

import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import { requestWalletRpc } from "@/chain/provider/EVM/viemClients"

// ethers' BrowserProvider copies only the top-level EIP-1193 code/data.
// viem wraps RPC errors in causes; preserve the actual revert payload.
async function requestEthersRpc(
  chainId: number,
  request: Parameters<typeof requestWalletRpc>[1],
) {
  try {
    return await requestWalletRpc(chainId, request)
  } catch (error) {
    const seen = new Set<unknown>()
    let cause: unknown = error
    while (cause && typeof cause === "object" && !seen.has(cause)) {
      seen.add(cause)
      const rpc = cause as {
        code?: number
        data?: unknown
        message?: string
        cause?: unknown
      }
      if (typeof rpc.code === "number" && rpc.data !== undefined) {
        throw Object.assign(new Error(rpc.message ?? "RPC error"), {
          code: rpc.code,
          data: rpc.data,
        })
      }
      cause = rpc.cause
    }
    throw error
  }
}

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
    { request: (request) => requestEthersRpc(chainId, request) },
    chainId,
    { staticNetwork: true, polling: true },
  )
  cache.set(chainId, provider)
  return provider
}
