import { describe, expect, it } from "vitest"

import { getNamespaceChains } from "./HelperUtils"

describe("getNamespaceChains", () => {
  it("returns the declared chains for a plain namespace key", () => {
    expect(getNamespaceChains("eip155", { chains: ["eip155:1"] })).toEqual([
      "eip155:1",
    ])
  })

  it("includes a chain-shaped namespace key that proposals use without `chains`", () => {
    expect(getNamespaceChains("eip155:42220", {})).toEqual(["eip155:42220"])
  })

  it("does not duplicate a namespace key already listed in `chains`", () => {
    expect(
      getNamespaceChains("eip155:1", { chains: ["eip155:1", "eip155:10"] }),
    ).toEqual(["eip155:1", "eip155:10"])
  })

  it("does not mutate the namespace's own chain list", () => {
    const chains = ["eip155:10"]
    getNamespaceChains("eip155:1", { chains })
    expect(chains).toEqual(["eip155:10"])
  })
})
