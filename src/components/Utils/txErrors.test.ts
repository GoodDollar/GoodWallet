import { describe, expect, it } from "vitest"

import en from "@/translations/translations/en"

import {
  classifyTxError,
  isHumanReadableMessage,
  toFriendlyTxError,
} from "./txErrors"

const txErrors = en.bubble.txErrors

/** What ethers v6 throws when the RPC rejects a broadcast for lack of gas funds. */
const ETHERS_INSUFFICIENT_FUNDS_MESSAGE =
  'insufficient funds for intrinsic transaction cost (transaction="0x02f8b182a4ec80843b9aca00850ba43b74008316e36094' +
  '9b58a8555f347e1815ad1baebf7f7b45a27d9bc680b844", info={ "error": { "code": -32000, "message": ' +
  '"insufficient funds for gas * price + value: balance 1000, tx cost 3900000000000000, overshot 3899999999999000" } }, ' +
  "code=INSUFFICIENT_FUNDS, version=6.13.4)"

const makeEthersInsufficientFundsError = () =>
  Object.assign(new Error(ETHERS_INSUFFICIENT_FUNDS_MESSAGE), {
    code: "INSUFFICIENT_FUNDS",
    shortMessage: "insufficient funds for intrinsic transaction cost",
    info: {
      error: {
        code: -32000,
        message:
          "insufficient funds for gas * price + value: balance 1000, tx cost 3900000000000000, overshot 3899999999999000",
      },
    },
  })

describe("classifyTxError", () => {
  it("detects ethers INSUFFICIENT_FUNDS errors", () => {
    expect(classifyTxError(makeEthersInsufficientFundsError())).toBe(
      "insufficientGas",
    )
  })

  it("detects the raw JSON-RPC 'insufficient funds for gas * price + value' message", () => {
    expect(
      classifyTxError(
        new Error(
          '{"jsonrpc":"2.0","id":7,"error":{"code":-32000,"message":"insufficient funds for gas * price + value: balance 0, tx cost 26000000000000000, overshot 26000000000000000"}}',
        ),
      ),
    ).toBe("insufficientGas")
    expect(
      classifyTxError({
        code: -32000,
        message: "insufficient funds for gas * price + value",
      }),
    ).toBe("insufficientGas")
    expect(classifyTxError("insufficient funds for gas * price + value")).toBe(
      "insufficientGas",
    )
  })

  it("detects viem's InsufficientFundsError through the cause chain", () => {
    const viemError = Object.assign(new Error("Execution failed"), {
      name: "TransactionExecutionError",
      cause: Object.assign(new Error("The total cost exceeds the balance"), {
        name: "InsufficientFundsError",
      }),
    })
    expect(classifyTxError(viemError)).toBe("insufficientGas")
  })

  it("classifies rejections, pending nonces, reverts and network failures", () => {
    expect(
      classifyTxError(
        Object.assign(new Error("user rejected action"), {
          code: "ACTION_REJECTED",
        }),
      ),
    ).toBe("rejected")
    expect(classifyTxError({ code: 4001, message: "denied" })).toBe("rejected")
    expect(classifyTxError(new Error("nonce too low: next nonce 12"))).toBe(
      "pendingTx",
    )
    expect(
      classifyTxError(
        new Error(
          "The transaction failed on chain (0x3f5a9c2b7d1e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4a).",
        ),
      ),
    ).toBe("reverted")
    expect(classifyTxError(new TypeError("Failed to fetch"))).toBe("network")
  })

  it("is unknown for anything else", () => {
    expect(
      classifyTxError(new Error("Unlock your private balance first.")),
    ).toBe("unknown")
    expect(classifyTxError(undefined)).toBe("unknown")
  })
})

describe("toFriendlyTxError", () => {
  it("maps insufficient gas to a plain-English message with the native symbol", () => {
    const result = toFriendlyTxError(
      makeEthersInsufficientFundsError(),
      txErrors,
      "CELO",
    )
    expect(result).toEqual({
      kind: "insufficientGas",
      message:
        "Not enough CELO for the network fee. Add a little CELO and try again.",
    })
  })

  it("never returns raw JSON-RPC payloads", () => {
    const raw = new Error(
      'could not coalesce error (error={ "code": -32603, "message": "Internal JSON-RPC error." }, payload={ "id": 9, "jsonrpc": "2.0", "method": "eth_sendRawTransaction" }, code=UNKNOWN_ERROR, version=6.13.4)',
    )
    const result = toFriendlyTxError(raw, txErrors, "CELO")
    expect(result.kind).toBe("unknown")
    expect(result.message).toBe(txErrors.unknown)
    for (const error of [raw, makeEthersInsufficientFundsError()]) {
      const { message } = toFriendlyTxError(error, txErrors, "CELO")
      expect(message).not.toMatch(/[{}]|jsonrpc|-320\d\d|code=/i)
    }
  })

  it("keeps short human-readable messages (e.g. from the Bubble client)", () => {
    expect(
      toFriendlyTxError(
        new Error(
          "Nothing was sent: your private balance does not cover this amount.",
        ),
        txErrors,
        "CELO",
      ),
    ).toEqual({
      kind: "unknown",
      message:
        "Nothing was sent: your private balance does not cover this amount.",
    })
  })

  it("uses the translated copy for known kinds", () => {
    expect(
      toFriendlyTxError(
        { code: "ACTION_REJECTED", message: "user rejected action" },
        txErrors,
        "CELO",
      ).message,
    ).toBe(txErrors.rejected)
  })

  it("explains a receipt timeout as a still-pending transaction, not a dead network", () => {
    // What viem's waitForTransactionReceipt throws after its timeout.
    const timeout = Object.assign(
      new Error(
        `Timed out while waiting for transaction with hash "0x${"ab".repeat(32)}" to be confirmed.`,
      ),
      { name: "WaitForTransactionReceiptTimeoutError" },
    )
    expect(classifyTxError(timeout)).toBe("confirmationTimeout")
    expect(toFriendlyTxError(timeout, txErrors, "CELO")).toEqual({
      kind: "confirmationTimeout",
      message: txErrors.confirmationTimeout,
    })
  })

  it("falls back to the network message when no timeout copy is given", () => {
    const { confirmationTimeout: _, ...withoutTimeout } = txErrors
    expect(
      toFriendlyTxError(
        new Error("Timed out while waiting for transaction to be confirmed."),
        withoutTimeout,
        "CELO",
      ).message,
    ).toBe(txErrors.network)
  })

  it("still treats generic timeouts as network errors", () => {
    expect(classifyTxError(new Error("request timed out"))).toBe("network")
  })
})

describe("isHumanReadableMessage", () => {
  it("accepts plain sentences", () => {
    expect(isHumanReadableMessage("Enter a valid recipient address.")).toBe(
      true,
    )
  })

  it("rejects JSON, ethers dumps, long hex and empty text", () => {
    expect(isHumanReadableMessage('{"code":-32000}')).toBe(false)
    expect(
      isHumanReadableMessage("missing revert data (code=CALL_EXCEPTION)"),
    ).toBe(false)
    expect(isHumanReadableMessage(`bad input 0x${"ab".repeat(32)}`)).toBe(false)
    expect(isHumanReadableMessage("   ")).toBe(false)
    expect(isHumanReadableMessage("x".repeat(161))).toBe(false)
  })
})
