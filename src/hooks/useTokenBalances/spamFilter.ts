import {
  BITCOIN_TESTNET_CHAIN_ID,
  CELO_CHAIN_ID,
  DOGE_TESTNET_CHAIN_ID,
  ETHEREUM_CHAIN_ID,
  FUSE_CHAIN_ID,
  HOODI_CHAIN_ID,
  SEPOLIA_CHAIN_ID,
  SOLANA_DEVNET_CHAIN_ID,
  XDC_CHAIN_ID,
  XRP_TESTNET_CHAIN_ID,
} from "@/chain/chain-ids"
import { AVAILABLE_CHAINS } from "@/chain/chains"
import { isNativeToken } from "@/ethers-utils"
import type { TokenBalance, TokenIdentifier, TokenInfo } from "@/tokens/types"

export const MIN_VISIBLE_USD_VALUE = 0.01
export const MIN_UNPRICED_VOLUME_USD_24H = 10_000

const TESTNET_CHAIN_IDS = new Set<number>([
  SEPOLIA_CHAIN_ID,
  HOODI_CHAIN_ID,
  BITCOIN_TESTNET_CHAIN_ID,
  DOGE_TESTNET_CHAIN_ID,
  SOLANA_DEVNET_CHAIN_ID,
  XRP_TESTNET_CHAIN_ID,
])

const SPAM_URL_PATTERN = /(https?:\/\/|www\.|t\.me\/|discord\.gg\/)/i
const SPAM_PHRASE_PATTERN =
  /\b(claim\s*(at|now|free|here|your)|free\s*claim|airdrop\s*(at|claim)|redeem\s*at|reward\s*at|visit\s+\S+\.\S+)\b/i
const SPAM_DOMAIN_PATTERN =
  /(^|[\s([{"'<,;:])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(com|net|org|xyz|site|info|vip|top|club|click|claim|cc|gg|live|online|app|link|me|ly|io)(?:[/\s)\]}"'.,;:!?]|$)/i

const GOODDOLLAR_ADDRESSES_BY_CHAIN = new Map<number, ReadonlySet<string>>([
  [ETHEREUM_CHAIN_ID, new Set(["0x67c5870b4a41d4ebef24d2456547a03f1f3e094b"])],
  [
    FUSE_CHAIN_ID,
    new Set([
      "0x495d133b938596c9984d462f007b676bdc57ecec",
      "0x79beecc4b165ccf547662cb4f7c0e83b3796e5b3",
    ]),
  ],
  [
    CELO_CHAIN_ID,
    new Set([
      "0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a",
      "0xfa51efdc0910ccda91732e6806912fa12e2fd475",
    ]),
  ],
  [
    XDC_CHAIN_ID,
    new Set([
      "0xec2136843a983885aebf2feb3931f73a8ebee50c",
      "0xa13625a72aef90645cfce34e25c114629d7855e7",
    ]),
  ],
])

export function isSpamTokenText(text: string): boolean {
  const normalized = text.trim()
  if (!normalized) return false
  return (
    SPAM_URL_PATTERN.test(normalized) ||
    SPAM_PHRASE_PATTERN.test(normalized) ||
    SPAM_DOMAIN_PATTERN.test(normalized)
  )
}

export function isExemptFromSpamAndDustFilter(
  token: TokenIdentifier & TokenInfo,
  isNative: boolean,
): boolean {
  if (isNative || isNativeToken(token.address)) return true
  if (
    GOODDOLLAR_ADDRESSES_BY_CHAIN.get(token.chainId)?.has(
      token.address.toLowerCase(),
    )
  ) {
    return true
  }
  if (
    TESTNET_CHAIN_IDS.has(token.chainId) ||
    AVAILABLE_CHAINS.get(token.chainId)?.testnet
  ) {
    return true
  }
  return false
}

export function isSpamOrDustToken(
  token: TokenIdentifier & TokenInfo,
  balance: TokenBalance,
  isNative: boolean,
): boolean {
  if (isExemptFromSpamAndDustFilter(token, isNative)) {
    return false
  }

  if (isSpamTokenText(token.symbol) || isSpamTokenText(token.name)) {
    return true
  }

  if (balance.hasValue) {
    const usdValue = Number(balance.usdValue)
    return !Number.isFinite(usdValue) || usdValue < MIN_VISIBLE_USD_VALUE
  }

  if (
    typeof token.volumeUSD24H === "number" &&
    Number.isFinite(token.volumeUSD24H)
  ) {
    return token.volumeUSD24H < MIN_UNPRICED_VOLUME_USD_24H
  }

  return false
}
