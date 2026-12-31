import { parseEther, parseGwei } from "viem"
import { describe, expect, it } from "vitest"

import {
  effectiveGasPrice,
  expectedNetworkFee,
  FALLBACK_GAS,
  type GasStep,
  requiredNativeBalance,
  TYPICAL_GAS,
} from "./fees"

describe("effectiveGasPrice", () => {
  it("uses the network gas price when it is below maxFeePerGas", () => {
    expect(effectiveGasPrice(100n, 40n)).toBe(40n)
  })

  it("falls back to maxFeePerGas otherwise", () => {
    expect(effectiveGasPrice(100n)).toBe(100n)
    expect(effectiveGasPrice(100n, 0n)).toBe(100n)
    expect(effectiveGasPrice(100n, 150n)).toBe(100n)
    expect(effectiveGasPrice(100n, 100n)).toBe(100n)
  })
})

describe("expectedNetworkFee", () => {
  it("prices the expected gas, not the gas limits", () => {
    const steps: GasStep[] = [
      { gas: 1_000n, expectedGas: 300n },
      { gas: 500n, expectedGas: 200n },
    ]
    expect(expectedNetworkFee(steps, 3n)).toBe(1_500n)
  })

  it("is zero for no steps", () => {
    expect(expectedNetworkFee([], 3n)).toBe(0n)
  })
})

describe("requiredNativeBalance", () => {
  it("is the largest per-step requirement, not the sum of limits", () => {
    const steps: GasStep[] = [
      { gas: 10n, expectedGas: 5n },
      { gas: 3n, expectedGas: 1n },
    ]
    // Step 1: 10 × 2 = 20; step 2: 5 × 2 spent + 3 × 2 = 16.
    expect(requiredNativeBalance(steps, 2n)).toBe(20n)
  })

  it("includes the expected cost of earlier steps", () => {
    const steps: GasStep[] = [
      { gas: 2n, expectedGas: 2n },
      { gas: 10n, expectedGas: 1n },
    ]
    expect(requiredNativeBalance(steps, 1n)).toBe(12n)
  })

  it("is zero for no steps", () => {
    expect(requiredNativeBalance([], 1n)).toBe(0n)
  })
})

describe("3-step Celo private send (approve, wrap, transfer)", () => {
  const STEP_NAMES = ["approve", "wrap", "confidentialTransfer"] as const
  const steps: GasStep[] = STEP_NAMES.map((step) => ({
    gas: FALLBACK_GAS[step],
    expectedGas: TYPICAL_GAS[step],
  }))
  const maxFeePerGas = parseGwei("222")
  const networkGasPrice = parseGwei("25")
  // The old figure: every fallback limit priced at the max fee.
  const naiveFee = steps.reduce((sum, s) => sum + s.gas * maxFeePerGas, 0n)

  it("the naive estimate reproduces the old 0.576 CELO overestimate", () => {
    expect(naiveFee).toBeGreaterThanOrEqual(parseEther("0.576"))
  })

  it("shows the expected fee, far below 0.576 CELO", () => {
    const fee = expectedNetworkFee(
      steps,
      effectiveGasPrice(maxFeePerGas, networkGasPrice),
    )
    // (50k + 250k + 400k) gas × 25 gwei
    expect(fee).toBe(parseEther("0.0175"))
    expect(fee).toBeLessThan(parseEther("0.576"))
  })

  it("does not require 0.576 CELO of balance to broadcast", () => {
    const required = requiredNativeBalance(steps, maxFeePerGas)
    // 300k expected gas spent before the 1.5M-limit transfer, all at 222 gwei.
    expect(required).toBe(parseEther("0.3996"))
    expect(required).toBeLessThan(parseEther("0.576"))
  })
})
