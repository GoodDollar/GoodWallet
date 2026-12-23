import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { connectMock, requestMock } = vi.hoisted(() => ({
  connectMock: vi.fn(),
  requestMock: vi.fn(),
}))

vi.mock("xrpl", () => ({
  Client: class {
    connect = connectMock
    request = requestMock
  },
  dropsToXrp: (drops: string) => String(Number(drops) / 1_000_000),
  xrpToDrops: (xrp: number) => String(xrp * 1_000_000),
  isValidAddress: () => true,
}))

vi.mock("@/config", () => ({
  config: {
    xrpRpcUrls: {
      "40000000000001": "wss://xrplcluster.com/",
      "41000000000001": "wss://s.altnet.rippletest.net:51233/",
    },
  },
}))

vi.mock("@/hooks/useTokenBalances/NormalizedAddressMap", () => ({
  NormalizedAddressMap: class extends Map {},
}))

import { XRP_CHAIN_ID } from "@/chain/chain-ids"
import { XRP_FAMILY } from "@/chain/types"
import { TxDirection } from "@/hooks/useLedger/types"

import { getXrpProvider, parseXrplAccountTransactions } from "./xrpProvider"

describe("XRP public account_tx with backend fallback", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    connectMock.mockReset().mockResolvedValue(undefined)
    requestMock.mockReset()
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("parses validated native XRP payments from both tx and tx_json shapes, honoring tesSUCCESS, delivered_amount, and close_time_iso", () => {
    const txs = parseXrplAccountTransactions(
      [
        {
          validated: true,
          meta: {
            TransactionResult: "tesSUCCESS",
            delivered_amount: "1500000",
          },
          tx: {
            hash: "hash-1",
            TransactionType: "Payment",
            Account: "sender",
            Destination: "receiver",
            Amount: "2000000",
            date: 100,
          },
        },
        {
          validated: true,
          hash: "hash-2",
          close_time_iso: "2000-01-01T00:03:20.000Z",
          meta: { TransactionResult: "tesSUCCESS", delivered_amount: "500000" },
          tx_json: {
            TransactionType: "Payment",
            Account: "receiver",
            Destination: "other",
            DeliverMax: "500000",
          },
        },
        {
          validated: true,
          meta: { TransactionResult: "tecPATH_DRY", delivered_amount: "0" },
          tx: {
            hash: "ignored-failed",
            TransactionType: "Payment",
            Account: "sender",
            Destination: "receiver",
            Amount: "1000000",
            date: 250,
          },
        },
        {
          validated: false,
          tx: {
            hash: "ignored-unvalidated",
            TransactionType: "Payment",
            Account: "sender",
            Destination: "receiver",
            Amount: "1000000",
            date: 300,
          },
        },
        {
          validated: true,
          meta: { TransactionResult: "tesSUCCESS", delivered_amount: "999999" },
          tx: {
            hash: "ignored-unrelated-offer-fill",
            TransactionType: "Payment",
            Account: "other-sender",
            Destination: "other-receiver",
            Amount: "999999",
            date: 350,
          },
        },
        {
          validated: true,
          meta: {
            TransactionResult: "tesSUCCESS",
            delivered_amount: {
              currency: "USD",
              value: "10",
              issuer: "issuer",
            },
          },
          tx: {
            hash: "ignored-iou",
            TransactionType: "Payment",
            Account: "sender",
            Destination: "receiver",
            Amount: { currency: "USD", value: "10", issuer: "issuer" },
            date: 400,
          },
        },
      ],
      XRP_CHAIN_ID,
      "receiver",
    )

    expect(txs).toHaveLength(2)
    expect(txs[0]).toMatchObject({
      hash: "hash-1",
      amount: "1.5",
      timestamp: 946684900,
      txDirection: TxDirection.INCOMING,
    })
    expect(txs[1]).toMatchObject({
      hash: "hash-2",
      amount: "0.5",
      timestamp: 946685000,
      txDirection: TxDirection.OUTGOING,
    })
  })

  it("uses public XRPL account_tx first and skips backend on success", async () => {
    requestMock.mockResolvedValueOnce({
      result: {
        transactions: [
          {
            validated: true,
            hash: "public-hash",
            tx_json: {
              TransactionType: "Payment",
              Account: "sender",
              Destination: "addr",
              DeliverMax: "1000000",
              date: 10,
            },
          },
        ],
      },
    })

    const provider = getXrpProvider(XRP_FAMILY)
    const txs = await provider.getTransactions(XRP_CHAIN_ID, "addr")
    expect(txs).toHaveLength(1)
    expect(txs[0]?.hash).toBe("public-hash")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns empty array without hitting backend on actNotFound", async () => {
    requestMock.mockRejectedValueOnce({
      data: { error: "actNotFound" },
    })

    const provider = getXrpProvider(XRP_FAMILY)
    expect(await provider.getTransactions(XRP_CHAIN_ID, "unfunded")).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("falls back to backend /history when public XRPL account_tx fails", async () => {
    requestMock.mockRejectedValueOnce(new Error("WebSocket timeout"))
    fetchMock.mockResolvedValueOnce({
      status: 200,
      json: async () => [{ hash: "fallback-hash" }],
    })

    const provider = getXrpProvider(XRP_FAMILY)
    const txs = await provider.getTransactions(XRP_CHAIN_ID, "addr")
    expect(txs).toEqual([{ hash: "fallback-hash" }])
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chains/XRP/addresses/addr/history",
    )
  })
})
