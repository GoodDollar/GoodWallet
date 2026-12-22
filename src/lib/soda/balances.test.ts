/**
 * `readSodaBalances`, the fetcher behind `useSodaBalances`: a total read failure must reject (so SWR keeps the last
 * good data and sets `error`) instead of resolving to an empty map, and an unknown private balance must stay
 * distinguishable from zero.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { readSodaBalances } from "./balances"
import { type BubbleToken, CELO_BUBBLE } from "./config"
import { BubbleLockedError } from "./errors"

const TOKENS = CELO_BUBBLE.tokens
const key = (token: BubbleToken) => token.underlying.toLowerCase()

type Reader = Parameters<typeof readSodaBalances>[0]

const makeClient = ({
  readPublicBalance = async () => 7n,
  readPrivateBalance = async () => 42n,
  tokens = TOKENS,
}: {
  readPublicBalance?: (token: BubbleToken) => Promise<bigint>
  readPrivateBalance?: (token: BubbleToken) => Promise<bigint | null>
  tokens?: readonly BubbleToken[]
} = {}) => {
  const client = {
    network: { ...CELO_BUBBLE, tokens },
    readPublicBalance: vi.fn(readPublicBalance),
    readPrivateBalance: vi.fn(readPrivateBalance),
  }
  return client satisfies Reader
}

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe("readSodaBalances", () => {
  it("returns every token keyed by its lower-cased underlying address", async () => {
    const balances = await readSodaBalances(makeClient())
    expect([...balances.keys()]).toEqual(TOKENS.map(key))
    expect(balances.get(key(TOKENS[0]))).toEqual({
      token: TOKENS[0],
      publicBalance: 7n,
      privateBalance: 42n,
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it("throws when every token read fails, instead of resolving to an empty map", async () => {
    const failure = new Error("HTTP request failed")
    const client = makeClient({
      readPublicBalance: async () => {
        throw failure
      },
    })
    await expect(readSodaBalances(client)).rejects.toBe(failure)
    expect(client.readPublicBalance).toHaveBeenCalledTimes(TOKENS.length)
  })

  it("throws the first token's failure when they differ", async () => {
    const client = makeClient({
      readPublicBalance: async (token) => {
        throw new Error(`rpc down for ${token.underlyingSymbol}`)
      },
    })
    await expect(readSodaBalances(client)).rejects.toThrow(
      `rpc down for ${TOKENS[0].underlyingSymbol}`,
    )
  })

  it("throws when the only token fails", async () => {
    const client = makeClient({
      tokens: [TOKENS[0]],
      readPublicBalance: async () => {
        throw new Error("rate limited")
      },
    })
    await expect(readSodaBalances(client)).rejects.toThrow("rate limited")
  })

  it("keeps the tokens that could be read when only some fail", async () => {
    const client = makeClient({
      readPublicBalance: async (token) => {
        if (token === TOKENS[1]) throw new Error("rpc down")
        return 7n
      },
    })
    const balances = await readSodaBalances(client)
    expect(balances.size).toBe(TOKENS.length - 1)
    expect(balances.has(key(TOKENS[1]))).toBe(false)
    expect(balances.get(key(TOKENS[0]))?.publicBalance).toBe(7n)
  })

  it("resolves to an empty map only when there is nothing to read", async () => {
    await expect(readSodaBalances(makeClient({ tokens: [] }))).resolves.toEqual(
      new Map(),
    )
  })

  it("locked account: a null private balance with no error, never zero", async () => {
    const balances = await readSodaBalances(
      makeClient({ readPrivateBalance: async () => null }),
    )
    const balance = balances.get(key(TOKENS[0]))
    expect(balance?.privateBalance).toBeNull()
    expect(balance).not.toHaveProperty("privateBalanceError")
    expect(warn).not.toHaveBeenCalled()
  })

  it("a real zero private balance stays zero", async () => {
    const balances = await readSodaBalances(
      makeClient({ readPrivateBalance: async () => 0n }),
    )
    const balance = balances.get(key(TOKENS[0]))
    expect(balance?.privateBalance).toBe(0n)
    expect(balance).not.toHaveProperty("privateBalanceError")
  })

  it("a failed private read keeps the token, with a null balance and the reason", async () => {
    const proxyDown = new Error("Bubble proxy answered 502")
    const client = makeClient({
      readPrivateBalance: async (token) => {
        if (token === TOKENS[0]) throw proxyDown
        return 42n
      },
    })
    const balances = await readSodaBalances(client)
    expect(balances.size).toBe(TOKENS.length)
    expect(balances.get(key(TOKENS[0]))).toEqual({
      token: TOKENS[0],
      publicBalance: 7n,
      privateBalance: null,
      privateBalanceError: proxyDown,
    })
    expect(balances.get(key(TOKENS[1]))?.privateBalance).toBe(42n)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("does not throw when only the private reads fail: the public balances are still data", async () => {
    const locked = new BubbleLockedError()
    const balances = await readSodaBalances(
      makeClient({
        readPrivateBalance: async () => {
          throw locked
        },
      }),
    )
    expect(balances.size).toBe(TOKENS.length)
    for (const balance of balances.values()) {
      expect(balance.publicBalance).toBe(7n)
      expect(balance.privateBalance).toBeNull()
      expect(balance.privateBalanceError).toBe(locked)
    }
  })
})
