import { describe, expect, it } from "vitest"

import {
  CELO_CHAIN_ID,
  ETHEREUM_CHAIN_ID,
  SEPOLIA_CHAIN_ID,
} from "@/chain/chain-ids"
import { ZERO_ADDRESS } from "@/ethers-utils"
import type { TokenBalance, TokenIdentifier, TokenInfo } from "@/tokens/types"

import { isSpamOrDustToken, isSpamTokenText } from "./spamFilter"

function makeToken(
  overrides: Partial<TokenIdentifier & TokenInfo> = {},
): TokenIdentifier & TokenInfo {
  return {
    chainId: ETHEREUM_CHAIN_ID,
    address: "0x2222222222222222222222222222222222222222",
    symbol: "TKN",
    name: "Test Token",
    decimals: 18,
    volumeUSD24H: 50_000,
    isEqual: () => false,
    ...overrides,
  }
}

function makeBalance(overrides: Partial<TokenBalance> = {}): TokenBalance {
  return {
    chainId: ETHEREUM_CHAIN_ID,
    address: "0x2222222222222222222222222222222222222222",
    amount: "1",
    hasValue: true,
    priceUSD: "1",
    usdValue: "1",
    isEqual: () => false,
    ...overrides,
  } as TokenBalance
}

describe("isSpamTokenText", () => {
  it("flags URLs, phishing phrases, and spam domains", () => {
    expect(isSpamTokenText("Visit claim-usdc.com")).toBe(true)
    expect(isSpamTokenText("claim-usdc.com!")).toBe(true)
    expect(isSpamTokenText("Rewards (claim.xyz)")).toBe(true)
    expect(isSpamTokenText("claim-usdc.com.")).toBe(true)
    expect(isSpamTokenText("https://airdrop.example")).toBe(true)
    expect(isSpamTokenText("t.me/free_tokens")).toBe(true)
    expect(isSpamTokenText("Claim now $500 reward")).toBe(true)
    expect(isSpamTokenText("Reward at site.xyz")).toBe(true)
  })

  it("does not flag legitimate token names and symbols", () => {
    expect(isSpamTokenText("GoodDollar")).toBe(false)
    expect(isSpamTokenText("G$")).toBe(false)
    expect(isSpamTokenText("USD Coin")).toBe(false)
    expect(isSpamTokenText("Yearn.finance")).toBe(false)
    expect(isSpamTokenText("Celo Dollar")).toBe(false)
  })
})

describe("isSpamOrDustToken", () => {
  it("filters priced dust below $0.01", () => {
    expect(
      isSpamOrDustToken(makeToken(), makeBalance({ usdValue: "0.009" }), false),
    ).toBe(true)
    expect(
      isSpamOrDustToken(makeToken(), makeBalance({ usdValue: "0.01" }), false),
    ).toBe(false)
  })

  it("filters spam names/symbols even when priced above $0.01", () => {
    expect(
      isSpamOrDustToken(
        makeToken({ name: "Claim free USDC at scam.xyz" }),
        makeBalance({ usdValue: "100" }),
        false,
      ),
    ).toBe(true)
  })

  it("filters unpriced tokens with confirmed low volume, but keeps unknown volume", () => {
    const unpricedBalance: TokenBalance = {
      chainId: ETHEREUM_CHAIN_ID,
      address: "0x2222222222222222222222222222222222222222",
      amount: "1",
      hasValue: false,
      isEqual: () => false,
    }
    expect(
      isSpamOrDustToken(makeToken({ volumeUSD24H: 0 }), unpricedBalance, false),
    ).toBe(true)
    expect(
      isSpamOrDustToken(
        makeToken({ volumeUSD24H: undefined }),
        unpricedBalance,
        false,
      ),
    ).toBe(false)
    expect(
      isSpamOrDustToken(
        makeToken({ volumeUSD24H: 25_000 }),
        unpricedBalance,
        false,
      ),
    ).toBe(false)
  })

  it("does not exempt spoofed G$ symbols with spam names or dust balances", () => {
    expect(
      isSpamOrDustToken(
        makeToken({
          chainId: CELO_CHAIN_ID,
          address: "0x9999999999999999999999999999999999999999",
          symbol: "G$",
          name: "Claim free G$ at scam.xyz",
        }),
        makeBalance({ usdValue: "100" }),
        false,
      ),
    ).toBe(true)
  })

  it("always keeps native tokens, GoodDollar, and testnet tokens", () => {
    const dustBalance = makeBalance({ usdValue: "0.0001" })
    const unpricedBalance: TokenBalance = {
      chainId: SEPOLIA_CHAIN_ID,
      address: "0x2222222222222222222222222222222222222222",
      amount: "1",
      hasValue: false,
      isEqual: () => false,
    }

    expect(
      isSpamOrDustToken(
        makeToken({ address: ZERO_ADDRESS, symbol: "ETH" }),
        dustBalance,
        true,
      ),
    ).toBe(false)
    expect(
      isSpamOrDustToken(
        makeToken({
          chainId: CELO_CHAIN_ID,
          address: "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
          symbol: "G$",
          name: "GoodDollar",
        }),
        dustBalance,
        false,
      ),
    ).toBe(false)
    expect(
      isSpamOrDustToken(
        makeToken({
          chainId: SEPOLIA_CHAIN_ID,
          symbol: "MPT",
          volumeUSD24H: undefined,
        }),
        unpricedBalance,
        false,
      ),
    ).toBe(false)
  })
})
