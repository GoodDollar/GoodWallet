import { describe, expect, it } from "vitest"

import { parseAmount } from "ethers-utils/utils"
import { CELO_CHAIN_ID, ETHEREUM_CHAIN_ID } from "@/chain/chain-ids"
import { ZERO_ADDRESS } from "@/ethers-utils"
import type {
  BaseTokenIdentifier,
  Prices,
  TokenIdentifier,
  TokenInfo,
  Tokens,
} from "@/tokens/types"

import { getBalances } from "./fetchers/balances"
import { getVisibleBalances } from "./visibleBalances"

type Token = TokenIdentifier & TokenInfo

const NATIVE_ETH = ZERO_ADDRESS
const LEGIT_TOKEN = "0x1111111111111111111111111111111111111111"
const SPAM_NAMED_TOKEN = "0x2222222222222222222222222222222222222222"
const DUST_TOKEN = "0x3333333333333333333333333333333333333333"
const UNKNOWN_TOKEN = "0x4444444444444444444444444444444444444444"

function makeToken(address: string, overrides: Partial<Token> = {}): Token {
  return {
    chainId: ETHEREUM_CHAIN_ID,
    address,
    symbol: "TKN",
    name: "Test Token",
    decimals: 18,
    volumeUSD24H: 50_000,
    isEqual: (other: BaseTokenIdentifier) =>
      other.chainId === ETHEREUM_CHAIN_ID && other.address === address,
    ...overrides,
  }
}

const tokenList = [
  makeToken(NATIVE_ETH, { symbol: "ETH", name: "Ether" }),
  makeToken(LEGIT_TOKEN, { symbol: "LEG", name: "Legit Token" }),
  makeToken(SPAM_NAMED_TOKEN, {
    symbol: "SCAM",
    name: "Claim free rewards at scam.xyz",
  }),
  makeToken(DUST_TOKEN, { symbol: "DUST", name: "Dust Token" }),
]

// Minimal stand-in for the keyed token/price lookups used by the balances
function makeByChain<T>(
  entries: ReadonlyArray<[string, T]>,
  nativeAddress?: string,
) {
  const byAddress = new Map(entries)
  return {
    getBy: ({ address }: BaseTokenIdentifier) => byAddress.get(address),
    getNativeBy: () =>
      nativeAddress === undefined ? undefined : byAddress.get(nativeAddress),
  }
}

const tokens = makeByChain(
  tokenList.map((token) => [token.address, token] as [string, Token]),
  NATIVE_ETH,
) as unknown as Tokens

const prices = new Map([
  [
    ETHEREUM_CHAIN_ID,
    new Map([
      [NATIVE_ETH, "2000"],
      [LEGIT_TOKEN, "1"],
      [SPAM_NAMED_TOKEN, "1"],
      [DUST_TOKEN, "0.001"],
      [UNKNOWN_TOKEN, "1"],
    ]),
  ],
]) as unknown as Prices

const amounts = new Map([
  [
    ETHEREUM_CHAIN_ID,
    new Map([
      [NATIVE_ETH, parseAmount("0.5")],
      [LEGIT_TOKEN, parseAmount("100")],
      // Priced high enough to pass the dust cutoff, only the name gives it away
      [SPAM_NAMED_TOKEN, parseAmount("5000")],
      // 5 * 0.001 = $0.005, below the $0.01 dust cutoff
      [DUST_TOKEN, parseAmount("5")],
      [UNKNOWN_TOKEN, parseAmount("7")],
    ]),
  ],
]) as unknown as Parameters<typeof getBalances>[0]

describe("getVisibleBalances", () => {
  const balances = getBalances(amounts, prices)
  const visible = getVisibleBalances(balances, tokens)

  it("lists only the balances that pass the spam/dust policy", () => {
    expect(visible.byUsdValue.map(({ address }) => address).sort()).toEqual(
      [NATIVE_ETH, LEGIT_TOKEN].sort(),
    )
  })

  it("leaves hidden spam, dust and unknown tokens out of the total value", () => {
    // 0.5 ETH * $2000 + 100 LEG * $1
    expect(Number(visible.aggregatedUsdValue)).toBe(1100)
    // The unfiltered total still includes every priced balance
    expect(Number(balances.aggregatedUsdValue)).toBe(1100 + 5000 + 0.005 + 7)
  })

  it("keeps the total equal to the sum of the listed balances", () => {
    const listedTotal = visible.byUsdValue.reduce(
      (sum, balance) => sum + (balance.hasValue ? Number(balance.usdValue) : 0),
      0,
    )
    expect(Number(visible.aggregatedUsdValue)).toBeCloseTo(listedTotal)
  })

  it("exempts native tokens and keeps tokens on other chains independent", () => {
    const celoAmounts = new Map([
      [CELO_CHAIN_ID, new Map([[NATIVE_ETH, parseAmount("1")]])],
    ]) as unknown as Parameters<typeof getBalances>[0]
    const celoNative = makeToken(NATIVE_ETH, {
      chainId: CELO_CHAIN_ID,
      symbol: "CELO",
      name: "Celo",
      volumeUSD24H: 0,
    })
    const celoTokens = makeByChain([[NATIVE_ETH, celoNative]], NATIVE_ETH)
    const celoBalances = getBalances(celoAmounts, undefined)

    const result = getVisibleBalances(
      celoBalances,
      celoTokens as unknown as Tokens,
    )

    // Unpriced and zero volume, but native tokens are never hidden
    expect(result.byUsdValue).toHaveLength(1)
  })
})
