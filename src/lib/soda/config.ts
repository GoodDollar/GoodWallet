/**
 * Soda Labs Bubble (ERC-7984 confidential tokens) network configuration.
 *
 * Celo mainnet wrappers come from Bubble's ConfidentialERC20WrapperFactory
 * (0x0eFaE04db86854eEd788A68c3e2c699a5d5F4fC7) and match app.sodalabs.xyz /
 * soda-mpc/wallet-tokens/tokens-config.json.
 *
 * Everything is gated by `BUBBLE_PRIVACY_ENABLED` (the flag plus a configured proxy, see ./flags) through
 * `getBubbleNetwork` (the single choke point): while it is off it returns `undefined`, so no client is created and no
 * token is treated as Bubble-supported.
 *
 * This module has no React or app-store dependencies.
 */
import { type Address, getAddress } from "viem"

import { BUBBLE_PRIVACY_ENABLED } from "./flags"

export const CELO_MAINNET_CHAIN_ID = 42220

/** Same-origin path that next.config.mjs rewrites to `BUBBLE_CELO_PROXY_URL` (the proxy sends no CORS headers). */
export const BUBBLE_CELO_PROXY_PATH = "/bubble-celo"
/**
 * Key environment id for Celo: the host of `BUBBLE_CELO_PROXY_URL`, exposed by next.config.mjs as
 * `NEXT_PUBLIC_BUBBLE_KEY_ENV`. Bubble is off when it is empty (see ./flags), so the fixed fallback id only keeps this
 * constant well-formed; no key is ever stored under it.
 */
const CELO_KEY_ENVIRONMENT =
  process.env.NEXT_PUBLIC_BUBBLE_KEY_ENV || "bubble-celo"

/** An ERC-7984 confidential wrapper and the public ERC-20 it wraps. */
export type BubbleToken = {
  readonly chainId: number
  /** ERC-7984 wrapper contract. */
  readonly confidential: Address
  readonly confidentialSymbol: string
  readonly confidentialDecimals: number
  /** ERC-20 that `wrap` takes and `unwrap` pays out. */
  readonly underlying: Address
  readonly underlyingSymbol: string
  readonly underlyingDecimals: number
}

export type BubbleNetwork = {
  readonly chainId: number
  readonly chainName: string
  readonly nativeSymbol: string
  readonly explorerUrl: string
  /** Base URL of the Bubble proxy as seen from the browser (`/onboard`, `/encrypt-to-user`). */
  readonly proxyUrl: string
  /**
   * The Bubble environment the AES user key belongs to (the real proxy host). Each environment derives a different
   * key for the same account, so keys are stored per environment.
   */
  readonly keyEnvironment: string
  /** GCACL: the access list whose `permit` / `isPermitted` grant and check read access to an encrypted handle. */
  readonly gcAcl: Address
  readonly tokens: readonly BubbleToken[]
}

const celoToken = (
  confidential: string,
  confidentialSymbol: string,
  underlying: string,
  underlyingSymbol: string,
  decimals: number,
): BubbleToken => ({
  chainId: CELO_MAINNET_CHAIN_ID,
  confidential: getAddress(confidential),
  confidentialSymbol,
  confidentialDecimals: decimals,
  underlying: getAddress(underlying),
  underlyingSymbol,
  underlyingDecimals: decimals,
})

export const CELO_BUBBLE: BubbleNetwork = {
  chainId: CELO_MAINNET_CHAIN_ID,
  chainName: "Celo",
  nativeSymbol: "CELO",
  explorerUrl: "https://celoscan.io",
  proxyUrl: BUBBLE_CELO_PROXY_PATH,
  keyEnvironment: CELO_KEY_ENVIRONMENT,
  gcAcl: getAddress("0x6d367E9D7e160a38dd593D1D41Eb3c9D4f8930a6"),
  tokens: [
    celoToken(
      "0x9b58A8555F347E1815ad1Baebf7F7b45a27d9bc6",
      "cG$",
      "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
      "G$",
      18,
    ),
    celoToken(
      "0xFB14fa884aCfD53add158DE976c75cACD4e416aC",
      "cUSDC",
      "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      "USDC",
      6,
    ),
    celoToken(
      "0x58B42c6eC5F51f36c2AA30551bB46f74Be347aCc",
      "cUSDT",
      "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
      "USD₮",
      6,
    ),
    celoToken(
      "0xda7defC9c197FbB5F0AFa8f02D6d0d43C4D50879",
      "cWETH",
      "0xD221812de1BD094f35587EE8E174B07B6167D9Af",
      "WETH",
      18,
    ),
    celoToken(
      "0x0038DB9c57F73FBFD0b7d92C7F3C448561A5a37d",
      "cWBTC",
      "0x8aC2901Dd8A1F17a1A4768A6bA4C3751e3995B2D",
      "WBTC",
      8,
    ),
  ],
}

const NETWORKS: ReadonlyMap<number, BubbleNetwork> = new Map([
  [CELO_BUBBLE.chainId, CELO_BUBBLE],
])

/** The Bubble network for `chainId`; always `undefined` while Bubble privacy is disabled. */
export const getBubbleNetwork = (
  chainId: number | undefined,
): BubbleNetwork | undefined =>
  !BUBBLE_PRIVACY_ENABLED || chainId === undefined
    ? undefined
    : NETWORKS.get(chainId)

/** The Bubble token wrapping `underlying` on `chainId` (address match is case-insensitive). */
export const findBubbleToken = (
  chainId: number | undefined,
  underlying: string | undefined,
): BubbleToken | undefined => {
  if (!underlying) return undefined
  const needle = underlying.toLowerCase()
  return getBubbleNetwork(chainId)?.tokens.find(
    (token) => token.underlying.toLowerCase() === needle,
  )
}

/** The Bubble token whose ERC-7984 wrapper is `confidential` on `chainId` (address match is case-insensitive). */
export const findBubbleTokenByConfidential = (
  chainId: number | undefined,
  confidential: string | undefined,
): BubbleToken | undefined => {
  if (!confidential) return undefined
  const needle = confidential.toLowerCase()
  return getBubbleNetwork(chainId)?.tokens.find(
    (token) => token.confidential.toLowerCase() === needle,
  )
}

export const isBubbleSupported = (
  token: { chainId: number; address: string } | undefined,
): boolean =>
  !!token && findBubbleToken(token.chainId, token.address) !== undefined

/** Confidential units (encrypted balance) -> underlying ERC-20 units. */
export const toUnderlyingUnits = (token: BubbleToken, value: bigint) => {
  const diff = token.underlyingDecimals - token.confidentialDecimals
  if (diff === 0) return value
  return diff > 0 ? value * 10n ** BigInt(diff) : value / 10n ** BigInt(-diff)
}

/** Underlying ERC-20 units -> confidential units (what an encrypted transfer amount is expressed in). */
export const toConfidentialUnits = (token: BubbleToken, value: bigint) => {
  const diff = token.underlyingDecimals - token.confidentialDecimals
  if (diff === 0) return value
  return diff > 0 ? value / 10n ** BigInt(diff) : value * 10n ** BigInt(-diff)
}
