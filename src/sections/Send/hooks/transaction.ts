import { useEffect } from "react"
import { formatUnits, parseUnits } from "ethers/utils"
import useSWRImmutable from "swr/immutable"
import { useSnapshot } from "valtio"
import { xrpToDrops } from "xrpl"

import { getChainProvider } from "@/chain/provider/provider"
import {
  BITCOIN_FAMILY,
  BITCOIN_TESTNET_FAMILY,
  DOGE_FAMILY,
  DOGE_TESTNET_FAMILY,
  XRP_FAMILY,
  XRP_TESTNET_FAMILY,
} from "@/chain/types"
import {
  type BroadcastRequest,
  craftERC20TransferCalldata,
  estimateGasLimit,
  estimateTypeAndFees,
  isNativeToken,
  parseAmount,
  ZERO_ADDRESS,
} from "@/ethers-utils"
import { useTokenBalances } from "@/hooks/useTokenBalances"
import { findBubbleToken } from "@/lib/soda/config"
import {
  DEFAULT_PRIVATE_SEND_STEPS,
  requiredNativeBalance,
} from "@/lib/soda/fees"
import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { useSodaTokenBalance } from "@/lib/soda/useSodaBalances"
import { sessionState } from "@/login/context/SessionContext/storage"
import { useSelectedCurrency } from "@/stores/currencyStore"
import type { TokenBalance, TokenIdentifier } from "@/tokens/types"

import { DECIMALS_FOR_FIAT_DISPLAY } from "../constants"
import {
  computeSendLimit,
  rescaleUnits,
  resolvePublicBalance,
} from "../utils/privateSendUx"
import {
  DEFAULT_ERC20_GAS_LIMIT,
  DEFAULT_NATIVE_GAS_LIMIT,
} from "./evmTransaction"
import { useFormSnapshot } from "./form"

const getEVMGasLimit = async (
  from: string,
  to: string,
  amountNativeUnits: bigint,
  selectedToken: TokenIdentifier,
  isSelectedTokenERC20: boolean,
) => {
  const defaultGasLimit = isSelectedTokenERC20
    ? DEFAULT_ERC20_GAS_LIMIT
    : DEFAULT_NATIVE_GAS_LIMIT
  try {
    const callData: BroadcastRequest["data"] = isSelectedTokenERC20
      ? craftERC20TransferCalldata(selectedToken.address, BigInt(0))
      : undefined

    const broadcastRequest: BroadcastRequest = {
      chainId: selectedToken.chainId,
      to: isSelectedTokenERC20 ? selectedToken.address : to,
      value: isSelectedTokenERC20 ? BigInt(0) : amountNativeUnits,
      data: callData,
    }
    const gasLimit = await estimateGasLimit(from, broadcastRequest)
    return gasLimit ?? defaultGasLimit
  } catch {
    return defaultGasLimit
  }
}

export const useSelectedTokens = () => {
  const { tokenId } = useFormSnapshot()
  const { balances, prices, tokens, isLoading, isValidating, error } =
    useTokenBalances()

  const selectedToken = tokenId && tokens?.getBy(tokenId)
  const listedTokenBalance = tokenId && balances?.byChain.getBy(tokenId)
  const selectedTokenBalance =
    tokenId &&
    (listedTokenBalance ??
      (balances
        ? zeroBubbleBalance(selectedToken, prices?.getBy(tokenId))
        : undefined))

  const selectedNativeToken = tokenId && tokens?.getNativeBy(tokenId)
  const selectedNativeTokenBalance =
    tokenId && balances?.byChain.getNativeBy(tokenId)

  const isSelectedTokenERC20 =
    selectedToken &&
    selectedNativeToken &&
    !selectedToken.isEqual(selectedNativeToken)

  return {
    isLoading,
    isValidating,
    error,
    selectedToken,
    selectedTokenBalance,
    /** `selectedTokenBalance` is GoodWallet's live balance (not the zero synthesised for a private-only token). */
    isSelectedTokenBalanceLive: !!listedTokenBalance,
    selectedNativeToken,
    selectedNativeTokenBalance,
    isSelectedTokenERC20,
  }
}

/** A decimal amount string in token units; `undefined` when it cannot be parsed. */
const toUnits = (amount: string | undefined, decimals: number) => {
  if (amount === undefined) return undefined
  try {
    return parseUnits(amount, decimals)
  } catch {
    return undefined
  }
}

/**
 * Balances only list tokens the wallet holds publicly. A Bubble token can be held only privately (0 public), and a
 * private send of it is still possible, so it gets an explicit zero public balance instead of none.
 */
const zeroBubbleBalance = (
  token: TokenIdentifier | undefined,
  priceUSD: string | undefined,
): TokenBalance | undefined => {
  if (!token || !findBubbleToken(token.chainId, token.address)) return undefined
  const base = {
    chainId: token.chainId,
    address: token.address,
    amount: "0",
    isEqual: token.isEqual,
  }
  return priceUSD
    ? { ...base, hasValue: true, priceUSD, usdValue: "0" }
    : { ...base, hasValue: false }
}

export const useAmountUnits = () => {
  const { selectedToken } = useSelectedTokens()
  const { amountInCrypto } = useFormSnapshot()

  if (!selectedToken || !amountInCrypto) {
    return
  }

  try {
    return parseUnits(amountInCrypto, selectedToken.decimals)
  } catch {
    // Mid-typing input (e.g. a lone "."): the Send form reads this on every keystroke.
    return
  }
}

/**
 * Bubble private-send state for the selected token. `isPrivateActive` is true only when the user turned on
 * "Send privately" and the token is a supported Celo Bubble token.
 */
export const usePrivateSendState = () => {
  const { isPrivate } = useFormSnapshot()
  const { selectedToken, selectedTokenBalance, isSelectedTokenBalanceLive } =
    useSelectedTokens()
  const bubbleToken = findBubbleToken(
    selectedToken?.chainId,
    selectedToken?.address,
  )
  const soda = useSodaTokenBalance(bubbleToken ? selectedToken : undefined)

  // Bubble balances are in the wrapper's underlying units; the form works in the wallet token's units.
  const fromBubbleUnits = (value: bigint) =>
    bubbleToken && selectedToken
      ? rescaleUnits(
          value,
          bubbleToken.underlyingDecimals,
          selectedToken.decimals,
        )
      : value

  // GoodWallet's live ERC-20 balance is the source of truth for the public side; the Bubble hook's own read is
  // 0n / stale / missing while it loads or between its 60 s refreshes.
  const publicUnits = selectedToken
    ? resolvePublicBalance({
        walletBalance: toUnits(
          selectedTokenBalance?.amount,
          selectedToken.decimals,
        ),
        walletBalanceIsLive: isSelectedTokenBalanceLive,
        bubbleBalance:
          soda.balance?.publicBalance !== undefined
            ? fromBubbleUnits(soda.balance.publicBalance)
            : undefined,
      })
    : undefined
  const privateUnits =
    soda.balance?.privateBalance != null
      ? fromBubbleUnits(soda.balance.privateBalance)
      : null

  return {
    isSupported: !!bubbleToken,
    isPrivateActive: !!bubbleToken && isPrivate,
    bubbleToken,
    publicUnits,
    privateUnits,
    /** Public + private: what a private send can cover thanks to inline auto-shield. */
    spendableUnits:
      publicUnits !== undefined
        ? publicUnits + (privateUnits ?? 0n)
        : undefined,
    soda,
  }
}

export const useAmountLimits = () => {
  const {
    selectedToken,
    selectedNativeToken,
    selectedTokenBalance,
    selectedNativeTokenBalance,
    isSelectedTokenERC20,
  } = useSelectedTokens()
  const { prices } = useTokenBalances()
  const selectedCurrency = useSelectedCurrency()

  const addresses = useSnapshot(sessionState).addresses
  const { isSupported, isPrivateActive, publicUnits, privateUnits } =
    usePrivateSendState()

  const { data: networkCostNativeUnits, error } = useSWRImmutable(
    selectedToken && isSelectedTokenERC20 !== undefined && addresses
      ? [
          selectedToken,
          isSelectedTokenERC20,
          addresses,
          isPrivateActive,
          "estimateNetworkFeeForSend",
        ]
      : null,
    async ([
      selectedToken,
      isSelectedTokenERC20,
      addresses,
      isPrivateActive,
    ]) => {
      const chainUtils = getChainProvider(selectedToken.chainId)
      switch (chainUtils.family) {
        case BITCOIN_FAMILY:
        case BITCOIN_TESTNET_FAMILY:
        case DOGE_FAMILY:
        case DOGE_TESTNET_FAMILY: {
          const feePerByteSats = await chainUtils.getNetworkFeeSatsPerByte()
          const bytesRequired = chainUtils.calculateNetworkFeeBytesRequired(
            2,
            2,
          )
          return BigInt(Math.ceil(feePerByteSats * bytesRequired))
        }
        case XRP_FAMILY:
        case XRP_TESTNET_FAMILY: {
          const fees = await chainUtils.getNetworkFee()
          const totalFee = xrpToDrops(fees.baseFee * fees.loadFactor)
          return BigInt(totalFee)
        }
        case "EVM": {
          const broadcastOptions = await estimateTypeAndFees(
            selectedToken.chainId,
          )
          const gasPrice =
            broadcastOptions.type === 0
              ? broadcastOptions.gasPrice
              : broadcastOptions.maxFeePerGas

          if (isPrivateActive) {
            // Minimum for any private send (one confidential transfer from an already-shielded balance). The
            // per-amount plan (auto-shield steps, simulated gas) is checked in useGasCosts / useNetworkFee. This
            // used FALLBACK_GAS.confidentialTransfer (1.5M gas at the max fee, ~0.34 CELO), which showed "not enough
            // CELO" to wallets that could pay the real fee several times over.
            return requiredNativeBalance(DEFAULT_PRIVATE_SEND_STEPS, gasPrice)
          }

          const evmAddress = addresses.get("EVM") ?? ZERO_ADDRESS
          const gasLimit = await getEVMGasLimit(
            evmAddress,
            evmAddress,
            BigInt(0),
            selectedToken,
            isSelectedTokenERC20,
          )
          return gasPrice * gasLimit
        }
        case "SOLANA":
        case "SOLANA_DEVNET":
          return isNativeToken(selectedToken.address)
            ? BigInt(5000)
            : BigInt(10000)
        default:
          throw new Error("Unsupported chain family")
      }
    },
    {
      refreshInterval: 30000,
      keepPreviousData: true,
    },
  )

  useEffect(() => {
    if (error) {
      console.error("error", error)
    }
  }, [error])

  if (
    !selectedToken ||
    !selectedTokenBalance ||
    !selectedNativeToken ||
    !networkCostNativeUnits ||
    isSelectedTokenERC20 === undefined
  ) {
    return undefined
  }

  let minUnits = 1
  const chainUtils = getChainProvider(selectedToken.chainId)
  switch (chainUtils.family) {
    case BITCOIN_FAMILY:
    case BITCOIN_TESTNET_FAMILY:
    case DOGE_FAMILY:
    case DOGE_TESTNET_FAMILY:
    case XRP_TESTNET_FAMILY:
    case XRP_FAMILY:
      minUnits = chainUtils.DUST_AMOUNT
      break
    default:
      minUnits = 1
  }
  const minAmount = parseAmount(minUnits, selectedToken.decimals).toString()

  const nativeTokenBalanceUnits = parseUnits(
    selectedNativeTokenBalance?.amount ?? "0",
    selectedNativeToken.decimals,
  )
  // With Bubble privacy on, too little native token for the fee is surfaced on its own (low-gas banner / fee
  // error) instead of forcing `maxAmount` to "0" for every token, which showed "0 G$ available to send" and, with
  // "Send privately" on, "Amount exceeds your public + private balance" for a wallet holding 10 G$ but no CELO.
  const isGasInsufficient = nativeTokenBalanceUnits < networkCostNativeUnits
  if (!BUBBLE_PRIVACY_ENABLED && isGasInsufficient) {
    // Bubble privacy off: keep the original behaviour (nothing can be sent without the fee).
    return {
      minAmount,
      maxAmount: "0",
      isGasInsufficient,
    }
  }

  let maxAmount: string
  if (isSupported && publicUnits !== undefined) {
    // Bubble token: GoodWallet's live public balance (+ private when sending privately; inline auto-shield covers
    // any shortfall of the private balance from the public one).
    const limit = computeSendLimit({
      publicBalance: publicUnits,
      privateBalance: privateUnits,
      isPrivate: isPrivateActive,
      isNativeToken: !isSelectedTokenERC20,
      networkFee: networkCostNativeUnits,
      nativeBalance: nativeTokenBalanceUnits,
    })
    maxAmount = formatUnits(limit.maxUnits, selectedToken.decimals)
  } else if (isSelectedTokenERC20) {
    maxAmount = selectedTokenBalance.amount
  } else if (isGasInsufficient) {
    // Native token: the fee comes out of the amount itself.
    maxAmount = "0"
  } else {
    maxAmount = parseAmount(selectedTokenBalance.amount)
      .sub(parseAmount(networkCostNativeUnits, selectedNativeToken.decimals))
      .toString()
  }

  const tokenPrice = prices?.getBy(selectedToken)
  const maxAmountUSD =
    tokenPrice !== undefined ? Number(maxAmount) * Number(tokenPrice) : 0
  const minAmountUSD =
    tokenPrice !== undefined ? Number(minAmount) * Number(tokenPrice) : 0
  const minAmountToTarget = minAmountUSD * selectedCurrency.usdExchangeRate
  const maxAmountToTarget = maxAmountUSD * selectedCurrency.usdExchangeRate
  let minAmountSelectedCurrency =
    tokenPrice !== undefined ? minAmountToTarget.toString() : "0"
  let maxAmountSelectedCurrency =
    tokenPrice !== undefined ? maxAmountToTarget.toString() : "0"

  if (
    selectedCurrency.currency === "USD" ||
    selectedCurrency.currency === "EUR"
  ) {
    minAmountSelectedCurrency = Number(minAmountSelectedCurrency).toFixed(
      DECIMALS_FOR_FIAT_DISPLAY,
    )
    maxAmountSelectedCurrency = Number(maxAmountSelectedCurrency).toFixed(
      DECIMALS_FOR_FIAT_DISPLAY,
    )
  }

  return {
    minAmount,
    maxAmount,
    minAmountSelectedCurrency,
    maxAmountSelectedCurrency,
    /** The native balance cannot pay this send's network fee. */
    isGasInsufficient,
  }
}
