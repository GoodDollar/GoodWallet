import { useCallback } from "react"
import { parseUnits } from "ethers/utils"
import type { SWRConfiguration, SWRResponse } from "swr"
import useSWR from "swr"
import { default as useSWRImmutable } from "swr/immutable"
import { useSnapshot } from "valtio"

import {
  type BroadcastOptions,
  type BroadcastRequest,
  craftERC20TransferCalldata,
  estimateGasLimit,
  estimateTypeAndFees,
  isAmountSafe,
  normalizeEvmAddress,
  parseAmount,
  sendTx,
  ZERO_ADDRESS,
} from "ethers-utils"
import { getViemClient } from "@/chain/provider/EVM/viemClients"
import { getChainProvider } from "@/chain/provider/provider"
import { TxDirection } from "@/hooks/useLedger/types"
import type { PrivateSendPlan } from "@/lib/soda/client"
import {
  DEFAULT_PRIVATE_SEND_STEPS,
  requiredNativeBalance,
} from "@/lib/soda/fees"
import { useBubbleKeysVersion } from "@/lib/soda/useSodaBalances"
import { useSessionContext } from "@/login"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"
import { mulWithTokenBalanceUsdPrice } from "@/tokens/utils"

import { useFormSnapshot } from "./form"
import {
  useAmountLimits,
  useAmountUnits,
  usePrivateSendState,
  useSelectedTokens,
} from "./transaction"

export const DEFAULT_ERC20_GAS_LIMIT = BigInt(400_000)
export const DEFAULT_NATIVE_GAS_LIMIT = BigInt(21_000)

/**
 * The Bubble plan for the current private send: auto-shield deficit, approval need and per-step gas.
 * `undefined` when the send is not private, and until a plan for the current account, token and lock state is in.
 *
 * SWR keeps the previous plan while an edited amount or recipient is re-planned, so the fee preview does not flicker
 * on every keystroke; callers compare `plan.amount` before they rely on it. A plan made for another token, account
 * or lock state is never handed out, even for the same amount: its deficit, approval and fees belong to that one.
 */
export const usePrivateSendPlan = () => {
  const { toAddress } = useFormSnapshot()
  const amountUnits = useAmountUnits()
  const { isPrivateActive, bubbleToken, soda } = usePrivateSendState()
  const keysVersion = useBubbleKeysVersion()
  const client = soda.client
  const scope =
    isPrivateActive && bubbleToken && client
      ? `${client.account}:${bubbleToken.confidential}:${keysVersion}`
      : undefined

  const { data } = useSWR<{ plan: PrivateSendPlan; scope: string }>(
    scope
      ? [
          "privateSendPlan",
          scope,
          toAddress ?? "",
          (amountUnits ?? 0n).toString(),
        ]
      : null,
    async () => {
      if (!client || !bubbleToken || !scope) {
        throw new Error("Bubble is not available")
      }
      const plan = await client.planPrivateSend(
        bubbleToken,
        toAddress,
        amountUnits ?? 0n,
      )
      return { plan, scope }
    },
    {
      keepPreviousData: true,
      revalidateOnFocus: false,
      refreshInterval: 30_000,
    },
  )
  return { data: data && data.scope === scope ? data.plan : undefined }
}

const useBroadcastRequest = () => {
  const { toAddress } = useFormSnapshot()
  const amountUnits = useAmountUnits()

  const { selectedToken, isSelectedTokenERC20 } = useSelectedTokens()

  const formIsReady = selectedToken

  return useSWRImmutable(
    formIsReady
      ? [toAddress, amountUnits, selectedToken, isSelectedTokenERC20]
      : null,
    ([_to, _amountUnits, selectedToken, isSelectedTokenERC20]) => {
      const chainId = selectedToken.chainId
      const amountUnits = _amountUnits ?? BigInt(0)
      const to = normalizeEvmAddress(_to ?? ZERO_ADDRESS, chainId)

      const callData: BroadcastRequest["data"] = isSelectedTokenERC20
        ? craftERC20TransferCalldata(to, amountUnits)
        : undefined
      const broadcastRequest: BroadcastRequest = {
        chainId,
        to: isSelectedTokenERC20 ? selectedToken.address : to,
        value: isSelectedTokenERC20 ? BigInt(0) : amountUnits,
        data: callData,
      }

      return broadcastRequest
    },
    { keepPreviousData: true },
  )
}

/** EVM fee data of the selected chain. Pass `enabled: false` where the selection may not be an EVM send. */
export const useBroadcastOptions = (enabled = true) => {
  const { tokenId } = useFormSnapshot()
  const selectedChainId = tokenId?.chainId

  return useEstimateTypeAndFees(enabled ? selectedChainId : undefined)
}

/**
 * The node's `eth_gasPrice` (base fee + suggested tip) for the selected chain: what a transaction actually pays per
 * gas, used to price the fee preview. `maxFeePerGas` stays the bound for balance checks.
 */
export const useNetworkGasPrice = (enabled = true) => {
  const { tokenId } = useFormSnapshot()
  const chainId = tokenId?.chainId
  return useSWRImmutable(
    enabled && chainId ? [chainId, "networkGasPrice"] : null,
    async ([chainId]) => (await getViemClient(chainId)).getGasPrice(),
    { refreshInterval: 10000, keepPreviousData: true },
  )
}

const useGasLimit = () => {
  const { isSelectedTokenERC20 } = useSelectedTokens()
  const { data: broadcastRequest } = useBroadcastRequest()
  const { signer } = useSessionContext()
  const { isPrivateActive } = usePrivateSendState()
  const { data: privatePlan } = usePrivateSendPlan()
  const from = signer?.EVM.address
  const publicGasLimit = useSWRImmutable(
    !isPrivateActive &&
      broadcastRequest &&
      from &&
      isSelectedTokenERC20 !== undefined
      ? [broadcastRequest, from, isSelectedTokenERC20, "estimateGasLimit"]
      : null,
    async ([broadcastRequest, from, isSelectedTokenERC20]) => {
      const defaultGasLimit = isSelectedTokenERC20
        ? DEFAULT_ERC20_GAS_LIMIT
        : DEFAULT_NATIVE_GAS_LIMIT
      return (await estimateGasLimit(from, broadcastRequest)) ?? defaultGasLimit
    },
    { keepPreviousData: true },
  )
  // Private: approve (if needed) + wrap (if auto-shielding) + confidentialTransfer.
  return isPrivateActive ? { data: privatePlan?.totalGas } : publicGasLimit
}

export const useGasCosts = () => {
  const { data: broadcastOptions } = useBroadcastOptions()
  const maxFeePerGas =
    broadcastOptions &&
    (broadcastOptions.type === 0
      ? broadcastOptions.gasPrice
      : broadcastOptions.maxFeePerGas)

  const { data: gasLimit } = useGasLimit()
  const { isPrivateActive } = usePrivateSendState()
  const { data: privatePlan } = usePrivateSendPlan()
  const {
    selectedToken,
    selectedNativeToken,
    selectedNativeTokenBalance,
    isSelectedTokenERC20,
  } = useSelectedTokens()

  if (
    maxFeePerGas === undefined ||
    gasLimit === undefined ||
    !selectedToken ||
    !selectedNativeToken ||
    isSelectedTokenERC20 === undefined
  ) {
    return
  }

  // A private send is several transactions, each refunded what it does not use: it needs the largest
  // "spent so far + next step's limit" (see requiredNativeBalance), not the sum of every limit at the max fee.
  const maxGasCost = isPrivateActive
    ? requiredNativeBalance(
        privatePlan?.steps ?? DEFAULT_PRIVATE_SEND_STEPS,
        maxFeePerGas,
      )
    : gasLimit * maxFeePerGas

  const nativeTokenBalanceUnits = parseUnits(
    selectedNativeTokenBalance?.amount ?? "0",
    selectedNativeToken.decimals,
  )

  const isOutOfGas = nativeTokenBalanceUnits < maxGasCost

  return {
    maxGasCost,
    isOutOfGas,
  }
}

export const useTotalCosts = () => {
  const { amountInCrypto } = useFormSnapshot()
  const amountUnits = useAmountUnits()
  const {
    selectedToken,
    selectedTokenBalance,
    selectedNativeToken,
    selectedNativeTokenBalance,
    isSelectedTokenERC20,
  } = useSelectedTokens()
  const gasCosts = useGasCosts()

  if (
    amountInCrypto === undefined ||
    amountUnits === undefined ||
    gasCosts === undefined ||
    selectedToken === undefined ||
    selectedTokenBalance === undefined ||
    selectedNativeToken === undefined ||
    selectedNativeTokenBalance === undefined ||
    isSelectedTokenERC20 === undefined
  ) {
    return
  }

  const selectedTokenAmountInUsd = mulWithTokenBalanceUsdPrice(
    amountInCrypto,
    selectedTokenBalance,
  )

  const maxGasCostUsd = mulWithTokenBalanceUsdPrice(
    parseAmount(gasCosts.maxGasCost, selectedNativeToken.decimals),
    selectedNativeTokenBalance,
  )

  const totalCostUsd =
    selectedTokenAmountInUsd && maxGasCostUsd
      ? selectedTokenAmountInUsd.add(maxGasCostUsd).toString()
      : undefined
  const totalSelectedTokenValueUnits =
    amountUnits + (isSelectedTokenERC20 ? BigInt(0) : gasCosts.maxGasCost)
  const totalSelectedNativeTokenValueUnits =
    gasCosts.maxGasCost + (isSelectedTokenERC20 ? BigInt(0) : amountUnits)

  return {
    totalCostUsd,
    totalSelectedTokenValueUnits,
    totalSelectedNativeTokenValueUnits,
  }
}

export const useIsTransactionValid = (): boolean => {
  const { toAddress, amountInCrypto } = useFormSnapshot()
  const {
    selectedToken,
    selectedTokenBalance,
    selectedNativeToken,
    selectedNativeTokenBalance,
  } = useSelectedTokens()
  const gasCosts = useGasCosts()
  const amountLimits = useAmountLimits()
  const { isPrivateActive, spendableUnits } = usePrivateSendState()
  const { data: privatePlan } = usePrivateSendPlan()
  const amountUnits = useAmountUnits()

  if (
    !toAddress ||
    !amountInCrypto ||
    !selectedToken ||
    !selectedTokenBalance ||
    !selectedNativeToken ||
    !selectedNativeTokenBalance ||
    !gasCosts ||
    !amountLimits
  ) {
    console.debug("Transaction is not valid: undefined inputs")
    return false
  }

  const chainProvider = getChainProvider(selectedToken.chainId)
  if (
    chainProvider.isValidAddress(
      normalizeEvmAddress(toAddress, selectedToken.chainId),
    ) === false
  ) {
    console.debug("Transaction is not valid: `to` is not a valid address")
    return false
  }

  if (gasCosts.isOutOfGas) {
    console.debug("Transaction is not valid: out of gas")
    return false
  }

  if (!isAmountSafe(amountInCrypto)) {
    console.debug("Transaction is not valid: amount is not safe")
    return false
  }

  const isAmountZero = parseAmount(amountInCrypto).isZero()
  if (isAmountZero) {
    console.debug("Transaction is not valid: amount is zero")
    return false
  }

  const isAmountExceedingMax = parseAmount(amountInCrypto).gt(
    parseAmount(amountLimits.maxAmount),
  )
  if (isAmountExceedingMax) {
    console.debug("Transaction is not valid: amount is exceeding max amount")
    return false
  }

  const isAmountExceedingMin = parseAmount(amountInCrypto).lt(
    parseAmount(amountLimits.minAmount),
  )
  if (isAmountExceedingMin) {
    console.debug("Transaction is not valid: amount is exceeding min amount")
    return false
  }

  if (isPrivateActive) {
    // A confidential transfer the balance does not cover moves zero instead of reverting: block it up front.
    if (
      spendableUnits === undefined ||
      amountUnits === undefined ||
      amountUnits > spendableUnits ||
      !privatePlan ||
      privatePlan.amount !== amountUnits ||
      privatePlan.insufficient
    ) {
      console.debug(
        "Transaction is not valid: private amount exceeds public + private balance",
      )
      return false
    }
  }

  return true
}

export const useSubmitTransaction = () => {
  const { signer } = useSessionContext()

  const { selectedToken, selectedNativeToken } = useSelectedTokens()
  const { amountInCrypto } = useFormSnapshot()

  const { data: broadcastRequest } = useBroadcastRequest()
  const { data: broadcastOptions } = useBroadcastOptions()
  const { data: gasLimit } = useGasLimit()
  const { addPropagatingTx } = useSnapshot(activityHistoryStore)

  const isTransactionValid = useIsTransactionValid()
  const { isPrivateActive } = usePrivateSendState()

  return useCallback(async () => {
    if (isTransactionValid !== true) {
      throw new Error(`Cannot send transaction: transaction is not valid`)
    }

    if (isPrivateActive) {
      // Private sends run step by step in the Private Send flow (see usePrivateSendRunner).
      throw new Error(`Private sends go through the Private Send flow`)
    }

    if (
      !amountInCrypto ||
      !signer ||
      !selectedToken ||
      !broadcastRequest ||
      !broadcastOptions ||
      gasLimit === undefined
    ) {
      throw new Error(`Cannot send transaction: missing data`)
    }

    const { address, chainId } = selectedToken
    return sendTx(
      signer.EVM,
      gasLimit,
      broadcastRequest,
      broadcastOptions,
    ).then(async ({ hash, trxMinedPromise }) => {
      addPropagatingTx({
        hash,
        chainId: chainId,
        method: "Sent",
        txDirection: TxDirection.OUTGOING,
        from: signer.EVM.address,
        to: broadcastRequest.to
          ? broadcastRequest.to.toString().toLowerCase()
          : "0x0",
        tokenAddress: address,
        amount: amountInCrypto,
        timestamp: new Date().getTime() / 1000,
      })
      return { hash, trxMinedPromise }
    })
  }, [
    isTransactionValid,
    amountInCrypto,
    signer,
    selectedToken,
    broadcastRequest,
    broadcastOptions,
    gasLimit,
    selectedNativeToken,
    addPropagatingTx,
    isPrivateActive,
  ])
}

type UseEstimateTypeAndFeesHook = SWRResponse<BroadcastOptions>
const useEstimateTypeAndFees = (
  chainId: number | undefined,
  options?: SWRConfiguration,
): UseEstimateTypeAndFeesHook =>
  useSWRImmutable(
    chainId ? [chainId, "estimateTypeAndFees"] : null,
    ([chainId]) => estimateTypeAndFees(chainId),
    {
      ...(options ?? {}),
      refreshInterval: 10000,
      keepPreviousData: true,
    },
  )
