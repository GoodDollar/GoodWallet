import { z } from "zod"

import { NormalizedAddressMap } from "@/hooks/useTokenBalances/NormalizedAddressMap"

const TokenBalancesResponse = z.object({
  result: z.object({
    tokenBalances: z.array(
      z.object({
        contractAddress: z.string(),
        tokenBalance: z.string().nullable().optional(),
        error: z.unknown().optional(),
      }),
    ),
  }),
})

type Address = string

export type AlchemyBalancesResult = {
  balances: Map<Address, string>
  failedTokens: Address[]
  resolvedTokens: Address[]
}

export async function getTokenBalancesWithFailures(
  rpcUrl: string,
  address: string,
  trackedTokens: ReadonlySet<string>,
): Promise<AlchemyBalancesResult> {
  // On proprietary-method failure, the caller has a standard multicall path.
  // A single bounded request is preferable to retrying the same endpoint for
  // several seconds before trying working public RPCs.
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "alchemy_getTokenBalances",
      params: [address],
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) {
    throw new Error(`Alchemy balance HTTP ${response.status}`)
  }
  const parsed = TokenBalancesResponse.safeParse(await response.json())
  if (!parsed.success) throw new Error("Invalid Alchemy balance response")

  const balances = new NormalizedAddressMap<Address, string>("EVM")
  const failedTokens: Address[] = []
  const resolvedTokens: Address[] = []
  for (const balance of parsed.data.result.tokenBalances) {
    if (!trackedTokens.has(balance.contractAddress.toLowerCase())) continue
    if (balance.error || balance.tokenBalance == null) {
      console.warn(
        `Skipping Alchemy balance for ${balance.contractAddress}: ${balance.error ?? "missing balance"}`,
      )
      failedTokens.push(balance.contractAddress)
      continue
    }
    resolvedTokens.push(balance.contractAddress)
    if (BigInt(balance.tokenBalance) > BigInt(0)) {
      balances.set(balance.contractAddress, balance.tokenBalance)
    }
  }
  return { balances, failedTokens, resolvedTokens }
}

export async function getTokenBalances(
  rpcUrl: string,
  address: string,
  trackedTokens: ReadonlySet<string>,
): Promise<Map<Address, string>> {
  const { balances } = await getTokenBalancesWithFailures(
    rpcUrl,
    address,
    trackedTokens,
  )
  return balances
}
