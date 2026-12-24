import { createViemFallbackClient } from "@goodwidget/core/viemFallbackClient"
import {
  createPublicClient,
  custom,
  http,
  type PublicClient,
  type Transport,
} from "viem"

import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"

import { getWalletRpcUrls } from "./rpcConfiguration"

type WalletRpcRequest = {
  method: string
  params?: readonly unknown[] | Record<string, unknown>
}
type RpcRequest = (request: WalletRpcRequest) => Promise<unknown>

const clients = new Map<string, PublicClient>()
const fallbackClients = new Map<number, Promise<RpcRequest>>()
const pinnedClients = new Map<string, PublicClient>()

function getChain(chainId: number) {
  const chain = AVAILABLE_EVM_CHAINS.get(chainId)
  if (!chain) throw new Error(`Chain ID '${chainId}' is not supported`)
  return chain
}

function getFallbackRequest(chainId: number): Promise<RpcRequest> {
  const existing = fallbackClients.get(chainId)
  if (existing) return existing

  const chain = getChain(chainId)
  const urls = getWalletRpcUrls(chainId)
  const catalog = [{ chainId, rpcs: urls }]

  // The shared helper also supports live Chainlist discovery. For a wallet
  // we deliberately restrict it to vetted/configured endpoints, so account
  // reads are not sent to arbitrary newly-listed RPCs. Seed its ephemeral
  // cache with this local catalog; even a refresh uses that catalog only.
  // Replace the chain's advertised default URLs as the helper appends them.
  // No browser storage, discovery service, or perpetual health polling.
  const helper = createViemFallbackClient(
    {
      get: () => ({ rpcs: catalog, fetchedAt: new Date().toISOString() }),
    },
    {
      chainIds: [chainId],
      rank: false,
      fetch: async () => Response.json([{ chainId, rpc: urls }]),
    },
  )
  const pending = helper
    .createPublicClient({
      chain: {
        // The helper and wallet may depend on different viem versions. Its
        // client is used only for raw requests, not chain-specific actions.
        id: chain.id,
        name: chain.name,
        nativeCurrency: chain.nativeCurrency,
        rpcUrls: { default: { http: urls } },
      },
      fallbackRpcs: urls,
    })
    .then((client) => client.request as RpcRequest)
    .catch((error) => {
      fallbackClients.delete(chainId)
      throw error
    })
  fallbackClients.set(chainId, pending)
  return pending
}

// Only idempotent reads can cross RPC providers. Filter/subscription methods
// depend on node-local state; writes (including a signed raw transaction) must
// not be retried automatically on an ambiguous response.
const READ_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getProof",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getTransactionByBlockHashAndIndex",
  "eth_getTransactionByBlockNumberAndIndex",
  "eth_getLogs",
  "eth_getBlockReceipts",
])

export function requestWalletRpc(
  chainId: number,
  request: WalletRpcRequest,
): Promise<unknown> {
  const primary = getWalletRpcUrls(chainId)[0]
  // Both latest and pending nonce reads are used jointly by prepareTx.
  // Keep both on the broadcast node to avoid inconsistent replacement decisions.
  if (
    READ_METHODS.has(request.method) &&
    new URL(primary).protocol !== "http:"
  ) {
    return getFallbackRequest(chainId).then((send) => send(request))
  }
  const isNonceRead = request.method === "eth_getTransactionCount"
  const pinnedKey = `${chainId}:${isNonceRead ? "nonce" : "other"}`
  let pinned = pinnedClients.get(pinnedKey)
  if (!pinned) {
    pinned = createPublicClient({
      chain: getChain(chainId),
      // A nonce read is safe to retry once on the same node. Never reuse
      // this transport for writes or node-local filters.
      transport: http(primary, { retryCount: isNonceRead ? 1 : 0 }),
    })
    pinnedClients.set(pinnedKey, pinned)
  }
  return (pinned.request as RpcRequest)(request)
}

export function walletRpcTransport(chainId: number): Transport {
  // Keep the wallet's public/client API synchronous; resolve the shared async
  // helper on its first request. Do not stack retries on its own fallback.
  return custom(
    { request: (request) => requestWalletRpc(chainId, request) },
    { key: "goodwallet-rpc", name: "GoodWallet RPC", retryCount: 0 },
  )
}

export function getViemClient(chainId: number, rpcUrl?: string): PublicClient {
  const cacheKey = `${chainId}-${rpcUrl ?? "default"}`
  const cached = clients.get(cacheKey)
  if (cached) return cached
  const chain = getChain(chainId)
  const client = createPublicClient({
    chain,
    // Explicit caller override remains pinned, e.g. a route that deliberately
    // requests a particular RPC. Default calls use the shared fallback.
    transport: rpcUrl
      ? http(rpcUrl, { retryCount: 0 })
      : walletRpcTransport(chainId),
  })
  clients.set(cacheKey, client)
  return client
}

/** Actual execution fee in base units; pending or unavailable receipts have no fee yet. */
export async function getTransactionGasFee([hash, chainId]: [
  string,
  number,
]): Promise<bigint | null> {
  if (!AVAILABLE_EVM_CHAINS.has(chainId)) return null
  try {
    const receipt = await getViemClient(chainId).getTransactionReceipt({
      hash: hash as `0x${string}`,
    })
    return receipt.effectiveGasPrice == null || receipt.gasUsed == null
      ? null
      : receipt.gasUsed * receipt.effectiveGasPrice
  } catch {
    // History remains useful for pending/pruned receipts or temporarily unavailable RPCs.
    return null
  }
}
