import { afterEach, describe, expect, it, vi } from "vitest"

import { BubbleKeyClearedError } from "./errors"
import { BubbleProxyError } from "./proxy"
import {
  BubbleUnlockError,
  classifyUnlockError,
  describeUnlockError,
  type UnlockableClient,
  type UnlockErrorKind,
  type UnlockErrorMessages,
  unlockBubbleClient,
} from "./unlock"

/** A client whose `ensureOnboarded` stores a key (or not) after `run`. */
const fakeClient = (
  run: () => Promise<void> = async () => {},
  { storesKey = true, onboarded = false } = {},
) => {
  let hasKey = onboarded
  const client: UnlockableClient & { calls: number } = {
    calls: 0,
    isOnboarded: () => hasKey,
    ensureOnboarded: vi.fn(async () => {
      client.calls++
      if (hasKey) return
      await run()
      if (storesKey) hasKey = true
    }),
  }
  return client
}

afterEach(() => {
  vi.useRealTimers()
})

describe("unlockBubbleClient", () => {
  it("runs onboarding and resolves once the key is stored", async () => {
    const client = fakeClient()
    await expect(unlockBubbleClient(client)).resolves.toBeUndefined()
    expect(client.calls).toBe(1)
    expect(client.isOnboarded()).toBe(true)
  })

  it("passes the step reporter to ensureOnboarded", async () => {
    const client = fakeClient()
    const onStep = vi.fn()
    await unlockBubbleClient(client, { onStep })
    expect(client.ensureOnboarded).toHaveBeenCalledWith(onStep)
  })

  it("rejects with signerUnavailable when there is no client", async () => {
    const error = await unlockBubbleClient(undefined).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BubbleUnlockError)
    expect(classifyUnlockError(error)).toBe("signerUnavailable")
  })

  it("never resolves silently when onboarding returns without a key", async () => {
    const client = fakeClient(async () => {}, { storesKey: false })
    const error = await unlockBubbleClient(client).catch((e: unknown) => e)
    expect(classifyUnlockError(error)).toBe("notOnboarded")
  })

  it("propagates a rejected signature", async () => {
    const client = fakeClient(async () => {
      throw Object.assign(new Error("user rejected action"), {
        code: "ACTION_REJECTED",
      })
    })
    const error = await unlockBubbleClient(client).catch((e: unknown) => e)
    expect(classifyUnlockError(error)).toBe("rejected")
  })

  it("shares one onboarding between concurrent calls (double click)", async () => {
    let release: () => void = () => {}
    const client = fakeClient(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const first = unlockBubbleClient(client)
    const second = unlockBubbleClient(client)
    expect(second).toBe(first)
    release()
    await Promise.all([first, second])
    expect(client.calls).toBe(1)
  })

  it("allows a new attempt after a failure", async () => {
    let attempt = 0
    const client = fakeClient(async () => {
      attempt++
      if (attempt === 1) throw new TypeError("Failed to fetch")
    })
    await expect(unlockBubbleClient(client)).rejects.toThrow("Failed to fetch")
    await expect(unlockBubbleClient(client)).resolves.toBeUndefined()
    expect(attempt).toBe(2)
  })

  it("times out instead of hanging forever", async () => {
    vi.useFakeTimers()
    const client = fakeClient(() => new Promise<void>(() => {}))
    const pending = unlockBubbleClient(client, { timeoutMs: 1000 }).catch(
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(classifyUnlockError(await pending)).toBe("timeout")
  })

  it("resolves immediately for an account that already has its key", async () => {
    const client = fakeClient(
      async () => {
        throw new Error("should not sign again")
      },
      { onboarded: true },
    )
    await expect(unlockBubbleClient(client)).resolves.toBeUndefined()
  })
})

describe("classifyUnlockError", () => {
  const cases: Array<[unknown, UnlockErrorKind]> = [
    [new BubbleUnlockError("timeout", "x"), "timeout"],
    // Keys cleared (logout) while unlocking: the account has no key.
    [new BubbleKeyClearedError(), "notOnboarded"],
    [Object.assign(new Error("denied"), { code: 4001 }), "rejected"],
    [new Error("User denied message signature"), "rejected"],
    [
      new TypeError("this.#signer.signMessage is not a function"),
      "signerUnavailable",
    ],
    [new BubbleProxyError("<html>Bad gateway</html>", 502), "network"],
    [new BubbleProxyError("invalid signature", 400), "proxy"],
    [new BubbleProxyError("Bubble proxy answered 500", 500), "proxy"],
    [new SyntaxError("Unexpected token '<'"), "proxy"],
    [new TypeError("Failed to fetch"), "network"],
    [
      new TypeError("NetworkError when attempting to fetch resource."),
      "network",
    ],
    [new Error("boom"), "unknown"],
    ["string failure", "unknown"],
    [undefined, "unknown"],
  ]

  it.each(cases)("%s -> %s", (error, kind) => {
    expect(classifyUnlockError(error)).toBe(kind)
  })

  it("looks into the cause chain", () => {
    const error = new Error("wrapped", {
      cause: { code: "ACTION_REJECTED" },
    })
    expect(classifyUnlockError(error)).toBe("rejected")
  })
})

describe("describeUnlockError", () => {
  // The app passes its translated `bubble.unlockErrors`; any complete map works here.
  const messages: UnlockErrorMessages = {
    signerUnavailable: "Wallet unavailable.",
    rejected: "You cancelled the signature.",
    network: "Network problem.",
    proxy: "The privacy service had a problem.",
    timeout: "That took too long.",
    notOnboarded: "Unlock did not finish.",
    unknown: "Something went wrong.",
  }

  it("returns the copy for the classified kind and never the raw payload", () => {
    const raw = new BubbleProxyError(
      '<!DOCTYPE html><html><body>{"error":"internal"}</body></html>',
      500,
    )
    const message = describeUnlockError(raw, messages)
    expect(message).toBe(messages.proxy)
    expect(message).not.toMatch(/[<{]/)
  })

  it.each(
    Object.keys(messages) as UnlockErrorKind[],
  )("maps a %s error to its message", (kind) => {
    expect(
      describeUnlockError(new BubbleUnlockError(kind, "raw"), messages),
    ).toBe(messages[kind])
  })
})
