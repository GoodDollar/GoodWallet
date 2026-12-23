import { parseUnits } from "viem"
import { describe, expect, it } from "vitest"

import {
  appendPrivateOnlyRows,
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

describe("appendPrivateOnlyRows", () => {
  const G = { chainId: 42220, address: "0xg" }
  const decimals = 18
  const listedNone = () => false
  const toRow = (id: { chainId: number; address: string }): PortfolioRow => ({
    ...id,
    amount: "0",
  })

  it("lists a token held only privately, with its total once private totals are applied", () => {
    const privateBalance = parseUnits("123.4", decimals)
    const rows = appendPrivateOnlyRows<PortfolioRow>(
      [],
      [{ ...G, privateBalance }],
      { isListed: listedNone, toRow },
    )
    expect(rows).toEqual([{ ...G, amount: "0" }])

    const [row] = applyPrivateTotals(
      rows,
      () => ({ privateBalance, decimals }),
      () => undefined,
    )
    expect(Number(row?.amount)).toBe(123.4)
  })

  it("adds nothing while locked or for a zero private balance", () => {
    for (const privateBalance of [null, undefined, 0n]) {
      const rows = appendPrivateOnlyRows<PortfolioRow>(
        [],
        [{ ...G, privateBalance }],
        { isListed: listedNone, toRow },
      )
      expect(rows).toEqual([])
    }
  })

  it("does not duplicate a token already listed", () => {
    const listed: PortfolioRow = { ...G, amount: "5" }
    const rows = appendPrivateOnlyRows(
      [listed],
      [{ ...G, privateBalance: 1n }],
      { isListed: (id) => id.address === G.address, toRow },
    )
    expect(rows).toEqual([listed])
  })

  it("skips tokens on other chains than the selected one, and unknown tokens", () => {
    const candidates = [{ ...G, privateBalance: 1n }]
    expect(
      appendPrivateOnlyRows<PortfolioRow>([], candidates, {
        selectedChainId: 1,
        isListed: listedNone,
        toRow,
      }),
    ).toEqual([])
    expect(
      appendPrivateOnlyRows<PortfolioRow>([], candidates, {
        selectedChainId: 42220,
        isListed: listedNone,
        toRow,
      }),
    ).toHaveLength(1)
    expect(
      appendPrivateOnlyRows([], candidates, {
        isListed: listedNone,
        toRow: () => undefined,
      }),
    ).toEqual([])
  })

  it("does not mutate the input rows", () => {
    const input: PortfolioRow[] = []
    appendPrivateOnlyRows(input, [{ ...G, privateBalance: 1n }], {
      isListed: listedNone,
      toRow,
    })
    expect(input).toEqual([])
  })
})
