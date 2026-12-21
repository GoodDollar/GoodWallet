import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  clearSharedTransactions,
  loadSharedTransactions,
  mergeSharedTransactions,
  parseSharedTransactions,
  recordSharedTransaction,
  SHARED_TRANSACTIONS_LIMIT,
  type SharedTransactionRecord,
  sharedTransactionsKey,
} from "./sharedTransactions"

const CHAIN = 42220
const ACCOUNT = "0xAbCdEf0000000000000000000000000000000001"
const TX_A = `0x${"aa".repeat(32)}`
const TX_B = `0x${"bb".repeat(32)}`
const VIEWER = "0x3333333333333333333333333333333333333333"

const record = (
  overrides: Partial<SharedTransactionRecord> = {},
): SharedTransactionRecord => ({
  txHash: TX_A,
  viewer: VIEWER,
  tokenSymbol: "G$",
  createdAt: 1_000,
  ...overrides,
})

/** Minimal in-memory `Storage`. */
const memoryStorage = (): Storage => {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => {
      data.delete(key)
    },
    setItem: (key, value) => {
      data.set(key, String(value))
    },
  }
}

describe("sharedTransactions (with localStorage)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("keys records by chain and lower-cased account", () => {
    expect(sharedTransactionsKey(CHAIN, ACCOUNT)).toBe(
      `bubble:shares:42220:${ACCOUNT.toLowerCase()}`,
    )
  })

  it("persists a share and loads it back for the same account only", () => {
    recordSharedTransaction(CHAIN, ACCOUNT, record({ permitTxHash: TX_B }))
    expect(loadSharedTransactions(CHAIN, ACCOUNT.toLowerCase())).toEqual([
      record({ permitTxHash: TX_B }),
    ])
    expect(loadSharedTransactions(CHAIN, VIEWER)).toEqual([])
    expect(loadSharedTransactions(1, ACCOUNT)).toEqual([])
  })

  it("lists newest first and replaces a repeated share of the same tx + viewer", () => {
    recordSharedTransaction(CHAIN, ACCOUNT, record({ createdAt: 1 }))
    recordSharedTransaction(
      CHAIN,
      ACCOUNT,
      record({ txHash: TX_B, createdAt: 2 }),
    )
    recordSharedTransaction(
      CHAIN,
      ACCOUNT,
      record({
        txHash: TX_A.toUpperCase().replace("0X", "0x"),
        createdAt: 3,
        alreadyPermitted: true,
      }),
    )
    const list = loadSharedTransactions(CHAIN, ACCOUNT)
    expect(list.map((r) => r.createdAt)).toEqual([3, 2])
    expect(list[0]?.alreadyPermitted).toBe(true)
  })

  it("drops unknown fields and corrupt entries", () => {
    localStorage.setItem(
      sharedTransactionsKey(CHAIN, ACCOUNT),
      JSON.stringify([
        { ...record(), secret: "nope" },
        { txHash: 1 },
        "garbage",
      ]),
    )
    expect(loadSharedTransactions(CHAIN, ACCOUNT)).toEqual([record()])
  })

  it("never stores a transfer amount (it is encrypted on-chain)", () => {
    recordSharedTransaction(CHAIN, ACCOUNT, {
      ...record(),
      amount: "12.5",
    } as SharedTransactionRecord)
    const raw = localStorage.getItem(sharedTransactionsKey(CHAIN, ACCOUNT))
    expect(raw).not.toContain("amount")
    expect(raw).not.toContain("12.5")
    // A record stored by an older build keeps its other fields but drops the amount.
    localStorage.setItem(
      sharedTransactionsKey(CHAIN, ACCOUNT),
      JSON.stringify([{ ...record(), amount: "7" }]),
    )
    expect(loadSharedTransactions(CHAIN, ACCOUNT)).toEqual([record()])
  })

  it("clears the account's history", () => {
    recordSharedTransaction(CHAIN, ACCOUNT, record())
    clearSharedTransactions(CHAIN, ACCOUNT)
    expect(loadSharedTransactions(CHAIN, ACCOUNT)).toEqual([])
  })
})

describe("sharedTransactions (without storage)", () => {
  it("never throws during SSR (no localStorage)", () => {
    vi.stubGlobal("localStorage", undefined)
    try {
      expect(loadSharedTransactions(CHAIN, ACCOUNT)).toEqual([])
      expect(recordSharedTransaction(CHAIN, ACCOUNT, record())).toEqual([
        record(),
      ])
      expect(() => clearSharedTransactions(CHAIN, ACCOUNT)).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("survives a storage that throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError")
      },
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: () => {
        throw new Error("SecurityError")
      },
    })
    try {
      expect(loadSharedTransactions(CHAIN, ACCOUNT)).toEqual([])
      expect(() =>
        recordSharedTransaction(CHAIN, ACCOUNT, record()),
      ).not.toThrow()
      expect(() => clearSharedTransactions(CHAIN, ACCOUNT)).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("parse / merge", () => {
  it("parses nothing from empty or invalid JSON", () => {
    expect(parseSharedTransactions(null)).toEqual([])
    expect(parseSharedTransactions("{not json")).toEqual([])
    expect(parseSharedTransactions('{"a":1}')).toEqual([])
  })

  it("caps the list", () => {
    let list: SharedTransactionRecord[] = []
    for (let i = 0; i < SHARED_TRANSACTIONS_LIMIT + 5; i++) {
      const txHash = `0x${i.toString(16).padStart(64, "0")}`
      list = mergeSharedTransactions(list, record({ txHash, createdAt: i }))
    }
    expect(list).toHaveLength(SHARED_TRANSACTIONS_LIMIT)
    expect(list[0]?.createdAt).toBe(SHARED_TRANSACTIONS_LIMIT + 4)
  })
})
