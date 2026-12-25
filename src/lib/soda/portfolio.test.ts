import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"

import {
  applyPrivateTotals,
  type PortfolioRow,
  type PrivateHolding,
  sumPortfolioUsd,
} from "./portfolio"

describe("sumPortfolioUsd", () => {
  it("sums numeric and string USD values", () => {
    const total = sumPortfolioUsd([{ usdValue: 1.5 }, { usdValue: "2.25" }])
    expect(Number(total)).toBe(3.75)
  })

  it("counts unpriced or invalid rows as 0", () => {
    const rows = [{ usdValue: 4 }, {}, { usdValue: "n/a" }]
    expect(sumPortfolioUsd(rows)).toBe("4")
    expect(sumPortfolioUsd([])).toBe("0")
  })

  it("includes private balances folded in by applyPrivateTotals", () => {
    const rows: PortfolioRow[] = [
      { chainId: 42220, address: "0xg", amount: "100", usdValue: 1 },
      { chainId: 42220, address: "0xc", amount: "2", usdValue: 1 },
    ]
    const gPrivate: PrivateHolding = {
      privateBalance: parseUnits("50", 18),
      decimals: 18,
    }
    const getPrivate = (row: PortfolioRow) =>
      row.address === "0xg" ? gPrivate : undefined
    const getPrice = (row: PortfolioRow) => (row.address === "0xg" ? 0.01 : 0.5)

    const withPrivate = applyPrivateTotals(rows, getPrivate, getPrice)
    // 150 G$ × $0.01 = $1.5, plus the unchanged $1 row.
    expect(Number(sumPortfolioUsd(withPrivate))).toBeCloseTo(2.5, 10)
  })
})
