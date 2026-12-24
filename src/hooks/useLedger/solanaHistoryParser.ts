import { lamportsToSol } from "gill"
import {
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "gill/programs/token"
import { z } from "zod"

import { SOLANA_NATIVE_ADDRESS } from "@/ethers-utils"

import { type Tx, TxDirection } from "./types"

const PUBLIC_SOLANA_RPC_URLS: Record<string, string> = {
  mainnet: "https://api.mainnet-beta.solana.com",
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
  testnet: "https://api.testnet.solana.com",
}

export const resolveSolanaRpcUrl = (urlOrMoniker: string): string =>
  PUBLIC_SOLANA_RPC_URLS[urlOrMoniker] ?? urlOrMoniker

const SigRespSchema = z.object({
  result: z.array(
    z.object({
      signature: z.string(),
      blockTime: z.number().nullable(),
      err: z.unknown().nullable(),
    }),
  ),
})

const TokenBalanceSchema = z.object({
  mint: z.string(),
  owner: z.string(),
  uiTokenAmount: z.object({
    uiAmountString: z.string(),
  }),
})

const MetaSchema = z.object({
  fee: z.number(),
  preBalances: z.array(z.number()),
  postBalances: z.array(z.number()),
  preTokenBalances: z.array(TokenBalanceSchema).default([]),
  postTokenBalances: z.array(TokenBalanceSchema).default([]),
})

const AccountKeySchema = z.object({
  pubkey: z.string(),
})

const InstructionInfoSchema = z.object({
  source: z.string().optional(),
  destination: z.string().optional(),
  mint: z.string().optional(),
})

const ParsedInstructionSchema = z.object({
  type: z.string(),
  info: InstructionInfoSchema.optional(),
})

const InstructionSchema = z.object({
  programId: z.string().optional(),
  parsed: z.union([ParsedInstructionSchema, z.string()]).optional(),
})

const TransactionMessageSchema = z.object({
  accountKeys: z.array(AccountKeySchema).min(1),
  instructions: z.array(InstructionSchema).default([]),
})

const TransactionSchema = z.object({
  signatures: z.array(z.string()).min(1),
  message: TransactionMessageSchema,
})

const TransactionDataSchema = z.object({
  meta: MetaSchema,
  blockTime: z.number(),
  transaction: TransactionSchema,
})

const TxRespSchema = z.object({
  result: TransactionDataSchema.nullable(),
})

type SigEntry = z.infer<typeof SigRespSchema>["result"][number]
type TokenBalance = z.infer<typeof TokenBalanceSchema>
type Instruction = z.infer<typeof InstructionSchema>
type TransactionData = z.infer<typeof TransactionDataSchema>

const SOLANA_RPC_TIMEOUT_MS = 8_000

const fetchSolanaJson = async (rpcUrl: string, body: unknown) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SOLANA_RPC_TIMEOUT_MS)
  try {
    const resp = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!resp.ok) return null
    return await resp.json()
  } finally {
    clearTimeout(timer)
  }
}

const fetchSigs = async (
  rpcUrl: string,
  address: string,
): Promise<SigEntry[] | null> => {
  try {
    const json = await fetchSolanaJson(rpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "getSignaturesForAddress",
      params: [address, { limit: 50 }],
    })
    if (json === null) return null

    const parsed = SigRespSchema.safeParse(json)
    return parsed.success ? parsed.data.result.filter((tx) => !tx.err) : null
  } catch (error) {
    console.error("Failed to fetch signatures:", error)
    return null
  }
}

const fetchTx = async (
  rpcUrl: string,
  signature: string,
): Promise<TransactionData | null> => {
  try {
    const json = await fetchSolanaJson(rpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [
        signature,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
      ],
    })
    if (json === null) return null

    const parsed = TxRespSchema.safeParse(json)
    return parsed.success ? parsed.data.result : null
  } catch (error) {
    console.error("Failed to fetch transaction:", error)
    return null
  }
}

export const fetchSolanaTransactionsFromRpc = async (
  rpcUrl: string,
  chainId: number,
  address: string,
  options?: { concurrency?: number; strict?: boolean },
): Promise<Tx[] | null> => {
  const sigs = await fetchSigs(rpcUrl, address)
  if (sigs === null) {
    return options?.strict ? null : []
  }

  if (sigs.length === 0) {
    return []
  }

  const concurrency = options?.concurrency ?? sigs.length
  const strict = options?.strict ?? false
  const txs: (TransactionData | null)[] = new Array(sigs.length).fill(null)

  let nextIndex = 0
  let failed = false

  const worker = async () => {
    while (!failed && nextIndex < sigs.length) {
      const currentIndex = nextIndex
      nextIndex += 1
      const tx = await fetchTx(rpcUrl, sigs[currentIndex].signature)
      if (tx === null && strict) {
        failed = true
        return
      }
      txs[currentIndex] = tx
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, sigs.length))
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  if (failed) {
    return null
  }

  return txs.flatMap((tx) => parseSolanaTx(tx, chainId, address))
}

const getUserTokenMintsWithChanges = (
  preTokenBalances: TokenBalance[],
  postTokenBalances: TokenBalance[],
  userAddress: string,
): Set<string> => {
  const parseAmount = (str?: string) => Number.parseFloat(str ?? "0")
  const mints = new Set<string>()

  const preBalanceMap = new Map<string, number>()
  for (const balance of preTokenBalances) {
    if (balance.owner === userAddress) {
      preBalanceMap.set(
        balance.mint,
        parseAmount(balance.uiTokenAmount.uiAmountString),
      )
    }
  }

  for (const balance of postTokenBalances) {
    if (balance.owner === userAddress) {
      const postAmount = parseAmount(balance.uiTokenAmount.uiAmountString)
      const preAmount = preBalanceMap.get(balance.mint) ?? 0

      if (postAmount !== preAmount) {
        mints.add(balance.mint)
      }
    }
  }

  for (const [mint, preAmount] of preBalanceMap) {
    if (
      preAmount !== 0 &&
      !postTokenBalances.some((b) => b.owner === userAddress && b.mint === mint)
    ) {
      mints.add(mint)
    }
  }

  return mints
}

const calculateSolBalanceDelta = (
  preBalances: number[],
  postBalances: number[],
  accountKeys: z.infer<typeof AccountKeySchema>[],
  userAddress: string,
  fee: number,
): { amount: string; isOutgoing: boolean } | null => {
  const userIndex = accountKeys.findIndex(
    ({ pubkey }) => pubkey === userAddress,
  )
  if (userIndex === -1) return null

  const pre = preBalances[userIndex] ?? 0
  const post = postBalances[userIndex] ?? 0
  const change = post - pre

  if (change === 0) return null

  const isOutgoing = change < 0
  const absoluteChange = Math.abs(change)
  const actualTransfer = isOutgoing ? absoluteChange - fee : absoluteChange

  if (actualTransfer <= 0) return null

  return {
    amount: lamportsToSol(BigInt(actualTransfer)),
    isOutgoing,
  }
}

const calculateSplBalanceDelta = (
  mint: string,
  preTokenBalances: TokenBalance[],
  postTokenBalances: TokenBalance[],
  userAddress: string,
): { amount: string; isOutgoing: boolean } => {
  const parseAmount = (str?: string) => Number.parseFloat(str ?? "0")

  const preToken = preTokenBalances.find(
    (b) => b.owner === userAddress && b.mint === mint,
  )
  const postToken = postTokenBalances.find(
    (b) => b.owner === userAddress && b.mint === mint,
  )

  const pre = parseAmount(preToken?.uiTokenAmount.uiAmountString)
  const post = parseAmount(postToken?.uiTokenAmount.uiAmountString)
  const change = post - pre

  return {
    amount: Math.abs(change).toString(),
    isOutgoing: change < 0,
  }
}

const findSolTransferInstruction = (
  instructions: Instruction[],
): Instruction | undefined => {
  return instructions.find(
    (ix) =>
      ix.programId === SOLANA_NATIVE_ADDRESS &&
      typeof ix.parsed === "object" &&
      ix.parsed?.type === "transfer",
  )
}

const findSplTransferInstruction = (
  instructions: Instruction[],
  mint: string,
): Instruction | undefined => {
  return instructions.find(
    (ix) =>
      (ix.programId === TOKEN_PROGRAM_ADDRESS ||
        ix.programId === TOKEN_2022_PROGRAM_ADDRESS) &&
      typeof ix.parsed === "object" &&
      (ix.parsed?.type === "transfer" ||
        ix.parsed?.type === "transferChecked") &&
      ix.parsed?.info?.mint === mint,
  )
}

const extractCounterparty = (
  instruction: Instruction | undefined,
): { source: string; destination: string } => {
  const info =
    typeof instruction?.parsed === "object"
      ? instruction.parsed?.info
      : undefined
  return {
    source: info?.source ?? "",
    destination: info?.destination ?? "",
  }
}

export const parseSolanaTx = (
  tx: TransactionData | null,
  chainId: number,
  userAddress: string,
): Tx[] => {
  if (!tx) return []

  try {
    const balanceChanges: {
      amount: string
      isOutgoing: boolean
      tokenAddress: string
      from: string
      to: string
    }[] = []

    const { instructions, accountKeys } = tx.transaction.message
    const {
      preBalances,
      postBalances,
      preTokenBalances,
      postTokenBalances,
      fee,
    } = tx.meta

    const solDelta = calculateSolBalanceDelta(
      preBalances,
      postBalances,
      accountKeys,
      userAddress,
      fee,
    )

    if (solDelta) {
      const solInstruction = findSolTransferInstruction(instructions)
      const { source, destination } = extractCounterparty(solInstruction)

      balanceChanges.push({
        ...solDelta,
        tokenAddress: SOLANA_NATIVE_ADDRESS,
        from: source,
        to: destination,
      })
    }

    const involvedMints = getUserTokenMintsWithChanges(
      preTokenBalances,
      postTokenBalances,
      userAddress,
    )

    for (const mint of involvedMints) {
      const splDelta = calculateSplBalanceDelta(
        mint,
        preTokenBalances,
        postTokenBalances,
        userAddress,
      )
      const splInstruction = findSplTransferInstruction(instructions, mint)
      const { source, destination } = extractCounterparty(splInstruction)

      balanceChanges.push({
        ...splDelta,
        tokenAddress: mint,
        from: source,
        to: destination,
      })
    }

    return balanceChanges.map(
      ({ amount, isOutgoing, tokenAddress, from, to }) => ({
        chainId,
        hash: tx.transaction.signatures[0],
        timestamp: tx.blockTime,
        from,
        to,
        amount,
        tokenAddress,
        method: isOutgoing ? "Sent" : "Received",
        txDirection: isOutgoing ? TxDirection.OUTGOING : TxDirection.INCOMING,
      }),
    )
  } catch (error) {
    console.error("Failed to parse transaction:", error)
    return []
  }
}
