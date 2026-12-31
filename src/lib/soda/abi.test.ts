import {
  type Abi,
  type AbiEvent,
  type AbiFunction,
  encodeFunctionData,
  keccak256,
  toEventSelector,
  toFunctionSelector,
  toHex,
} from "viem"
import { describe, expect, it } from "vitest"

import { CONFIDENTIAL_TOKEN_ABI, ERC20_ABI } from "./abi"

const ABI: Abi = CONFIDENTIAL_TOKEN_ABI
const fn = (name: string) =>
  ABI.find(
    (item): item is AbiFunction =>
      item.type === "function" && item.name === name,
  )
const ev = (name: string) =>
  ABI.find(
    (item): item is AbiEvent => item.type === "event" && item.name === name,
  )

const selector = (signature: string) => keccak256(toHex(signature)).slice(0, 10)

const FUNCTIONS: Record<string, string> = {
  confidentialBalanceOf: "confidentialBalanceOf(address)",
  wrap: "wrap(address,uint256)",
  confidentialTransfer: "confidentialTransfer(address,bytes32,bytes)",
  unwrap: "unwrap(address,address,bytes32,bytes)",
  claimUnwrapped: "claimUnwrapped(bytes32)",
  underlying: "underlying()",
  rate: "rate()",
}

const EVENTS: Record<string, string> = {
  ConfidentialTransfer: "ConfidentialTransfer(address,address,bytes32)",
  UnwrapRequested: "UnwrapRequested(address,bytes32,bytes32)",
  UnwrapFinalized: "UnwrapFinalized(address,bytes32,bytes32,uint256)",
  UnwrapParked: "UnwrapParked(address,bytes32,address,uint256)",
  UnwrapClaimed: "UnwrapClaimed(address,bytes32,uint256)",
}

describe("CONFIDENTIAL_TOKEN_ABI", () => {
  it.each(
    Object.entries(FUNCTIONS),
  )("%s has the ERC-7984 signature and keccak selector", (name, signature) => {
    const item = fn(name)
    expect(item).toBeDefined()
    const viemSelector = toFunctionSelector(item as AbiFunction)
    expect(viemSelector).toBe(toFunctionSelector(`function ${signature}`))
    expect(viemSelector).toBe(selector(signature))
  })

  it("pins well-known selectors", () => {
    expect(toFunctionSelector(fn("wrap") as AbiFunction)).toBe("0xbf376c7a")
    expect(toFunctionSelector(fn("underlying") as AbiFunction)).toBe(
      "0x6f307dc3",
    )
    expect(toFunctionSelector(fn("rate") as AbiFunction)).toBe("0x2c4e722e")
  })

  it.each(
    Object.entries(EVENTS),
  )("event %s has the expected topic0", (name, signature) => {
    const item = ev(name)
    expect(item).toBeDefined()
    expect(toEventSelector(item as AbiEvent)).toBe(keccak256(toHex(signature)))
  })

  it("has the right mutability and outputs", () => {
    expect(fn("confidentialBalanceOf")?.stateMutability).toBe("view")
    expect(fn("confidentialBalanceOf")?.outputs[0].type).toBe("bytes32")
    expect(fn("underlying")?.outputs[0].type).toBe("address")
    expect(fn("rate")?.outputs[0].type).toBe("uint256")
    expect(fn("wrap")?.stateMutability).toBe("nonpayable")
    expect(fn("claimUnwrapped")?.outputs).toHaveLength(0)
  })

  it("indexes the event arguments used for log filtering", () => {
    const indexed = (name: string) =>
      ev(name)
        ?.inputs.filter((i) => i.indexed)
        .map((i) => i.name)
    expect(indexed("ConfidentialTransfer")).toEqual(["from", "to", "amount"])
    expect(indexed("UnwrapRequested")).toEqual(["receiver", "unwrapRequestId"])
    expect(indexed("UnwrapFinalized")).toEqual(["receiver", "unwrapRequestId"])
    expect(indexed("UnwrapParked")).toEqual([
      "receiver",
      "unwrapRequestId",
      "holder",
    ])
  })

  it("encodes calldata starting with the selector", () => {
    const data = encodeFunctionData({
      abi: CONFIDENTIAL_TOKEN_ABI,
      functionName: "confidentialTransfer",
      args: [
        "0x000000000000000000000000000000000000dEaD",
        `0x${"11".repeat(32)}`,
        "0x1234",
      ],
    })
    expect(data.slice(0, 10)).toBe(
      selector("confidentialTransfer(address,bytes32,bytes)"),
    )
  })
})

describe("ERC20_ABI", () => {
  it("has standard ERC-20 selectors", () => {
    const get = (name: string) =>
      (ERC20_ABI as Abi).find(
        (i): i is AbiFunction => i.type === "function" && i.name === name,
      ) as AbiFunction
    expect(toFunctionSelector(get("balanceOf"))).toBe("0x70a08231")
    expect(toFunctionSelector(get("allowance"))).toBe("0xdd62ed3e")
    expect(toFunctionSelector(get("approve"))).toBe("0x095ea7b3")
  })
})
