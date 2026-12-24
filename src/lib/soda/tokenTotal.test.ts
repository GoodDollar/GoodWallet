import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"

import { computeTokenTotal } from "./tokenTotal"

const g = (value: string) => parseUnits(value, 18)

describe("computeTokenTotal", () => {
  it("adds the private balance (underlying decimals) to the public amount", () => {
    const result = computeTokenTotal({
      publicAmount: "58.06",
      publicUsdValue: "0.01",
      priceUSD: "0.0001",
      privateBalance: g("50"),
      decimals: 18,
    })
    expect(result.amount).toBe("108.06")
    expect(result.privateAmount).toBe("50")
    expect(result.usdValue).toBeCloseTo(0.010806, 10)
  })

  it("respects non-18 decimals", () => {
    const result = computeTokenTotal({
      publicAmount: "1.5",
      priceUSD: 1,
      privateBalance: 2_250_000n, // 2.25 with 6 decimals
      decimals: 6,
    })
    expect(result.amount).toBe("3.75")
    expect(result.privateAmount).toBe("2.25")
    expect(result.usdValue).toBe(3.75)
  })

  it("scales the public USD value when no price is given", () => {
    const result = computeTokenTotal({
      publicAmount: "50",
      publicUsdValue: 10,
      privateBalance: g("150"),
      decimals: 18,
    })
    expect(result.amount).toBe("200")
    expect(result.usdValue).toBe(40)
  })

  it("handles tokens held only privately (public 0)", () => {
    const priced = computeTokenTotal({
      publicAmount: "0",
      priceUSD: "0.0002",
      privateBalance: g("50"),
      decimals: 18,
    })
    expect(priced.amount).toBe("50")
    expect(priced.privateAmount).toBe("50")
    expect(priced.usdValue).toBeCloseTo(0.01, 10)

    // No price and nothing public to scale from: no USD value rather than a wrong one.
    expect(
      computeTokenTotal({
        publicAmount: "0",
        publicUsdValue: "0",
        privateBalance: g("50"),
        decimals: 18,
      }),
    ).toEqual({ amount: "50", usdValue: undefined, privateAmount: "50" })
  })

  it("keeps the public figures while the private balance is unknown or zero", () => {
    for (const privateBalance of [null, undefined, 0n]) {
      expect(
        computeTokenTotal({
          publicAmount: "58.06",
          publicUsdValue: "0.01",
          priceUSD: "0.0001",
          privateBalance,
          decimals: 18,
        }),
      ).toEqual({ amount: "58.06", usdValue: "0.01" })
    }
  })

  it("does not present the private balance as the total while the public amount is unknown", () => {
    expect(
      computeTokenTotal({
        publicAmount: undefined,
        priceUSD: "1",
        privateBalance: 2_250_000n,
        decimals: 6,
      }),
    ).toEqual({ amount: undefined, usdValue: undefined })
  })

  it("keeps the public figures when the public amount is not a plain decimal", () => {
    expect(
      computeTokenTotal({
        publicAmount: "abc",
        publicUsdValue: "1",
        privateBalance: g("1"),
        decimals: 18,
      }),
    ).toEqual({ amount: "abc", usdValue: "1" })
  })

  it("truncates public fraction digits beyond the token decimals", () => {
    expect(
      computeTokenTotal({
        publicAmount: "1.1234567",
        privateBalance: 1n,
        decimals: 6,
      }).amount,
    ).toBe("1.123457")
  })
})
