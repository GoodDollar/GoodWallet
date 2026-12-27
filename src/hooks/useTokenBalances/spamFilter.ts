import {
  BITCOIN_TESTNET_CHAIN_ID,
  DOGE_TESTNET_CHAIN_ID,
  HOODI_CHAIN_ID,
  SEPOLIA_CHAIN_ID,
  SOLANA_DEVNET_CHAIN_ID,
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
  /(^|\s)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(com|net|org|xyz|site|info|vip|top|club|click|claim|cc|gg|live|online|app|link|me|ly|io)(?:\/|\s|$)/i

const GOODDOLLAR_SYMBOLS = new Set(["G$", "G$ Dev"])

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
  if (GOODDOLLAR_SYMBOLS.has(token.symbol)) return true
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

  return (token.volumeUSD24H ?? 0) < MIN_UNPRICED_VOLUME_USD_24H
}
