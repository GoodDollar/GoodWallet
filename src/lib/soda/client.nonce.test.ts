import { describe, expect, it, vi } from "vitest"

import {
  isStaleNonceError,
  retryOnStaleNonce,
  STALE_NONCE_RETRY_DELAYS_MS,
  waitForNonceAbove,
} from "./nonce"

const noWait = vi.fn(async (_ms: number) => {})

describe("isStaleNonceError", () => {
  it.each([
    new Error("nonce too low"),
    { code: "NONCE_EXPIRED", message: "nonce has already been used" },
    { code: "REPLACEMENT_UNDERPRICED", message: "replacement fee too low" },
    new Error("replacement transaction underpriced"),
    {
      code: "UNKNOWN_ERROR",
      error: { code: -32000, message: "already known" },
    },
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
})

describe("retryOnStaleNonce", () => {
  it("returns the first successful broadcast without waiting", async () => {
    const wait = vi.fn(async () => {})
    const broadcast = vi.fn(async () => "0xhash")
    const result = retryOnStaleNonce(broadcast, { wait })
    await expect(result).resolves.toBe("0xhash")
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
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
