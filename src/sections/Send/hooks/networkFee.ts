import { formatUnits, parseUnits } from "viem"

import { getChainProvider } from "@/chain/provider/provider"
import { EVM_FAMILY } from "@/chain/types"
import {
  formatTokenAmount,
  formatTokenPrice,
} from "@/components/Utils/tokenFormat"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import {
  DEFAULT_PRIVATE_SEND_STEPS,
  effectiveGasPrice,
  expectedNetworkFee,
  requiredNativeBalance,
} from "@/lib/soda/fees"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSelectedCurrency } from "@/stores/currencyStore"

import {
  useBroadcastOptions,
  useNetworkGasPrice,
  usePrivateSendPlan,
} from "./evmTransaction"
import { usePrivateSendState, useSelectedTokens } from "./transaction"

/** USD value shown (in the selected currency) when the fee cannot be priced yet; a Celo private send costs about this. */
export const DEFAULT_FEE_HINT_USD = 0.01

/**
 * Network fee + low-gas state for the Send form, computed without simulating the public transfer on every
 * keystroke. A private send prices its Bubble plan:
 * - the fee shown is the expected gas of each step (approve / shield / transfer) at the network's current gas price;
 * - "low gas" compares the native balance with what broadcasting the steps in order really requires (see
 *   `requiredNativeBalance`), never with the sum of every step's worst-case limit at the max fee.
 * A public send relies on the fee check `useAmountLimits` already runs: `isLow` is only ever true for a private send
 * (so never while Bubble privacy is disabled).
 */
export const useNetworkFee = () => {
  const { selectedToken, selectedNativeToken, selectedNativeTokenBalance } =
    useSelectedTokens()
  const { balances, prices } = useTokenBalances()
  const selectedCurrency = useSelectedCurrency()
  const { isPrivateActive } = usePrivateSendState()
  const { data: privatePlan } = usePrivateSendPlan()
  // Only a private send prices its fee here. This hook runs for every chain's Send form, and an EVM fee estimate
  // for a Bitcoin / Solana / XRP selection fails and is retried on an interval.
  const { data: broadcastOptions } = useBroadcastOptions(isPrivateActive)
  const { data: networkGasPrice } = useNetworkGasPrice(isPrivateActive)

  const isEvm =
    !!selectedToken &&
    getChainProvider(selectedToken.chainId).family === EVM_FAMILY
  const nativeSymbol = selectedNativeToken?.symbol ?? ""
  const defaultFeeHint = formatTokenPrice(
    DEFAULT_FEE_HINT_USD,
    selectedCurrency,
  )

  if (!isEvm || !selectedToken || !selectedNativeToken || !balances) {
    return {
      isEvm,
      isLow: false,
      nativeSymbol,
      feeText: undefined,
      feeHint: defaultFeeHint,
      neededHint: undefined,
    }
  }

  const nativeUnits = parseUnits(
    selectedNativeTokenBalance?.amount ?? "0",
    selectedNativeToken.decimals,
  )

  const maxFeePerGas =
    broadcastOptions &&
    (broadcastOptions.type === 0
      ? broadcastOptions.gasPrice
      : broadcastOptions.maxFeePerGas)
  const steps = isPrivateActive
    ? (privatePlan?.steps ?? DEFAULT_PRIVATE_SEND_STEPS)
    : undefined
  const expectedFee =
    steps && maxFeePerGas !== undefined
      ? expectedNetworkFee(
          steps,
          effectiveGasPrice(maxFeePerGas, networkGasPrice),
        )
      : undefined
  const requiredBalance =
    steps && maxFeePerGas !== undefined
      ? requiredNativeBalance(steps, maxFeePerGas)
      : undefined

  const isLow =
    BUBBLE_PRIVACY_ENABLED &&
    isPrivateActive &&
    (nativeUnits === 0n ||
      (requiredBalance !== undefined && nativeUnits < requiredBalance))

  const nativePriceUsd = prices?.getBy(selectedNativeToken)
  const toFiatText = (units: bigint | undefined) => {
    if (
      units === undefined ||
      nativePriceUsd === undefined ||
      selectedCurrency.usdExchangeRate <= 0
    ) {
      return undefined
    }
    const usd =
      Number(formatUnits(units, selectedNativeToken.decimals)) *
      Number(nativePriceUsd)
    return Number.isFinite(usd)
      ? formatTokenPrice(usd, selectedCurrency)
      : undefined
  }

  const feeFiatText = toFiatText(expectedFee)
  const feeText =
    expectedFee !== undefined
      ? `≈ ${formatTokenAmount(formatUnits(expectedFee, selectedNativeToken.decimals), nativeSymbol)}${feeFiatText ? ` (${feeFiatText})` : ""}`
      : undefined

  return {
    isEvm,
    isLow,
    nativeSymbol,
    /** Expected fee of the private send, e.g. "≈ 0.08 CELO ($0.03)". */
    feeText,
    /** Fiat value of the expected fee, or a conservative default. */
    feeHint: feeFiatText ?? defaultFeeHint,
    /** Fiat value of the native balance the private send needs to broadcast every step (for the low-gas banner). */
    neededHint: toFiatText(requiredBalance),
    /** Native units the private send needs to broadcast every step. */
    requiredBalance,
    /** Expected fee in native units. */
    expectedFee,
  }
}
