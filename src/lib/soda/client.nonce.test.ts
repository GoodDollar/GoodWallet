import { Transaction } from "ethers"
import type { Hash, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { describe, expect, it, vi } from "vitest"

import { BroadcastOutcomeUnknownError } from "./errors"
import {
  BROADCAST_PROBE_DELAYS_MS,
  isAlreadyKnownError,
  isDefiniteRejectionError,
  isNonceUsedError,
  isStaleNonceError,
  recoverBroadcastHash,
  retryOnStaleNonce,
  STALE_NONCE_RETRY_DELAYS_MS,
  signedTransactionHash,
  waitForNonceAbove,
} from "./nonce"

const noWait = vi.fn(async (_ms: number) => {})

/** ethers leaves "already known" unmapped: UNKNOWN_ERROR with the JSON-RPC error nested. */
const ALREADY_KNOWN = {
  code: "UNKNOWN_ERROR",
  error: { code: -32000, message: "already known" },
}
const SIGNED_TX = "0x02f86c82a4ec0584" as Hex

describe("isStaleNonceError", () => {
  it.each([
    new Error("nonce too low"),
    { code: "NONCE_EXPIRED", message: "nonce has already been used" },
    { code: "REPLACEMENT_UNDERPRICED", message: "replacement fee too low" },
    new Error("replacement transaction underpriced"),
    { shortMessage: "failed", cause: { details: "Nonce too low" } },
  ])("matches %o", (error) => {
    expect(isStaleNonceError(error)).toBe(true)
  })

  it.each([
    new Error("insufficient funds for gas * price + value"),
    { code: "ACTION_REJECTED" },
    new Error("execution reverted"),
    null,
    undefined,
  ])("ignores %o", (error) => {
    expect(isStaleNonceError(error)).toBe(false)
  })

  // The transaction is live: signing it again at the next nonce would run the call twice.
  it.each([
    ALREADY_KNOWN,
    new Error("already known"),
    new Error("AlreadyKnown"),
    new Error("Known transaction"),
  ])("never treats an accepted transaction as retryable: %o", (error) => {
    expect(isStaleNonceError(error)).toBe(false)
  })
})

describe("isNonceUsedError", () => {
  it.each([
    new Error("nonce too low"),
    new Error("nonce too low: next nonce 8, tx nonce 7"),
    { code: "NONCE_EXPIRED", message: "nonce has already been used" },
    { shortMessage: "failed", cause: { details: "Nonce too low" } },
  ])("matches %o", (error) => {
    expect(isNonceUsedError(error)).toBe(true)
  })

  // Another transaction with that nonce is still pending, or the node holds these bytes: the nonce is not used yet.
  it.each([
    new Error("replacement transaction underpriced"),
    { code: "REPLACEMENT_UNDERPRICED", message: "replacement fee too low" },
    new Error("already known"),
    new Error("failed to fetch"),
    null,
    undefined,
  ])("ignores %o", (error) => {
    expect(isNonceUsedError(error)).toBe(false)
  })
})

describe("isDefiniteRejectionError", () => {
  it.each([
    new Error("insufficient funds for gas * price + value"),
    { code: "INSUFFICIENT_FUNDS", shortMessage: "insufficient funds" },
    { shortMessage: "failed", cause: { details: "intrinsic gas too low" } },
    new Error("max fee per gas less than block base fee"),
    new Error("tx fee (1.50 ether) exceeds the configured cap (1.00 ether)"),
  ])("matches %o", (error) => {
    expect(isDefiniteRejectionError(error)).toBe(true)
  })

  // None of these says the node refused the bytes: the transaction may be live.
  it.each([
    new Error("failed to fetch"),
    new Error("request timed out"),
    new Error("already known"),
    new Error("nonce too low"),
    { code: "UNKNOWN_ERROR" },
    null,
    undefined,
  ])("ignores %o", (error) => {
    expect(isDefiniteRejectionError(error)).toBe(false)
  })
})

describe("isAlreadyKnownError", () => {
  it.each([
    ALREADY_KNOWN,
    new Error("already known"),
    { shortMessage: "failed", cause: { details: "ALREADY KNOWN" } },
    { code: -32010, message: "AlreadyKnown" },
    new Error("Known transaction"),
    new Error("Transaction with the same hash was already imported."),
  ])("matches %o", (error) => {
    expect(isAlreadyKnownError(error)).toBe(true)
  })

  it.each([
    new Error("nonce too low"),
    new Error("replacement transaction underpriced"),
    new Error("insufficient funds for gas * price + value"),
    new Error("unknown account"),
    new Error("unknown transaction"),
    { code: -32000, message: "Unknown transaction hash" },
    null,
    undefined,
  ])("ignores %o", (error) => {
    expect(isAlreadyKnownError(error)).toBe(false)
  })
})

describe("signedTransactionHash", () => {
  const account = privateKeyToAccount(
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  )
  const call = {
    chainId: 42220,
    nonce: 7,
    to: "0x9b58A8555F347E1815ad1Baebf7F7b45a27d9bc6",
    data: "0xdeadbeef",
    value: 0n,
    gas: 300_000n,
  } as const

  it.each([
    [
      "an EIP-1559 transaction",
      {
        ...call,
        maxFeePerGas: 30n * 10n ** 9n,
        maxPriorityFeePerGas: 10n ** 9n,
      },
    ],
    ["a legacy transaction", { ...call, gasPrice: 25n * 10n ** 9n }],
  ] as const)("is the transaction hash of %s", async (_name, tx) => {
    const signed = await account.signTransaction(tx)
    // Independent reference: ethers parses the signed bytes and derives the hash itself.
    expect(signedTransactionHash(signed)).toBe(Transaction.from(signed).hash)
  })

  it("differs when the same call is signed with another nonce", async () => {
    const fees = { maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 1n }
    const first = await account.signTransaction({ ...call, ...fees })
    const second = await account.signTransaction({ ...call, ...fees, nonce: 8 })
    expect(signedTransactionHash(first)).not.toBe(signedTransactionHash(second))
  })
})

describe("recoverBroadcastHash", () => {
  const hash = signedTransactionHash(SIGNED_TX)

  it("returns the signed transaction's hash for 'already known' without asking the node", async () => {
    const isKnown = vi.fn(async () => false)
    await expect(
      recoverBroadcastHash(SIGNED_TX, ALREADY_KNOWN, isKnown),
    ).resolves.toBe(hash)
    expect(isKnown).not.toHaveBeenCalled()
  })

  it("returns the hash for any other error when the node knows the transaction", async () => {
    const isKnown = vi.fn(async (_hash: Hash) => true)
    await expect(
      recoverBroadcastHash(SIGNED_TX, new Error("failed to fetch"), isKnown),
    ).resolves.toBe(hash)
    expect(isKnown).toHaveBeenCalledWith(hash)
  })

  it("returns undefined when the node does not know the transaction", async () => {
    await expect(
      recoverBroadcastHash(
        SIGNED_TX,
        new Error("nonce too low"),
        async () => false,
      ),
    ).resolves.toBeUndefined()
  })

  it("after a stale-nonce error a failed lookup is no answer: it asks again before clearing a new signature", async () => {
    const wait = vi.fn(async (_ms: number) => {})
    const isKnown = vi
      .fn<(hash: Hash) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("HTTP request failed"))
      .mockResolvedValueOnce(false)
    await expect(
      recoverBroadcastHash(SIGNED_TX, new Error("nonce too low"), isKnown, {
        wait,
      }),
    ).resolves.toBeUndefined()
    expect(isKnown).toHaveBeenCalledTimes(2)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([
      BROADCAST_PROBE_DELAYS_MS[1],
    ])
  })

  it("after a stale-nonce error a later lookup still finds a transaction that is live", async () => {
    const isKnown = vi
      .fn<(hash: Hash) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("HTTP request failed"))
      .mockResolvedValueOnce(true)
    await expect(
      recoverBroadcastHash(SIGNED_TX, new Error("nonce too low"), isKnown, {
        wait: noWait,
      }),
    ).resolves.toBe(hash)
  })

  it("never clears a second signature when no lookup answers after a stale-nonce error", async () => {
    const cause = new Error("nonce too low")
    const isKnown = vi.fn(async (_hash: Hash): Promise<boolean> => {
      throw new Error("HTTP request failed")
    })
    const error = await recoverBroadcastHash(SIGNED_TX, cause, isKnown, {
      wait: noWait,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError)
    expect(error).toMatchObject({ hash, cause })
    expect(isKnown).toHaveBeenCalledTimes(BROADCAST_PROBE_DELAYS_MS.length)
  })

  it("counts a failed lookup as not known after an error that is not retried", async () => {
    await expect(
      recoverBroadcastHash(
        SIGNED_TX,
        new Error("failed to fetch"),
        async () => {
          throw new Error("HTTP request failed")
        },
        { wait: noWait },
      ),
    ).resolves.toBeUndefined()
  })

  it("re-probes with a backoff after a non-stale error until the node sees the transaction", async () => {
    const wait = vi.fn(async (_ms: number) => {})
    const isKnown = vi
      .fn<(hash: Hash) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("HTTP request failed"))
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    await expect(
      recoverBroadcastHash(SIGNED_TX, new Error("request timed out"), isKnown, {
        wait,
      }),
    ).resolves.toBe(hash)
    expect(isKnown).toHaveBeenCalledTimes(3)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual(
      BROADCAST_PROBE_DELAYS_MS.filter((ms) => ms > 0),
    )
  })

  it("gives up after the last backoff probe", async () => {
    const isKnown = vi.fn(async () => false)
    await expect(
      recoverBroadcastHash(SIGNED_TX, new Error("request timed out"), isKnown, {
        wait: noWait,
      }),
    ).resolves.toBeUndefined()
    expect(isKnown).toHaveBeenCalledTimes(BROADCAST_PROBE_DELAYS_MS.length)
  })

  it("probes once, without waiting, after a stale-nonce error", async () => {
    const wait = vi.fn(async (_ms: number) => {})
    const isKnown = vi.fn(async () => false)
    await recoverBroadcastHash(SIGNED_TX, new Error("nonce too low"), isKnown, {
      wait,
    })
    expect(isKnown).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it("recovers nothing when the attempt failed before signing", async () => {
    const isKnown = vi.fn(async () => true)
    await expect(
      recoverBroadcastHash(undefined, ALREADY_KNOWN, isKnown),
    ).resolves.toBeUndefined()
    expect(isKnown).not.toHaveBeenCalled()
  })
})

describe("retryOnStaleNonce", () => {
  it("returns the first successful broadcast without waiting", async () => {
    const wait = vi.fn(async () => {})
    const recover = vi.fn(async () => undefined)
    const broadcast = vi.fn(async () => "0xhash")
    const result = retryOnStaleNonce(broadcast, { wait, recover })
    await expect(result).resolves.toBe("0xhash")
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
    expect(recover).not.toHaveBeenCalled()
  })

  it("waits and re-broadcasts after a stale-nonce error", async () => {
    const wait = vi.fn(async (_ms: number) => {})
    const onRetry = vi.fn()
    const broadcast = vi
      .fn<(attempt: number) => Promise<string>>()
      .mockRejectedValueOnce(
        Object.assign(new Error("nonce has already been used"), {
          code: "NONCE_EXPIRED",
        }),
      )
      .mockRejectedValueOnce(new Error("replacement transaction underpriced"))
      .mockResolvedValueOnce("0xhash")

    const result = retryOnStaleNonce(broadcast, { wait, onRetry })
    await expect(result).resolves.toBe("0xhash")
    expect(broadcast.mock.calls.map(([attempt]) => attempt)).toEqual([0, 1, 2])
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([
      ...STALE_NONCE_RETRY_DELAYS_MS,
    ])
    expect(onRetry).toHaveBeenCalledTimes(2)
  })

  it("retries at most twice by default, then rethrows", async () => {
    const error = new Error("nonce too low")
    const broadcast = vi.fn(async () => {
      throw error
    })
    const result = retryOnStaleNonce(broadcast, { wait: noWait })
    await expect(result).rejects.toBe(error)
    expect(broadcast).toHaveBeenCalledTimes(3)
  })

  it("rethrows other errors immediately", async () => {
    const error = new Error("insufficient funds for gas * price + value")
    const wait = vi.fn(async () => {})
    const broadcast = vi.fn(async () => {
      throw error
    })
    const result = retryOnStaleNonce(broadcast, { wait })
    await expect(result).rejects.toBe(error)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it("never re-broadcasts after 'already known' (it would sign the same call at the next nonce)", async () => {
    const wait = vi.fn(async () => {})
    const onRetry = vi.fn()
    const broadcast = vi.fn(async () => {
      throw ALREADY_KNOWN
    })
    // Without recovery the error surfaces; it is not retried.
    await expect(retryOnStaleNonce(broadcast, { wait, onRetry })).rejects.toBe(
      ALREADY_KNOWN,
    )
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("resolves 'already known' with the recovered hash: one broadcast, no wait, no retry", async () => {
    const wait = vi.fn(async () => {})
    const onRetry = vi.fn()
    const broadcast = vi.fn<(attempt: number) => Promise<{ hash: string }>>(
      async () => {
        throw ALREADY_KNOWN
      },
    )
    const result = await retryOnStaleNonce(broadcast, {
      wait,
      onRetry,
      recover: async (error) => {
        const hash = await recoverBroadcastHash(
          SIGNED_TX,
          error,
          async () => false,
        )
        return hash && { hash }
      },
    })
    expect(result).toEqual({ hash: signedTransactionHash(SIGNED_TX) })
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("does not sign again after a stale-nonce error when the signed transaction turns out to be live", async () => {
    const order: string[] = []
    const wait = vi.fn(async (_ms: number) => void order.push("wait"))
    const onRetry = vi.fn()
    const broadcast = vi.fn<(attempt: number) => Promise<string>>(async () => {
      order.push("broadcast")
      throw new Error("nonce too low")
    })
    const recover = vi.fn(async () => {
      order.push("recover")
      return "0xlive"
    })
    await expect(
      retryOnStaleNonce(broadcast, { wait, onRetry, recover }),
    ).resolves.toBe("0xlive")
    // Asked after the wait, so a lagging node has had time to see the transaction; then nothing is re-signed.
    expect(order).toEqual(["broadcast", "wait", "recover"])
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("re-broadcasts after a stale-nonce error only once recovery found nothing", async () => {
    const onRetry = vi.fn()
    const recover = vi.fn(async () => undefined)
    const broadcast = vi
      .fn<(attempt: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error("nonce too low"))
      .mockResolvedValueOnce("0xsecond")
    await expect(
      retryOnStaleNonce(broadcast, { wait: noWait, onRetry, recover }),
    ).resolves.toBe("0xsecond")
    expect(recover).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledTimes(2)
  })

  it("signs nothing more when recovery cannot tell: its rejection is the result", async () => {
    const unknown = new BroadcastOutcomeUnknownError(
      signedTransactionHash(SIGNED_TX),
      new Error("nonce too low"),
    )
    const onRetry = vi.fn()
    const broadcast = vi.fn<(attempt: number) => Promise<string>>(async () => {
      throw new Error("nonce too low")
    })
    await expect(
      retryOnStaleNonce(broadcast, {
        wait: noWait,
        onRetry,
        recover: async () => {
          throw unknown
        },
      }),
    ).rejects.toBe(unknown)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("recovers a live transaction after a non-retryable error instead of rethrowing", async () => {
    const wait = vi.fn(async () => {})
    const broadcast = vi.fn<(attempt: number) => Promise<string>>(async () => {
      throw new Error("failed to fetch")
    })
    await expect(
      retryOnStaleNonce(broadcast, { wait, recover: async () => "0xlive" }),
    ).resolves.toBe("0xlive")
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it("rethrows a non-retryable error when recovery finds nothing", async () => {
    const error = new Error("insufficient funds for gas * price + value")
    const recover = vi.fn(async () => undefined)
    const broadcast = vi.fn(async () => {
      throw error
    })
    await expect(
      retryOnStaleNonce(broadcast, { wait: noWait, recover }),
    ).rejects.toBe(error)
    expect(recover).toHaveBeenCalledWith(error)
    expect(broadcast).toHaveBeenCalledTimes(1)
  })
})

describe("waitForNonceAbove", () => {
  it("resolves once every reader counts the mined nonce", async () => {
    const latest = vi
      .fn<() => Promise<number>>()
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(6)
      .mockResolvedValue(6)
    // A lagging node: `pending` still reports the mined nonce for two polls.
    const pending = vi
      .fn<() => Promise<bigint>>()
      .mockResolvedValueOnce(5n)
      .mockRejectedValueOnce(new Error("HTTP request failed"))
      .mockResolvedValue(6n)
    const wait = vi.fn(async (_ms: number) => {})

    await expect(
      waitForNonceAbove([latest, pending], 5, { wait, intervalMs: 10 }),
    ).resolves.toBe(true)
    expect(latest).toHaveBeenCalledTimes(3)
    expect(wait).toHaveBeenCalledTimes(2)
  })

  it("gives up after the attempt budget", async () => {
    const wait = vi.fn(async (_ms: number) => {})
    await expect(
      waitForNonceAbove([async () => 5], 5, { attempts: 3, wait }),
    ).resolves.toBe(false)
    expect(wait).toHaveBeenCalledTimes(2)
  })
})
