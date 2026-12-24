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

import { getBitcoinProvider } from "./bitcoinProvider"
import {
  broadcastPublicUtxoTx,
  fetchPublicRawTxHex,
  fetchPublicTxConfirmed,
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

  it("fetches raw tx hex and broadcasts via Esplora for BTC", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        text: async () => "01000000deadbeef",
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => "abcdef0123456789",
      })

    expect(await fetchPublicRawTxHex(BITCOIN_FAMILY, "txhash")).toBe(
      "01000000deadbeef",
    )
    expect(await broadcastPublicUtxoTx(BITCOIN_FAMILY, "01000000")).toBe(
      "abcdef0123456789",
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

  it("checks confirmation status via public API first and falls back to backend", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ confirmed: true }),
    })

    expect(await fetchPublicTxConfirmed(BITCOIN_FAMILY, "tx-1")).toBe(true)

    fetchMock.mockReset()
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://")) {
        return { ok: false, status: 500 }
      }
      return {
        ok: true,
        json: async () => ({ confirmations: 2 }),
      }
    })

    expect(await isTransactionConfirmed("tx-1", BITCOIN_FAMILY)).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/BTC/transactions/tx-1?verbose=true",
      expect.any(Object),
    )
  })
})
