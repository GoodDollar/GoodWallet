import { describe, expect, it } from "vitest"

import { resolveChainSelection } from "./chainSelection"

describe("resolveChainSelection", () => {
  it("keeps the selected chain while it still has selectable tokens", () => {
    expect(resolveChainSelection(1, [1, 42220])).toBe(1)
  })

  it("keeps the All selection", () => {
    expect(resolveChainSelection("all", [1, 42220])).toBe("all")
  })

  it("falls back to All when filtering removed every token of the selected chain", () => {
    expect(resolveChainSelection(137, [1, 42220])).toBe("all")
  })

  it("keeps the selection while no chain is available yet", () => {
    expect(resolveChainSelection(137, [])).toBe(137)
  })
})
