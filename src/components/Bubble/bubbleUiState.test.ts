import { describe, expect, it } from "vitest"

import {
  canVerify,
  keepsUnshieldAmount,
  privateBadgeState,
} from "./bubbleUiState"

describe("privateBadgeState", () => {
  it("shows a known balance, zero included, whatever the loading state", () => {
    expect(privateBadgeState(5n, false)).toBe("amount")
    expect(privateBadgeState(0n, true)).toBe("amount")
  })

  it("is loading only while the balance is being read", () => {
    expect(privateBadgeState(undefined, true)).toBe("loading")
    expect(privateBadgeState(null, true)).toBe("loading")
  })

  // The private read failed (null), or there is no entry: the public read failed or the whole query was rejected.
  it.each([
    null,
    undefined,
  ])("is unavailable, not loading forever, when the read ended with %s", (privateBalance) => {
    expect(privateBadgeState(privateBalance, false)).toBe("unavailable")
  })
})

describe("canVerify", () => {
  it("offers Verify before any result", () => {
    expect(canVerify(undefined)).toBe(true)
  })

  it("keeps Verify after a denied result, so access granted later can be checked on the same hash", () => {
    expect(canVerify({ permitted: false })).toBe(true)
  })

  it("hides Verify once the transfer is verified as shared", () => {
    expect(canVerify({ permitted: true })).toBe(false)
  })
})

describe("keepsUnshieldAmount", () => {
  it.each([
    "success",
    "claimed",
    "parked",
    "timeout",
  ] as const)("clears the amount after %s: a request exists, a second tap must not create another", (status) => {
    expect(keepsUnshieldAmount(status)).toBe(false)
  })

  it("keeps the amount after a request that paid nothing", () => {
    expect(keepsUnshieldAmount("failed")).toBe(true)
  })
})
