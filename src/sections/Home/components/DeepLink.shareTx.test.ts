/**
 * Verifies that a `?shareTx=0x…` verification link is preserved across login by `DeepLink`:
 * while signed out on `/{locale}?shareTx=…`, `DeepLink` stores the full path+query in `localStorage`;
 * once signed in, it clears storage and pushes that exact URL back to the router so `ShareTxLinkHandler`
 * can parse the `shareTx` query parameter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  signer: null as unknown,
  effectCallback: null as null | (() => void),
}))

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react")
  return {
    ...actual,
    useEffect: (cb: () => void) => {
      mocks.effectCallback = cb
      cb()
    },
  }
})

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}))

vi.mock("@/login", () => ({
  useSessionContext: () => ({ signer: mocks.signer }),
}))

import { buildShareLink, parseShareTxParam } from "@/lib/soda/sharing"

import { DEEP_LINK_URL, DeepLink } from "./DeepLink"

const TX_HASH = `0x${"ab".repeat(32)}`

describe("DeepLink ?shareTx= preservation across login", () => {
  let storage: Map<string, string>

  beforeEach(() => {
    storage = new Map<string, string>()
    mocks.push.mockReset()
    mocks.signer = null
    mocks.effectCallback = null

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("saves /{locale}?shareTx= while logged out and restores it on login", () => {
    const shareUrl = new URL(
      buildShareLink("https://wallet.example", "/en", TX_HASH),
    )
    vi.stubGlobal("window", {
      location: {
        pathname: shareUrl.pathname,
        search: shareUrl.search,
        hash: shareUrl.hash,
      },
    })

    // 1. Visitor lands on /en?shareTx=0x... before logging in.
    DeepLink()
    expect(storage.get(DEEP_LINK_URL)).toBe(`/en?shareTx=${TX_HASH}`)
    expect(mocks.push).not.toHaveBeenCalled()

    // 2. Login completes; DeepLink restores the saved ?shareTx= URL and clears storage.
    mocks.signer = {
      EVM: { address: "0x00000000000000000000000000000000000000A1" },
    }
    DeepLink()

    expect(storage.get(DEEP_LINK_URL)).toBeUndefined()
    expect(mocks.push).toHaveBeenCalledTimes(1)
    const pushedUrl = mocks.push.mock.calls[0][0] as string
    expect(pushedUrl).toBe(`/en?shareTx=${TX_HASH}`)

    // 3. ShareTxLinkHandler receives the exact query param and parses the tx hash.
    const restored = new URL(pushedUrl, "https://wallet.example")
    expect(parseShareTxParam(restored.searchParams)).toBe(TX_HASH)
  })
})
