import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { type Tx, TxDirection } from "@/hooks/useLedger/types"

import {
  isShieldOperation,
  LOCAL_ACTIVITY_LIMIT,
  loadLocalActivity,
  localActivityKey,
  localActivityOwner,
  mergeLocalActivity,
  PRIVATE_SENT_METHOD,
  parseLocalActivity,
  REDACTED_AMOUNT,
  removeLocalActivity,
  SHIELDED_METHOD,
  saveLocalActivity,
  serializeLocalActivity,
  UNSHIELDED_METHOD,
} from "./localActivity"

/** A distinctive amount, easy to spot in serialized JSON. */
const SECRET_AMOUNT = "1234.56789"

const tx = (overrides: Partial<Tx> = {}): Tx => ({
  chainId: 42220,
  hash: "0xaaa",
  amount: SECRET_AMOUNT,
  timestamp: 100,
  from: "0xme",
  to: "0xfriend",
  tokenAddress: "0xgd",
  method: PRIVATE_SENT_METHOD,
  txDirection: TxDirection.OUTGOING,
  isPrivate: true,
  ...overrides,
})

/** `tx` as it reads back from storage. */
const stored = (overrides: Partial<Tx> = {}): Tx =>
  tx({ ...overrides, amount: REDACTED_AMOUNT })

/** Minimal in-memory `localStorage` (the test environment is node). */
const createStorage = () => {
  const items = new Map<string, string>()
  return {
    items,
    storage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        items.set(key, String(value))
      },
      removeItem: (key: string) => {
        items.delete(key)
      },
      clear: () => items.clear(),
      key: (index: number) => Array.from(items.keys())[index] ?? null,
      get length() {
        return items.size
      },
    } satisfies Storage,
  }
}

describe("isShieldOperation", () => {
  it("is true only for shield and unshield, whose amounts are public", () => {
    expect(isShieldOperation(SHIELDED_METHOD)).toBe(true)
    expect(isShieldOperation(UNSHIELDED_METHOD)).toBe(true)
    expect(isShieldOperation(PRIVATE_SENT_METHOD)).toBe(false)
    expect(isShieldOperation("Transfer")).toBe(false)
    expect(isShieldOperation(undefined)).toBe(false)
  })
})

describe("localActivity", () => {
  it("keys per chain and lower-cased account", () => {
    expect(localActivityKey(42220, "0xAbC")).toBe("activity:local:42220:0xabc")
  })

  it("owns outgoing entries by sender and incoming ones by receiver", () => {
    expect(localActivityOwner(tx())).toBe("0xme")
    expect(
      localActivityOwner(
        tx({ txDirection: TxDirection.INCOMING, from: "0xwrap", to: "0xme2" }),
      ),
    ).toBe("0xme2")
  })

  it("round-trips metadata through serialize / parse, keeping isPrivate and method", () => {
    const entries = [tx(), tx({ hash: "0xbbb", method: SHIELDED_METHOD })]
    expect(parseLocalActivity(serializeLocalActivity(entries))).toEqual([
      stored(),
      stored({ hash: "0xbbb", method: SHIELDED_METHOD }),
    ])
  })

  it("only serializes known Tx fields", () => {
    const withExtra = { ...tx(), secret: "nope", usdAmount: "99.5" } as Tx
    const json = serializeLocalActivity([withExtra])
    expect(json).not.toContain("secret")
    expect(json).not.toContain("usdAmount")
    expect(json).not.toContain("99.5")
  })

  describe("never stores plaintext amounts", () => {
    it.each([
      ["private send", tx()],
      ["shield", tx({ method: SHIELDED_METHOD })],
      [
        "unshield",
        tx({
          method: UNSHIELDED_METHOD,
          txDirection: TxDirection.INCOMING,
          from: "0xwrap",
          to: "0xme",
        }),
      ],
    ])("redacts the amount of a %s", (_, entry) => {
      const json = serializeLocalActivity([entry])
      expect(json).not.toContain(SECRET_AMOUNT)
      const [parsed] = JSON.parse(json) as Tx[]
      expect(parsed.amount).toBe(REDACTED_AMOUNT)
    })

    it("scrubs amounts that were already in storage when parsing", () => {
      const legacy = JSON.stringify([tx()])
      expect(legacy).toContain(SECRET_AMOUNT)
      const parsed = parseLocalActivity(legacy)
      expect(parsed).toEqual([stored()])
      expect(serializeLocalActivity(parsed)).not.toContain(SECRET_AMOUNT)
    })

    describe("through localStorage", () => {
      let items: Map<string, string>

      beforeEach(() => {
        const created = createStorage()
        items = created.items
        vi.stubGlobal("localStorage", created.storage)
      })

      afterEach(() => {
        vi.unstubAllGlobals()
      })

      it("writes no plaintext amount anywhere in the stored JSON", () => {
        saveLocalActivity(tx())
        saveLocalActivity(
          tx({ hash: "0xbbb", amount: "0.000777", method: SHIELDED_METHOD }),
        )
        saveLocalActivity(
          tx({
            hash: "0xccc",
            amount: "42.4242",
            method: UNSHIELDED_METHOD,
            txDirection: TxDirection.INCOMING,
            from: "0xwrap",
            to: "0xme",
          }),
        )

        const raw = items.get(localActivityKey(42220, "0xme"))
        expect(raw).toBeDefined()
        for (const amount of [SECRET_AMOUNT, "0.000777", "42.4242"]) {
          expect(raw).not.toContain(amount)
        }
        const all = Array.from(items.values()).join("\n")
        expect(all).not.toContain(SECRET_AMOUNT)

        const loaded = loadLocalActivity(42220, "0xME")
        expect(loaded.map((entry) => entry.hash).sort()).toEqual([
          "0xaaa",
          "0xbbb",
          "0xccc",
        ])
        for (const entry of loaded) {
          expect(entry.amount).toBe(REDACTED_AMOUNT)
        }
      })

      it("keeps public metadata so the entry can still be listed", () => {
        saveLocalActivity(tx({ gas: "0.001" }))
        const [entry] = loadLocalActivity(42220, "0xme")
        expect(entry).toMatchObject({
          hash: "0xaaa",
          chainId: 42220,
          from: "0xme",
          to: "0xfriend",
          tokenAddress: "0xgd",
          method: PRIVATE_SENT_METHOD,
          gas: "0.001",
          isPrivate: true,
          amount: REDACTED_AMOUNT,
        })
      })
    })
  })

  describe("removeLocalActivity", () => {
    let items: Map<string, string>

    beforeEach(() => {
      const created = createStorage()
      items = created.items
      vi.stubGlobal("localStorage", created.storage)
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it("removes the entry by hash (case-insensitive) and keeps the others", () => {
      saveLocalActivity(tx({ hash: "0xAAA" }))
      saveLocalActivity(tx({ hash: "0xbbb", timestamp: 200 }))

      removeLocalActivity(tx({ hash: "0xaaa" }))

      expect(loadLocalActivity(42220, "0xme")).toEqual([
        stored({ hash: "0xbbb", timestamp: 200 }),
      ])
    })

    it("removes the storage key with the last entry", () => {
      saveLocalActivity(tx())

      removeLocalActivity(tx())

      expect(items.has(localActivityKey(42220, "0xme"))).toBe(false)
      expect(loadLocalActivity(42220, "0xme")).toEqual([])
    })

    it("only touches the owner's list on the entry's chain", () => {
      saveLocalActivity(tx())
      saveLocalActivity(tx({ from: "0xother" }))
      saveLocalActivity(tx({ chainId: 1 }))
      const before = new Map(items)

      // Same hash, but an incoming entry belongs to the receiver: nothing of the sender's is removed.
      removeLocalActivity(
        tx({ txDirection: TxDirection.INCOMING, from: "0xme", to: "0xnobody" }),
      )
      removeLocalActivity(tx({ hash: "0xmissing" }))
      expect(items).toEqual(before)

      removeLocalActivity(tx())

      expect(loadLocalActivity(42220, "0xme")).toEqual([])
      expect(loadLocalActivity(42220, "0xother")).toEqual([
        stored({ from: "0xother" }),
      ])
      expect(loadLocalActivity(1, "0xme")).toEqual([stored({ chainId: 1 })])
    })

    it("is a no-op without storage", () => {
      vi.unstubAllGlobals()
      expect(() => removeLocalActivity(tx())).not.toThrow()
    })
  })

  it("treats missing, corrupt or invalid data as empty / drops invalid entries", () => {
    expect(parseLocalActivity(null)).toEqual([])
    expect(parseLocalActivity("{not json")).toEqual([])
    expect(parseLocalActivity('{"a":1}')).toEqual([])
    expect(
      parseLocalActivity(JSON.stringify([tx(), { hash: 1 }, null, "x"])),
    ).toEqual([stored()])
  })

  it("de-duplicates by hash case-insensitively, keeping the private flag", () => {
    const merged = mergeLocalActivity(
      [tx({ hash: "0xABC" })],
      [tx({ hash: "0xabc", isPrivate: undefined, amount: "3" })],
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ amount: "3", isPrivate: true })
  })

  it("sorts newest first and caps the list", () => {
    const many = Array.from({ length: LOCAL_ACTIVITY_LIMIT + 5 }, (_, i) =>
      tx({ hash: `0x${i}`, timestamp: i }),
    )
    const merged = mergeLocalActivity([], many)
    expect(merged).toHaveLength(LOCAL_ACTIVITY_LIMIT)
    expect(merged[0].timestamp).toBe(LOCAL_ACTIVITY_LIMIT + 4)
    expect(merged.at(-1)?.timestamp).toBe(5)

    expect(
      mergeLocalActivity([tx({ hash: "0x1", timestamp: 1 })], [tx()], 1),
    ).toEqual([tx()])
  })
})
