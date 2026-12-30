import type { FixedNumber } from "ethers"
import { chunked, imap, izip } from "itertools"
import { type Address, encodeFunctionData, erc20Abi, parseAbi } from "viem"

import { isNativeToken, parseAmountBytes } from "ethers-utils"
import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import { EVM_FAMILY } from "@/chain/types"
import { NormalizedAddressMap } from "@/hooks/useTokenBalances/NormalizedAddressMap"

import { getPublicFirstViemClient, getViemClient } from "./viemClients"

const MULTICALL_MAX_CALLS = 100
const MULTICALL_ABI = parseAbi([
  "function tryBlockAndAggregate(bool requireSuccess, (address target, bytes callData)[] calls) view returns (uint256 blockNumber, bytes32 blockHash, (bool success, bytes returnData)[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
])

export type MulticallBalancesResult = {
  balances: NormalizedAddressMap<string, FixedNumber>
  failedTokens: string[]
}

export async function getAmountsWithFailures(
  chainId: number,
  tokens: ReadonlyMap<string, { readonly decimals: number }>,
  walletAddress: string,
  rpcUrl?: string,
): Promise<MulticallBalancesResult> {
  const multicallAddress =
    AVAILABLE_EVM_CHAINS.get(chainId)?.contracts?.multicall3?.address
  if (!multicallAddress) {
    throw new Error(`No multicall address found for chain id ${chainId}`)
  }
  const client = rpcUrl
    ? await getViemClient(chainId, rpcUrl)
    : await getPublicFirstViemClient(chainId)
  const callData = imap(tokens.keys(), (tokenAddress) =>
    isNativeToken(tokenAddress)
      ? {
          target: multicallAddress,
          callData: encodeFunctionData({
            abi: MULTICALL_ABI,
            functionName: "getEthBalance",
            args: [walletAddress as Address],
          }),
        }
      : {
          target: tokenAddress as Address,
          callData: encodeFunctionData({
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [walletAddress as Address],
          }),
        },
  )
  const chunks = chunked(callData, MULTICALL_MAX_CALLS)
  const tokenChunks = chunked(tokens.keys(), MULTICALL_MAX_CALLS)
  const balances = new NormalizedAddressMap<string, FixedNumber>(EVM_FAMILY)
  const failedTokens: string[] = []

  const successfulReads = await Promise.all(
    imap(izip(chunks, tokenChunks), async ([calls, tokenAddresses]) => {
      const [, , results] = await client.readContract({
        address: multicallAddress,
        abi: MULTICALL_ABI,
        functionName: "tryBlockAndAggregate",
        args: [false, calls],
      })
      if (results.length !== calls.length) {
        throw new Error(`Incomplete multicall response on chain ${chainId}`)
      }

      let successfulReads = 0
      for (let i = 0; i < calls.length; i += 1) {
        const tokenAddress = tokenAddresses[i]
        const { success, returnData } = results[i]
        if (!success || returnData.length < 66) {
          console.error(
            `Error retrieving balance for token address ${tokenAddress}`,
          )
          failedTokens.push(tokenAddress)
          continue
        }
        successfulReads += 1
        const rawBalance = returnData.substring(0, 66)
        if (BigInt(rawBalance) === BigInt(0)) continue
        balances.set(
          tokenAddress,
          parseAmountBytes(
            rawBalance,
            tokens.get(tokenAddress)?.decimals,
            false,
          ),
        )
      }
      return successfulReads
    }),
  )

  // Only fail when every token read failed, not when one chunk contains
  // only reverting tokens (e.g. a final one-token chunk).
  if (tokens.size > 0 && successfulReads.every((count) => count === 0)) {
    throw new Error(`No successful balance reads on chain ${chainId}`)
  }
  return { balances, failedTokens }
}

export async function getAmounts(
  chainId: number,
  tokens: ReadonlyMap<string, { readonly decimals: number }>,
  walletAddress: string,
): Promise<NormalizedAddressMap<string, FixedNumber>> {
  const { balances } = await getAmountsWithFailures(
    chainId,
    tokens,
    walletAddress,
  )
  return balances
}
