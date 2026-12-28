import {
  createViemFallbackClient,
  type ViemFallbackClient,
} from "@goodwidget/core/viemFallbackClient"
import {
  type Account,
  type Address,
  custom,
  http,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem"

import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"

import { getPublicFirstRpcUrls, getWalletRpcUrls } from "./rpcConfiguration"

type WalletRpcRequest = {
  method: string
  params?: readonly unknown[] | Record<string, unknown>
}
type RpcRequest = (request: WalletRpcRequest) => Promise<unknown>

const publicClients = new Map<string, Promise<PublicClient>>()
const helpers = new Map<number, ViemFallbackClient>()

function getChain(chainId: number) {
  const chain = AVAILABLE_EVM_CHAINS.get(chainId)
  if (!chain) throw new Error(`Chain ID '${chainId}' is not supported`)
  return chain
}

function getFallbackHelper(chainId: number): ViemFallbackClient {
  const existing = helpers.get(chainId)
  if (existing) return existing

  const urls = getWalletRpcUrls(chainId)
  const catalog = [{ chainId, rpcs: urls }]
  // The shared helper also supports live Chainlist discovery. For a wallet
  // we deliberately restrict it to vetted/configured endpoints, so account
  // reads are not sent to arbitrary newly-listed RPCs. Seed its ephemeral
  // cache with this local catalog; even a refresh uses that catalog only.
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
  helpers.set(chainId, helper)
  return helper
}

function getChainWithUrls(chainId: number, urls: string[]) {
  const chain = getChain(chainId)
  return {
    ...chain,
    rpcUrls: {
      ...chain.rpcUrls,
      default: {
        ...chain.rpcUrls.default,
        http: urls,
      },
    },
  }
}

function pinnedRpcTransport(chainId: number, primary: string): Transport {
  const chain = getChainWithUrls(chainId, [primary])
  const nonceTransport = http(primary, { retryCount: 1 })({ chain })
  const requestTransport = http(primary, { retryCount: 0 })({ chain })

  return custom(
    {
      request: ({ method, params }) => {
        const transport =
          method === "eth_getTransactionCount"
            ? nonceTransport
            : requestTransport
        return transport.request({ method, params })
      },
    },
    {
      key: "goodwallet-pinned-rpc",
      name: "GoodWallet Pinned RPC",
      retryCount: 0,
    },
  )
}

const overrideHelper = createViemFallbackClient(
  { get: () => null },
  {
    rank: false,
    fetch: async () => Response.json([]),
  },
)

export function getViemClient(
  chainId: number,
  rpcUrl?: string,
): Promise<PublicClient> {
  const cacheKey = `${chainId}-${rpcUrl ?? "default"}`
  const cached = publicClients.get(cacheKey)
  if (cached) return cached

  const urls = rpcUrl ? [rpcUrl] : getWalletRpcUrls(chainId)
  const primary = urls[0]
  const helper = rpcUrl ? overrideHelper : getFallbackHelper(chainId)
  const pinnedHttp =
    rpcUrl ?? (new URL(primary).protocol === "http:" ? primary : undefined)

  const pending = helper
    .createPublicClient({
      chain: getChainWithUrls(chainId, urls),
      // Explicit caller override or plain HTTP dev primary stays pinned.
      ...(pinnedHttp
        ? { transport: pinnedRpcTransport(chainId, pinnedHttp) }
        : { fallbackRpcs: urls }),
    })
    .catch((error) => {
      publicClients.delete(cacheKey)
      throw error
    })

  publicClients.set(cacheKey, pending)
  return pending
}

export function getPublicFirstViemClient(
  chainId: number,
): Promise<PublicClient> {
  const urls = getPublicFirstRpcUrls(chainId)
  const cacheKey = `public-first:${chainId}:${urls.join(",")}`
  const cached = publicClients.get(cacheKey)
  if (cached) return cached

  const primary = urls[0]
  const isPlainHttp = new URL(primary).protocol === "http:"
  const catalog = [{ chainId, rpcs: urls }]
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
      chain: getChainWithUrls(chainId, urls),
      ...(isPlainHttp
        ? { transport: pinnedRpcTransport(chainId, primary) }
        : { fallbackRpcs: urls }),
    })
    .catch((error) => {
      publicClients.delete(cacheKey)
      throw error
    })

  publicClients.set(cacheKey, pending)
  return pending
}

export async function getViemWalletClient({
  account,
  chainId,
}: {
  account: Account | Address
  chainId: number
}): Promise<WalletClient> {
  const urls = getWalletRpcUrls(chainId)
  const primary = urls[0]
  const helper = getFallbackHelper(chainId)
  const isPlainHttp = new URL(primary).protocol === "http:"

  return helper.createWalletClient({
    account,
    chain: getChainWithUrls(chainId, urls),
    ...(isPlainHttp
      ? { transport: pinnedRpcTransport(chainId, primary) }
      : { fallbackRpcs: urls }),
  })
}

export async function requestWalletRpc(
  chainId: number,
  request: WalletRpcRequest,
): Promise<unknown> {
  const client = await getViemClient(chainId)
  return (client.request as RpcRequest)(request)
}

/** Actual execution fee in base units; pending or unavailable receipts have no fee yet. */
export async function getTransactionGasFee([hash, chainId]: [
  string,
  number,
]): Promise<bigint | null> {
  if (!AVAILABLE_EVM_CHAINS.has(chainId)) return null
  try {
    const client = await getViemClient(chainId)
    const receipt = await client.getTransactionReceipt({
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
