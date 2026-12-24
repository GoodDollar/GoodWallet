import { formatUnits } from "ethers"

import {
  BITCOIN_CHAIN_ID,
  BITCOIN_TESTNET_CHAIN_ID,
  DOGE_CHAIN_ID,
  DOGE_TESTNET_CHAIN_ID,
} from "@/chain/chain-ids"
import type { SUPPORTED_UTXO_FAMILIES } from "@/chain/provider/Bitcoin/types"
import {
  BITCOIN_FAMILY,
  BITCOIN_TESTNET_FAMILY,
  DOGE_FAMILY,
  DOGE_TESTNET_FAMILY,
} from "@/chain/types"
import { BITCOIN_NATIVE_ADDRESS } from "@/ethers-utils"
import { type Tx, TxDirection } from "@/hooks/useLedger/types"

const HEX_REGEX = /^[0-9a-fA-F]+$/

export type PublicUtxo = {
  address: string
  txHash: string
  index: number
  value: string
}

export type PublicNetworkFee = {
  slow: number
  medium: number
  fast?: number
}

export type NormalizedUtxoTx = {
  hash: string
  timestamp: number
  inputs: { address: string | null | undefined; value: number }[]
  outputs: { address: string | null | undefined; value: number }[]
}

export const getUtxoChainId = (family: SUPPORTED_UTXO_FAMILIES): number => {
  switch (family) {
    case BITCOIN_FAMILY:
      return BITCOIN_CHAIN_ID
    case BITCOIN_TESTNET_FAMILY:
      return BITCOIN_TESTNET_CHAIN_ID
    case DOGE_FAMILY:
      return DOGE_CHAIN_ID
    case DOGE_TESTNET_FAMILY:
      return DOGE_TESTNET_CHAIN_ID
  }
}

const getEsploraBaseUrls = (family: SUPPORTED_UTXO_FAMILIES): string[] => {
  if (family === BITCOIN_FAMILY) {
    return ["https://mempool.space/api", "https://blockstream.info/api"]
  }
  if (family === BITCOIN_TESTNET_FAMILY) {
    return [
      "https://mempool.space/testnet/api",
      "https://blockstream.info/testnet/api",
    ]
  }
  return []
}

const getBlockCypherBaseUrl = (
  family: SUPPORTED_UTXO_FAMILIES,
): string | undefined => {
  if (family === BITCOIN_FAMILY) {
    return "https://api.blockcypher.com/v1/btc/main"
  }
  if (family === DOGE_FAMILY) {
    return "https://api.blockcypher.com/v1/doge/main"
  }
  return undefined
}

export const normalizeUtxoTxToTx = (
  rawTx: NormalizedUtxoTx,
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Tx | null => {
  const lowerAddress = address.toLowerCase()
  const uniqueInputs = new Map<string, string>()

  for (const input of rawTx.inputs) {
    const inputAddress = input.address
    if (!inputAddress || input.value === 0) {
      continue
    }
    uniqueInputs.set(inputAddress.toLowerCase(), inputAddress)
  }

  const from =
    uniqueInputs.size > 1 ? "multiple" : uniqueInputs.values().next().value
  const txDirection = uniqueInputs.has(lowerAddress)
    ? TxDirection.OUTGOING
    : TxDirection.INCOMING

  let outputAmount = 0
  // Preserve original address casing as values while matching case-insensitively
  const uniqueOutputs = new Map<string, string>()
  for (const output of rawTx.outputs) {
    const outputAddress = output.address
    if (!outputAddress || output.value === 0) {
      continue
    }
    const lowerCaseOutputAddress = outputAddress.toLowerCase()

    if (txDirection === TxDirection.OUTGOING) {
      if (lowerCaseOutputAddress === lowerAddress) {
        continue
      }
    } else if (lowerCaseOutputAddress !== lowerAddress) {
      continue
    }
    uniqueOutputs.set(lowerCaseOutputAddress, outputAddress)
    outputAmount += output.value
  }

  const to = uniqueOutputs.has(lowerAddress)
    ? address
    : uniqueOutputs.size > 1
      ? "multiple"
      : uniqueOutputs.values().next().value

  if (!to || !from) {
    return null
  }

  const digits = Math.round(rawTx.timestamp).toString().length
  const timestamp =
    digits > 10 ? Math.round(rawTx.timestamp / 1000) : rawTx.timestamp

  return {
    chainId: getUtxoChainId(family),
    hash: rawTx.hash,
    amount: formatUnits(Math.round(outputAmount).toString(), 8),
    timestamp,
    from,
    to,
    tokenAddress: BITCOIN_NATIVE_ADDRESS,
    txDirection,
  }
}

const fetchEsploraHistory = async (
  baseUrl: string,
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<Tx[] | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/address/${address}/txs`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as unknown
    if (!Array.isArray(data)) return undefined

    const nowSec = Math.floor(Date.now() / 1000)
    const txs: Tx[] = []

    for (const item of data as {
      txid?: string
      status?: { block_time?: number }
      vin?: { prevout?: { scriptpubkey_address?: string; value?: number } }[]
      vout?: { scriptpubkey_address?: string; value?: number }[]
    }[]) {
      if (
        !item?.txid ||
        !Array.isArray(item.vin) ||
        !Array.isArray(item.vout)
      ) {
        continue
      }

      const normalized = normalizeUtxoTxToTx(
        {
          hash: item.txid,
          timestamp:
            typeof item.status?.block_time === "number"
              ? item.status.block_time
              : nowSec,
          inputs: item.vin.map((vin) => ({
            address: vin.prevout?.scriptpubkey_address,
            value:
              typeof vin.prevout?.value === "number" ? vin.prevout.value : 0,
          })),
          outputs: item.vout.map((vout) => ({
            address: vout.scriptpubkey_address,
            value: typeof vout.value === "number" ? vout.value : 0,
          })),
        },
        family,
        address,
      )

      if (normalized) {
        txs.push(normalized)
      }
    }

    return txs
  } catch {
    return undefined
  }
}

const fetchBlockCypherHistory = async (
  baseUrl: string,
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<Tx[] | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/addrs/${address}/full?limit=50`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as {
      txs?: {
        hash?: string
        confirmed?: string
        received?: string
        inputs?: { addresses?: string[]; output_value?: number }[]
        outputs?: { addresses?: string[]; value?: number }[]
      }[]
    }
    if (!Array.isArray(data?.txs)) return undefined

    const nowSec = Math.floor(Date.now() / 1000)
    const txs: Tx[] = []

    for (const item of data.txs) {
      if (
        !item?.hash ||
        !Array.isArray(item.inputs) ||
        !Array.isArray(item.outputs)
      ) {
        continue
      }

      const dateStr = item.confirmed ?? item.received
      const parsedMs = dateStr ? Date.parse(dateStr) : Number.NaN
      const timestamp = Number.isFinite(parsedMs)
        ? Math.floor(parsedMs / 1000)
        : nowSec

      const normalized = normalizeUtxoTxToTx(
        {
          hash: item.hash,
          timestamp,
          inputs: item.inputs.map((inp) => ({
            address: inp.addresses?.[0],
            value: typeof inp.output_value === "number" ? inp.output_value : 0,
          })),
          outputs: item.outputs.map((out) => ({
            address: out.addresses?.[0],
            value: typeof out.value === "number" ? out.value : 0,
          })),
        },
        family,
        address,
      )

      if (normalized) {
        txs.push(normalized)
      }
    }

    return txs
  } catch {
    return undefined
  }
}

export const fetchPublicUtxoHistory = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<Tx[] | undefined> => {
  for (const baseUrl of getEsploraBaseUrls(family)) {
    const txs = await fetchEsploraHistory(baseUrl, family, address)
    if (txs !== undefined) {
      return txs
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return fetchBlockCypherHistory(blockCypherUrl, family, address)
  }

  return undefined
}

const fetchMempoolFee = async (
  baseUrl: string,
): Promise<PublicNetworkFee | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/v1/fees/recommended`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as {
      fastestFee?: number
      halfHourFee?: number
      hourFee?: number
    }
    if (typeof data.halfHourFee !== "number") return undefined

    return {
      slow: typeof data.hourFee === "number" ? data.hourFee : data.halfHourFee,
      medium: data.halfHourFee,
      fast:
        typeof data.fastestFee === "number"
          ? data.fastestFee
          : data.halfHourFee,
    }
  } catch {
    return undefined
  }
}

const fetchBlockstreamFee = async (
  baseUrl: string,
): Promise<PublicNetworkFee | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/fee-estimates`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as Record<string, number>
    const medium = data["3"] ?? data["6"] ?? data["1"]
    if (typeof medium !== "number" || !Number.isFinite(medium)) {
      return undefined
    }
    const slow = typeof data["6"] === "number" ? data["6"] : medium
    const fast = typeof data["1"] === "number" ? data["1"] : medium

    return { slow, medium, fast }
  } catch {
    return undefined
  }
}

const fetchBlockCypherFee = async (
  baseUrl: string,
): Promise<PublicNetworkFee | undefined> => {
  try {
    const res = await fetch(baseUrl, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as {
      low_fee_per_kb?: number
      medium_fee_per_kb?: number
      high_fee_per_kb?: number
    }
    if (typeof data.medium_fee_per_kb !== "number") return undefined

    const medium = data.medium_fee_per_kb / 1000
    const slow =
      typeof data.low_fee_per_kb === "number"
        ? data.low_fee_per_kb / 1000
        : medium
    const fast =
      typeof data.high_fee_per_kb === "number"
        ? data.high_fee_per_kb / 1000
        : medium

    return { slow, medium, fast }
  } catch {
    return undefined
  }
}

export const fetchPublicUtxoFee = async (
  family: SUPPORTED_UTXO_FAMILIES,
): Promise<PublicNetworkFee | undefined> => {
  const esploraUrls = getEsploraBaseUrls(family)
  for (const baseUrl of esploraUrls) {
    const fee = baseUrl.includes("mempool.space")
      ? await fetchMempoolFee(baseUrl)
      : await fetchBlockstreamFee(baseUrl)
    if (fee) {
      return fee
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return fetchBlockCypherFee(blockCypherUrl)
  }

  return undefined
}

const fetchEsploraUtxos = async (
  baseUrl: string,
  address: string,
): Promise<PublicUtxo[] | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/address/${address}/utxo`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as unknown
    if (!Array.isArray(data)) return undefined

    const utxos: PublicUtxo[] = []
    for (const item of data as {
      txid?: string
      vout?: number
      value?: number
    }[]) {
      if (
        typeof item?.txid !== "string" ||
        typeof item?.vout !== "number" ||
        typeof item?.value !== "number"
      ) {
        return undefined
      }
      utxos.push({
        address,
        txHash: item.txid,
        index: item.vout,
        value: formatUnits(BigInt(Math.round(item.value)), 8),
      })
    }

    return utxos
  } catch {
    return undefined
  }
}

const fetchBlockCypherUtxos = async (
  baseUrl: string,
  address: string,
): Promise<PublicUtxo[] | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/addrs/${address}?unspentOnly=true`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as {
      txrefs?: {
        tx_hash?: string
        tx_output_n?: number
        value?: number
        spent?: boolean
      }[]
      unconfirmed_txrefs?: {
        tx_hash?: string
        tx_output_n?: number
        value?: number
        spent?: boolean
      }[]
    }

    const refs = [
      ...(Array.isArray(data.txrefs) ? data.txrefs : []),
      ...(Array.isArray(data.unconfirmed_txrefs)
        ? data.unconfirmed_txrefs
        : []),
    ]

    const utxos: PublicUtxo[] = []
    for (const ref of refs) {
      if (ref.spent === true) continue
      if (
        typeof ref.tx_hash !== "string" ||
        typeof ref.tx_output_n !== "number" ||
        typeof ref.value !== "number"
      ) {
        return undefined
      }
      utxos.push({
        address,
        txHash: ref.tx_hash,
        index: ref.tx_output_n,
        value: formatUnits(BigInt(Math.round(ref.value)), 8),
      })
    }

    return utxos
  } catch {
    return undefined
  }
}

export const fetchPublicUtxos = async (
  family: SUPPORTED_UTXO_FAMILIES,
  address: string,
): Promise<PublicUtxo[] | undefined> => {
  for (const baseUrl of getEsploraBaseUrls(family)) {
    const utxos = await fetchEsploraUtxos(baseUrl, address)
    if (utxos !== undefined) {
      return utxos
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return fetchBlockCypherUtxos(blockCypherUrl, address)
  }

  return undefined
}

const fetchEsploraRawTxHex = async (
  baseUrl: string,
  txHash: string,
): Promise<string | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/tx/${txHash}/hex`, {
      headers: { Accept: "text/plain" },
    })
    if (!res.ok) return undefined

    const hex = (await res.text()).trim()
    return HEX_REGEX.test(hex) ? hex : undefined
  } catch {
    return undefined
  }
}

const fetchBlockCypherRawTxHex = async (
  baseUrl: string,
  txHash: string,
): Promise<string | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/txs/${txHash}?includeHex=true`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as { hex?: string }
    const hex = data.hex?.trim()
    return hex && HEX_REGEX.test(hex) ? hex : undefined
  } catch {
    return undefined
  }
}

export const fetchPublicRawTxHex = async (
  family: SUPPORTED_UTXO_FAMILIES,
  txHash: string,
): Promise<string | undefined> => {
  for (const baseUrl of getEsploraBaseUrls(family)) {
    const hex = await fetchEsploraRawTxHex(baseUrl, txHash)
    if (hex) {
      return hex
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return fetchBlockCypherRawTxHex(blockCypherUrl, txHash)
  }

  return undefined
}

const broadcastEsploraTx = async (
  baseUrl: string,
  txHex: string,
): Promise<string | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/tx`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: txHex,
    })
    if (!res.ok) return undefined

    const txid = (await res.text()).trim()
    return HEX_REGEX.test(txid) ? txid : undefined
  } catch {
    return undefined
  }
}

const broadcastBlockCypherTx = async (
  baseUrl: string,
  txHex: string,
): Promise<string | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/txs/push`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ tx: txHex }),
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as { tx?: { hash?: string } }
    const txid = data.tx?.hash?.trim()
    return txid && HEX_REGEX.test(txid) ? txid : undefined
  } catch {
    return undefined
  }
}

export const broadcastPublicUtxoTx = async (
  family: SUPPORTED_UTXO_FAMILIES,
  txHex: string,
): Promise<string | undefined> => {
  for (const baseUrl of getEsploraBaseUrls(family)) {
    const txid = await broadcastEsploraTx(baseUrl, txHex)
    if (txid) {
      return txid
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return broadcastBlockCypherTx(blockCypherUrl, txHex)
  }

  return undefined
}

const fetchEsploraTxConfirmed = async (
  baseUrl: string,
  txHash: string,
): Promise<boolean | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/tx/${txHash}/status`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as { confirmed?: boolean }
    return typeof data.confirmed === "boolean" ? data.confirmed : undefined
  } catch {
    return undefined
  }
}

const fetchBlockCypherTxConfirmed = async (
  baseUrl: string,
  txHash: string,
): Promise<boolean | undefined> => {
  try {
    const res = await fetch(`${baseUrl}/txs/${txHash}`, {
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return undefined

    const data = (await res.json()) as { confirmations?: number }
    return typeof data.confirmations === "number"
      ? data.confirmations >= 1
      : undefined
  } catch {
    return undefined
  }
}

export const fetchPublicTxConfirmed = async (
  family: SUPPORTED_UTXO_FAMILIES,
  txHash: string,
): Promise<boolean | undefined> => {
  for (const baseUrl of getEsploraBaseUrls(family)) {
    const confirmed = await fetchEsploraTxConfirmed(baseUrl, txHash)
    if (confirmed !== undefined) {
      return confirmed
    }
  }

  const blockCypherUrl = getBlockCypherBaseUrl(family)
  if (blockCypherUrl) {
    return fetchBlockCypherTxConfirmed(blockCypherUrl, txHash)
  }

  return undefined
}
