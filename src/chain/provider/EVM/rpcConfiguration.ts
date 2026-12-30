import {
  BASE_CHAIN_ID,
  BNB_CHAIN_ID,
  CELO_CHAIN_ID,
  ETHEREUM_CHAIN_ID,
  FUSE_CHAIN_ID,
  HOODI_CHAIN_ID,
  OPTIMISM_CHAIN_ID,
  POLYGON_CHAIN_ID,
  SEPOLIA_CHAIN_ID,
  XDC_CHAIN_ID,
} from "@/chain/chain-ids"
import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import { rpcUrls } from "@/ethers-utils/config"

// Checked with browser-origin CORS, chain ID, block number, native balance and
// Multicall3 on each supported EVM chain. See docs/rpc-fallbacks.md.
export const DEFAULT_EVM_RPC_FALLBACKS: Readonly<
  Record<number, readonly string[]>
> = {
  [ETHEREUM_CHAIN_ID]: [
    "https://ethereum-rpc.publicnode.com",
    "https://eth.drpc.org",
  ],
  [OPTIMISM_CHAIN_ID]: [
    "https://mainnet.optimism.io",
    "https://optimism-rpc.publicnode.com",
    "https://optimism.drpc.org",
  ],
  [XDC_CHAIN_ID]: [
    "https://xdc.public-rpc.com",
    "https://rpc.xinfin.network",
    "https://50.rpc.thirdweb.com",
  ],
  [BNB_CHAIN_ID]: [
    "https://56.rpc.thirdweb.com",
    "https://bsc-rpc.publicnode.com",
  ],
  [FUSE_CHAIN_ID]: [
    "https://122.rpc.thirdweb.com",
    "https://fuse.liquify.com",
    "https://fuse.drpc.org",
  ],
  [POLYGON_CHAIN_ID]: [
    "https://polygon.drpc.org",
    "https://polygon-bor-rpc.publicnode.com",
    "https://137.rpc.thirdweb.com",
  ],
  [BASE_CHAIN_ID]: [
    "https://mainnet.base.org",
    "https://base-rpc.publicnode.com",
    "https://base.drpc.org",
  ],
  [CELO_CHAIN_ID]: [
    "https://forno.celo.org",
    "https://celo.drpc.org",
    "https://42220.rpc.thirdweb.com",
  ],
  [SEPOLIA_CHAIN_ID]: [
    "https://11155111.rpc.thirdweb.com",
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.drpc.org",
  ],
  [HOODI_CHAIN_ID]: [
    "https://rpc.hoodi.ethpandaops.io",
    "https://hoodi.rpc.sentio.xyz",
  ],
}

function httpsRpcUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return
  const candidate = value.trim()
  if (candidate.includes("${")) return
  try {
    const url = new URL(candidate)
    // The shared helper supports HTTPS only. Do not accept credentials embedded
    // in the authority, templates, or URLs with browser fragments.
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash
    ) {
      // Core's transport allowlist tests the literal lowercase HTTPS prefix.
      return candidate.replace(/^https:/i, "https:")
    }
  } catch {
    // Ignore invalid entries rather than making every chain unusable.
  }
}

export function parseRpcFallbackOverrides(
  value: string | undefined,
): Record<number, string[]> {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {}
    const result: Record<number, string[]> = {}
    for (const [key, urls] of Object.entries(parsed)) {
      if (
        !Object.hasOwn(DEFAULT_EVM_RPC_FALLBACKS, key) ||
        !Array.isArray(urls)
      )
        continue
      const normalized = urls
        .map(httpsRpcUrl)
        .filter((url): url is string => url !== undefined)
      // An empty or invalid override cannot accidentally remove all fallbacks.
      if (normalized.length) result[Number(key)] = [...new Set(normalized)]
    }
    return result
  } catch {
    return {}
  }
}

// Next inlines NEXT_PUBLIC_* references at build time (not dynamic env lookups).
const overrides = parseRpcFallbackOverrides(
  process.env.NEXT_PUBLIC_EVM_RPC_FALLBACKS,
)

export function resolveRpcUrls(
  chainId: number,
  primary: string | undefined,
  configuredFallbacks: Record<number, string[]> = overrides,
): string[] {
  const chain = AVAILABLE_EVM_CHAINS.get(chainId)
  if (!chain) throw new Error(`Chain ID '${chainId}' is not supported`)
  const explicitPrimary = primary?.trim()
  // Preserve intentionally configured HTTP development/private RPCs without
  // ever disclosing their accounts to public HTTPS fallbacks. The shared
  // helper only accepts HTTPS; these single-node configurations are pinned.
  if (explicitPrimary && !httpsRpcUrl(explicitPrimary)) {
    try {
      const url = new URL(explicitPrimary)
      if (
        url.protocol === "http:" &&
        !url.username &&
        !url.password &&
        !url.hash &&
        !explicitPrimary.includes("${")
      ) {
        return [explicitPrimary]
      }
    } catch {
      // Report invalid configuration without exposing URL credentials.
    }
    throw new Error(`Invalid primary RPC configured for chain ${chainId}`)
  }
  const defaults =
    DEFAULT_EVM_RPC_FALLBACKS[chainId] ?? chain.rpcUrls.default.http
  const candidates = [
    explicitPrimary || defaults[0],
    ...(configuredFallbacks[chainId] ?? defaults),
  ]
    .map(httpsRpcUrl)
    .filter((url): url is string => url !== undefined)
  const urls = [...new Set(candidates)]
  if (!urls.length)
    throw new Error(`No HTTPS RPC configured for chain ${chainId}`)
  return urls
}

export function isAlchemyRpcUrl(value: string): boolean {
  try {
    return /(^|\.)alchemy(?:api)?\.io$|(^|\.)alchemy\.com$/.test(
      new URL(value).hostname,
    )
  } catch {
    return false
  }
}

export function getWalletRpcUrls(chainId: number): string[] {
  return resolveRpcUrls(chainId, rpcUrls[String(chainId)])
}

export function getPublicFirstRpcUrls(chainId: number): string[] {
  const urls = getWalletRpcUrls(chainId)
  const nonAlchemy = urls.filter((url) => !isAlchemyRpcUrl(url))
  return nonAlchemy.length ? nonAlchemy : urls
}
