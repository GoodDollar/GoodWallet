import type { FixedNumber } from "ethers"
import {
  Client,
  dropsToXrp,
  isValidAddress,
  type Payment,
  type SubmittableTransaction,
  xrpToDrops,
} from "xrpl"

import { XRP_CHAIN_ID, XRP_TESTNET_CHAIN_ID } from "@/chain/chain-ids"
import { XRP_FAMILY, XRP_TESTNET_FAMILY } from "@/chain/types"
import { config } from "@/config"
import { parseAmount, XRP_NATIVE_ADDRESS } from "@/ethers-utils"
import { type Tx, TxDirection } from "@/hooks/useLedger/types"
import { NormalizedAddressMap } from "@/hooks/useTokenBalances/NormalizedAddressMap"

import type { Fees, SUPPORTED_XRP_FAMILIES, XRPProvider } from "./types"

// Ripple epoch starts at 2000-01-01T00:00:00Z (seconds offset from Unix epoch)
const RIPPLE_EPOCH_OFFSET = 946684800

const isAccountNotFoundError = (error: unknown): boolean => {
  if (
    error instanceof Error &&
    error.message.startsWith("Account not found.")
  ) {
    return true
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof (error as { data?: unknown }).data === "object" &&
    (error as { data?: { error?: unknown } }).data?.error === "actNotFound"
  )
}

type XrplTxEntry = {
  validated?: boolean
  hash?: string
  close_time_iso?: string
  meta?: {
    TransactionResult?: string
    delivered_amount?: unknown
  }
  tx?: Record<string, unknown>
  tx_json?: Record<string, unknown>
}

export const parseXrplAccountTransactions = (
  transactions: XrplTxEntry[],
  chainId: number,
  address: string,
): Tx[] => {
  const parsed: Tx[] = []

  for (const entry of transactions) {
    if (entry.validated === false) continue
    if (
      entry.meta?.TransactionResult &&
      entry.meta.TransactionResult !== "tesSUCCESS"
    ) {
      continue
    }

    const tx = entry.tx ?? entry.tx_json
    if (!tx || tx.TransactionType !== "Payment") continue

    const hash =
      typeof entry.hash === "string"
        ? entry.hash
        : typeof tx.hash === "string"
          ? tx.hash
          : undefined
    const account = typeof tx.Account === "string" ? tx.Account : undefined
    const destination =
      typeof tx.Destination === "string" ? tx.Destination : undefined

    let timestamp: number | undefined
    if (typeof tx.date === "number") {
      timestamp = tx.date + RIPPLE_EPOCH_OFFSET
    } else if (typeof entry.close_time_iso === "string") {
      const parsedMs = Date.parse(entry.close_time_iso)
      if (Number.isFinite(parsedMs)) {
        timestamp = Math.floor(parsedMs / 1000)
      }
    }

    let rawAmount: string | undefined
    if (entry.meta && "delivered_amount" in entry.meta) {
      const delivered = entry.meta.delivered_amount
      if (typeof delivered === "string" && delivered !== "unavailable") {
        rawAmount = delivered
      }
    } else {
      rawAmount =
        typeof tx.Amount === "string"
          ? tx.Amount
          : typeof tx.DeliverMax === "string"
            ? tx.DeliverMax
            : undefined
    }

    if (
      !hash ||
      !account ||
      !destination ||
      timestamp === undefined ||
      !rawAmount
    ) {
      continue
    }

    // account_tx includes payments that touch the account's DEX offers even when
    // neither Account nor Destination is this wallet.
    if (account !== address && destination !== address) {
      continue
    }

    parsed.push({
      chainId,
      hash,
      amount: String(dropsToXrp(rawAmount)),
      timestamp,
      from: account,
      to: destination,
      tokenAddress: XRP_NATIVE_ADDRESS,
      txDirection:
        destination === address ? TxDirection.INCOMING : TxDirection.OUTGOING,
    })
  }

  return parsed
}

/**
 * XRP accounts MUST have at least 1 XRP in their balance to be considered active accounts.
 * In case the user does not have at least 1 XRP, functions like account_info will fail stating that the
 * account was not found, this is intended and normal behaviour
 */
export const getXrpProvider = (family: SUPPORTED_XRP_FAMILIES): XRPProvider => {
  const client = new Client(urlByFamily(family))

  return {
    family,
    DUST_AMOUNT: Number(xrpToDrops(0.00001)),
    getAddressForName: async (_name: string) => Promise.resolve(null),
    getNameForAddress: async (_name: string) => Promise.resolve(null),
    isValidAddress: isValidAddress,
    getAmounts: async (_, tokensOfChain, address) => {
      const amountsForChain = new NormalizedAddressMap<string, FixedNumber>(
        family,
      )
      try {
        await client.connect()
        const [accountInfo, serverInfo] = await Promise.all([
          client.request({
            command: "account_info",
            account: address,
            ledger_index: "validated",
          }),
          client.request({
            command: "server_info",
          }),
        ])
        const {
          result: { account_data },
        } = accountInfo
        const {
          result: {
            info: { validated_ledger },
          },
        } = serverInfo

        if (validated_ledger === undefined) {
          throw new Error(`validated_ledger cannot be null`)
        }

        const xrpNative = tokensOfChain.native
        const accountBalance = dropsToXrp(account_data.Balance)

        if (xrpNative) {
          const amount = parseAmount(accountBalance)
          amountsForChain.set(xrpNative.address, amount)
        }
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Account not found.")) {
          // Do nothing as an account
          // doesn't exist before it's funded with 1 XRP
        } else {
          console.error("xrp getAmounts", e)
        }
      }

      return amountsForChain
    },
    getTransactions: async (chainId, address) => {
      try {
        await client.connect()
        const response = await client.request({
          command: "account_tx",
          account: address,
          ledger_index_min: -1,
          ledger_index_max: -1,
          limit: 50,
        })
        const transactions = response.result
          .transactions as unknown as XrplTxEntry[]
        return parseXrplAccountTransactions(transactions, chainId, address)
      } catch (error) {
        if (isAccountNotFoundError(error)) {
          return []
        }
        console.warn("xrp public account_tx failed, falling back to API", error)
      }

      try {
        const targetFamily =
          chainId === XRP_CHAIN_ID ? XRP_FAMILY : XRP_TESTNET_FAMILY
        const res = await fetch(
          `/api/chains/${targetFamily}/addresses/${address}/history`,
        )
        if (res.status === 200) {
          const resParsed = (await res.json()) as Tx[]
          return resParsed
        }
        return []
      } catch (error) {
        console.error(error)
      }
      return []
    },
    getNetworkFee: async () => {
      await client.connect()
      const {
        result: {
          info: { validated_ledger, load_factor },
        },
      } = await client.request({
        command: "server_info",
      })
      if (!validated_ledger || !load_factor) {
        throw new Error("Could not find base fee for XRP")
      }
      return { baseFee: validated_ledger.base_fee_xrp, loadFactor: load_factor }
    },
    createNativeSendTransaction: async (
      from: string,
      to: string,
      amountInXrp: string,
      fees?: Fees,
    ) => {
      const tx: SubmittableTransaction = {
        TransactionType: "Payment",
        Account: from,
        Amount: xrpToDrops(Number(amountInXrp)),
        Destination: to,
      }
      if (fees) {
        tx.Fee = xrpToDrops(fees.baseFee * fees.loadFactor).toString()
      }
      const prepared = await client.autofill(tx)
      return prepared
    },
    broadcastTransaction: async (tx: { tx_blob: string; hash: string }) => {
      await client.connect()
      return await client.submitAndWait<Payment>(tx.tx_blob)
    },
  }
}

export const urlByFamily = (family: SUPPORTED_XRP_FAMILIES) => {
  switch (family) {
    case XRP_FAMILY:
      return config.xrpRpcUrls[XRP_CHAIN_ID]
    case XRP_TESTNET_FAMILY:
      return config.xrpRpcUrls[XRP_TESTNET_CHAIN_ID]
    default:
      throw new Error(`Family not supported`)
  }
}
