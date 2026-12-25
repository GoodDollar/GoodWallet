import { address, payments, Transaction } from "bitcoinjs-lib"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/chain/chains", () => ({
  AVAILABLE_CHAINS: new Map(),
  AVAILABLE_CHAINS_IDS: [],
}))

vi.mock("@/chain/provider/EVM/viemClients", () => ({}))

vi.mock("@/hooks/useTokenBalances/NormalizedAddressMap", () => ({
  NormalizedAddressMap: class extends Map {
    constructor(_family: string) {
      super()
    }
  },
}))

import { BITCOIN_FAMILY, DOGE_FAMILY } from "@/chain/types"
import { TxDirection } from "@/hooks/useLedger/types"
import { dogeNetwork } from "@/login/adapters/bitcoinNetworks"

import { getBitcoinProvider, UncertainBroadcastError } from "./bitcoinProvider"
import {
  broadcastPublicUtxoTx,
  fetchPublicRawTxHex,
  fetchPublicUtxoFee,
  fetchPublicUtxoHistory,
  fetchPublicUtxos,
} from "./publicApi"
import { isTransactionConfirmed } from "./utils"

describe("Bitcoin & Dogecoin public API helpers with backend fallback", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("fetches BTC history from mempool.space and normalizes direction and amount", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          txid: "abc123",
          status: { confirmed: true, block_time: 1700000000 },
          vin: [
            { prevout: { scriptpubkey_address: "sender", value: 150_000_000 } },
          ],
          vout: [
            { scriptpubkey_address: "btc-addr", value: 100_000_000 },
            { scriptpubkey_address: "sender", value: 49_000_000 },
          ],
        },
      ],
    })

    const txs = await fetchPublicUtxoHistory(BITCOIN_FAMILY, "btc-addr")
    expect(txs).toHaveLength(1)
    expect(txs?.[0]).toMatchObject({
      hash: "abc123",
      timestamp: 1700000000,
      from: "sender",
      to: "btc-addr",
      amount: "1.0",
      txDirection: TxDirection.INCOMING,
    })
  })

  it("uses public fee endpoints first and falls back to /api/chains/.../fee", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ fastestFee: 20, halfHourFee: 12, hourFee: 8 }),
    })

    const btcProvider = getBitcoinProvider(BITCOIN_FAMILY)
    expect(await btcProvider.getNetworkFeeSatsPerByte()).toBe(12)
    expect(fetchMock).toHaveBeenCalledWith(
      "https://mempool.space/api/v1/fees/recommended",
      expect.any(Object),
    )

    fetchMock.mockReset()
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://api.blockcypher.com/")) {
        return { ok: false, status: 429 }
      }
      return {
        ok: true,
        json: async () => ({ slow: 10, medium: 50, fast: 80 }),
      }
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    expect(await dogeProvider.getNetworkFeeSatsPerByte()).toBe(15)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/DOGE/fee",
      expect.any(Object),
    )
  })

  it("falls back to blockstream for fees when mempool fails", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://mempool.space/")) {
        return { ok: false, status: 503 }
      }
      if (url.startsWith("https://blockstream.info/")) {
        return {
          ok: true,
          json: async () => ({ "1": 15, "3": 10, "6": 6 }),
        }
      }
      return { ok: false }
    })

    const fee = await fetchPublicUtxoFee(BITCOIN_FAMILY)
    expect(fee).toEqual({ slow: 6, medium: 10, fast: 15 })
  })

  it("normalizes Esplora UTXOs without scientific notation", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [{ txid: "deadbeef", vout: 1, value: 10 }],
    })

    const utxos = await fetchPublicUtxos(BITCOIN_FAMILY, "btc-addr")
    expect(utxos).toEqual([
      {
        address: "btc-addr",
        txHash: "deadbeef",
        index: 1,
        value: "0.0000001",
      },
    ])
  })

  it("fetches raw tx hex (validated against txid) and broadcasts via Esplora for BTC", async () => {
    const sampleTx = new Transaction()
    sampleTx.version = 2
    sampleTx.addInput(Buffer.alloc(32, 1), 0)
    sampleTx.addOutput(
      Buffer.from("0014" + "00".repeat(20), "hex"),
      BigInt(1000),
    )
    const sampleHex = sampleTx.toHex()
    const sampleTxId = sampleTx.getId()

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        text: async () => sampleHex,
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => sampleTxId,
      })

    expect(await fetchPublicRawTxHex(BITCOIN_FAMILY, sampleTxId)).toBe(
      sampleHex,
    )
    expect(await broadcastPublicUtxoTx(BITCOIN_FAMILY, sampleHex)).toBe(
      sampleTxId,
    )
  })

  it("rejects raw tx hex that does not parse to the requested txHash", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => "abcd",
    })

    expect(
      await fetchPublicRawTxHex(BITCOIN_FAMILY, "deadbeef"),
    ).toBeUndefined()
  })

  it("returns undefined from BlockCypher UTXOs when hasMore is true", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        hasMore: true,
        txrefs: [{ tx_hash: "tx-1", tx_output_n: 0, value: 100000000 }],
      }),
    })

    expect(await fetchPublicUtxos(DOGE_FAMILY, "doge-addr")).toBeUndefined()
  })

  it("keeps coinbase mining reward transactions in history", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          txid: "coinbase-tx",
          status: { confirmed: true, block_time: 1700000000 },
          vin: [{}],
          vout: [{ scriptpubkey_address: "miner-addr", value: 625_000_000 }],
        },
      ],
    })

    const txs = await fetchPublicUtxoHistory(BITCOIN_FAMILY, "miner-addr")
    expect(txs).toHaveLength(1)
    expect(txs?.[0]).toMatchObject({
      hash: "coinbase-tx",
      from: "coinbase",
      to: "miner-addr",
      amount: "6.25",
      txDirection: TxDirection.INCOMING,
    })
  })

  it("paginates Esplora confirmed history beyond 25 transactions", async () => {
    const page1 = Array.from({ length: 25 }, (_, i) => ({
      txid: `tx-p1-${i}`,
      status: { confirmed: true, block_time: 1700000000 - i },
      vin: [{ prevout: { scriptpubkey_address: "sender", value: 100_000 } }],
      vout: [{ scriptpubkey_address: "btc-addr", value: 90_000 }],
    }))
    const page2 = Array.from({ length: 10 }, (_, i) => ({
      txid: `tx-p2-${i}`,
      status: { confirmed: true, block_time: 1699999000 - i },
      vin: [{ prevout: { scriptpubkey_address: "sender", value: 100_000 } }],
      vout: [{ scriptpubkey_address: "btc-addr", value: 90_000 }],
    }))

    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => page1 })
      .mockResolvedValueOnce({ ok: true, json: async () => page2 })

    const txs = await fetchPublicUtxoHistory(BITCOIN_FAMILY, "btc-addr")
    expect(txs).toHaveLength(35)
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://mempool.space/api/address/btc-addr/txs/chain/tx-p1-24",
      expect.any(Object),
    )
  })

  it("falls back to backend broadcast when public APIs fail", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://api.blockcypher.com/")) {
        return { ok: false, status: 429 }
      }
      if (url === "/api/chains/DOGE/transactions/broadcast") {
        return {
          ok: true,
          json: async () => ({ txId: "aabbccdd" }),
        }
      }
      if (url === "/api/chains/DOGE/transactions/aabbccdd?verbose=true") {
        return {
          ok: true,
          json: async () => ({ confirmations: 1 }),
        }
      }
      return { ok: false }
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    expect(await dogeProvider.broadcastTransaction("01000000")).toBe("aabbccdd")
  })

  it("returns undefined from BlockCypher history when next_inputs or next_outputs is present", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        txs: [
          {
            hash: "truncated-tx",
            confirmed: "2023-11-14T22:13:20Z",
            next_inputs:
              "https://api.blockcypher.com/v1/doge/main/txs/truncated-tx?instart=20",
            inputs: [],
            outputs: [],
          },
        ],
      }),
    })

    expect(
      await fetchPublicUtxoHistory(DOGE_FAMILY, "doge-addr"),
    ).toBeUndefined()
  })

  it("throws UncertainBroadcastError when public broadcast is uncertain and status is unavailable", async () => {
    const sampleTx = new Transaction()
    sampleTx.version = 2
    sampleTx.addInput(Buffer.alloc(32, 2), 0)
    sampleTx.addOutput(
      Buffer.from(`0014${"00".repeat(20)}`, "hex"),
      BigInt(1000),
    )
    const sampleHex = sampleTx.toHex()
    const sampleTxId = sampleTx.getId()

    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/txs/push")) {
        throw new Error("network timeout")
      }
      if (url === "/api/chains/DOGE/transactions/broadcast") {
        return { ok: false, status: 500 }
      }
      return { ok: false, status: 404 }
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    await expect(dogeProvider.broadcastTransaction(sampleHex)).rejects.toEqual(
      expect.objectContaining({
        name: "UncertainBroadcastError",
        txid: sampleTxId,
      }),
    )
    expect(UncertainBroadcastError).toBeDefined()
  })

  it("checks confirmation status via public API first and falls back to backend in order", async () => {
    const calledUrls: string[] = []
    fetchMock.mockImplementation(async (url: string) => {
      calledUrls.push(url)
      if (url.startsWith("https://")) {
        return { ok: false, status: 500 }
      }
      return {
        ok: true,
        json: async () => ({ confirmations: 2 }),
      }
    })

    expect(await isTransactionConfirmed("tx-1", BITCOIN_FAMILY)).toBe(true)
    expect(calledUrls[0]).toBe("https://mempool.space/api/tx/tx-1")
    expect(calledUrls[1]).toBe("https://blockstream.info/api/tx/tx-1")
    expect(calledUrls[2]).toBe(
      "https://api.blockcypher.com/v1/btc/main/txs/tx-1",
    )
    expect(calledUrls[3]).toBe("/api/chains/BTC/transactions/tx-1?verbose=true")
  })

  it("normalizes backend DOGE UTXO satoshi values to coin strings before raw-output verification", async () => {
    const hash = Buffer.alloc(20, 0x11)
    const { address: fromAddress } = payments.p2pkh({
      hash,
      network: dogeNetwork,
    })
    const { address: toAddress } = payments.p2pkh({
      hash: Buffer.alloc(20, 0x22),
      network: dogeNetwork,
    })
    if (!fromAddress || !toAddress)
      throw new Error("Failed to derive addresses")

    const prevTx = new Transaction()
    prevTx.version = 1
    prevTx.addInput(Buffer.alloc(32, 3), 0)
    const utxoSats = BigInt(500_000_000) // 5 DOGE
    prevTx.addOutput(address.toOutputScript(fromAddress, dogeNetwork), utxoSats)
    const prevTxHex = prevTx.toHex()
    const prevTxId = prevTx.getId()

    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://api.blockcypher.com/")) {
        return { ok: false, status: 429 }
      }
      if (url.startsWith(`/api/chains/DOGE/addresses/${fromAddress}/utxos`)) {
        // Backend schema returns integer satoshis for DOGE
        return {
          ok: true,
          json: async () => [
            {
              address: fromAddress,
              txHash: prevTxId,
              index: 0,
              value: Number(utxoSats),
            },
          ],
        }
      }
      if (url === `/api/chains/DOGE/transactions/${prevTxId}`) {
        return { ok: true, json: async () => prevTxHex }
      }
      return { ok: false, status: 404 }
    })

    const dogeProvider = getBitcoinProvider(DOGE_FAMILY)
    const psbt = await dogeProvider.createSendToPSBT(
      fromAddress,
      toAddress,
      BigInt(200_000_000), // 2 DOGE
      100,
    )
    expect(psbt.inputCount).toBe(1)
  })
})
