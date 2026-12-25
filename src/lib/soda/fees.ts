/**
 * Gas / fee math for Bubble private sends.
 *
 * A step has two gas figures:
 * - `gas`: the gas LIMIT it may be broadcast with (an estimate + headroom, or the conservative FALLBACK_GAS when the
 *   node cannot simulate it yet). A node only accepts a transaction when the balance covers `gas × maxFeePerGas`,
 *   but unused gas is refunded, so this is a balance requirement, not a cost.
 * - `expectedGas`: what the step is expected to actually use (the raw estimate, or TYPICAL_GAS).
 *
 * The fee shown to users is `Σ expectedGas × effective gas price` (base fee + tip). It used to be
 * `Σ gas × maxFeePerGas`, i.e. three fallback LIMITS priced at the max fee (2.6M gas, "0.576 CELO"), which also
 * flagged wallets with enough CELO as "low gas".
 *
 * No React or app-store dependencies.
 */

/** Conservative gas limits for broadcasting a step the node cannot simulate yet (never shown as a fee). */
export const FALLBACK_GAS = {
  approve: 100_000n,
  wrap: 1_000_000n,
  confidentialTransfer: 1_500_000n,
  unwrap: 300_000n,
  claimUnwrapped: 250_000n,
  permit: 150_000n,
} as const

/**
 * Typical gas actually used per step, for the fee preview when a step cannot be simulated yet (e.g. `wrap` before
 * its approval is mined). Simulated estimates replace these whenever the node can run the call.
 */
export const TYPICAL_GAS = {
  approve: 50_000n,
  wrap: 250_000n,
  confidentialTransfer: 400_000n,
  unwrap: 250_000n,
  claimUnwrapped: 120_000n,
  permit: 85_000n,
} as const

/** 20% headroom over estimates; confidential calls vary with MPC bookkeeping. */
export const withGasHeadroom = (gas: bigint): bigint => (gas * 12n) / 10n

export type GasStep = {
  /** Gas limit the step may be broadcast with. */
  gas: bigint
  /** Gas the step is expected to use. */
  expectedGas: bigint
}

/** A lone confidential transfer, before the real plan is known. */
export const DEFAULT_PRIVATE_SEND_STEPS: readonly GasStep[] = [
  {
    gas: withGasHeadroom(TYPICAL_GAS.confidentialTransfer),
    expectedGas: TYPICAL_GAS.confidentialTransfer,
  },
]

export const sumExpectedGas = (steps: readonly GasStep[]): bigint =>
  steps.reduce((total, step) => total + step.expectedGas, 0n)

/**
 * Price per gas a transaction actually pays: base fee + tip, never more than `maxFeePerGas`. `networkGasPrice` is
 * the node's `eth_gasPrice` (base fee + suggested tip); without it, `maxFeePerGas` is the safe upper bound.
 */
export const effectiveGasPrice = (
  maxFeePerGas: bigint,
  networkGasPrice?: bigint,
): bigint =>
  networkGasPrice !== undefined &&
  networkGasPrice > 0n &&
  networkGasPrice < maxFeePerGas
    ? networkGasPrice
    : maxFeePerGas

/** Expected network fee of the steps, in native units. */
export const expectedNetworkFee = (
  steps: readonly GasStep[],
  pricePerGas: bigint,
): bigint => sumExpectedGas(steps) * pricePerGas

/**
 * Native balance needed to broadcast every step in order: when step `i` is sent, the earlier steps have cost their
 * expected gas, and the node wants `gas_i × maxFeePerGas` up front for step `i`. The requirement is the largest of
 * those, not the sum of all limits.
 */
export const requiredNativeBalance = (
  steps: readonly GasStep[],
  maxFeePerGas: bigint,
): bigint => {
  let spent = 0n
  let required = 0n
  for (const step of steps) {
    const needed = spent + step.gas * maxFeePerGas
    if (needed > required) required = needed
    spent += step.expectedGas * maxFeePerGas
  }
  return required
}
