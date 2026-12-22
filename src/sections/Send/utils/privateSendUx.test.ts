import { describe, expect, it, vi } from "vitest"

// Bubble privacy is off by default (CI never sets the flag); the token lookup needs it on.
vi.mock("@/lib/soda/flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))

import { CELO_BUBBLE } from "@/lib/soda/config"
import en from "@/translations/translations/en"

import {
  buildPrivateSendSteps,
  classifyPrivateReadiness,
  computeSendLimit,
  exceedsSendLimit,
  getPrivateSendStepKinds,
  getShieldDeficit,
  mergeStepKinds,
  resolvePublicBalance,
  sendableBubbleToken,
} from "./privateSendUx"

const copy = en.bubble.privateSend
const G = 10n ** 18n

describe("classifyPrivateReadiness", () => {
  it("is 1 step when the private balance covers the amount", () => {
    expect(
      classifyPrivateReadiness({
        amount: 10n * G,
        publicBalance: 0n,
        privateBalance: 10n * G,
      }),
    ).toBe("ready")
    expect(
      classifyPrivateReadiness({
        amount: 5n * G,
        publicBalance: 100n * G,
        privateBalance: 20n * G,
      }),
    ).toBe("ready")
  })

  it("is 2 steps when public + private covers the amount but private alone does not", () => {
    expect(
      classifyPrivateReadiness({
        amount: 30n * G,
        publicBalance: 25n * G,
        privateBalance: 10n * G,
      }),
    ).toBe("needsShield")
    expect(
      classifyPrivateReadiness({
        amount: 30n * G,
        publicBalance: 30n * G,
        privateBalance: 0n,
      }),
    ).toBe("needsShield")
  })

  it("is insufficient when public + private does not cover the amount", () => {
    expect(
      classifyPrivateReadiness({
        amount: 50n * G,
        publicBalance: 25n * G,
        privateBalance: 10n * G,
      }),
    ).toBe("insufficient")
  })

  it("describes what a send would take while no amount is entered", () => {
    expect(
      classifyPrivateReadiness({
        amount: 0n,
        publicBalance: 0n,
        privateBalance: 1n,
      }),
    ).toBe("ready")
    expect(
      classifyPrivateReadiness({
        amount: 0n,
        publicBalance: 5n * G,
        privateBalance: 0n,
      }),
    ).toBe("needsShield")
    expect(
      classifyPrivateReadiness({
        amount: 0n,
        publicBalance: 0n,
        privateBalance: 0n,
      }),
    ).toBe("insufficient")
  })

  it("is locked while the private balance is not decrypted", () => {
    expect(
      classifyPrivateReadiness({
        amount: 1n,
        publicBalance: 100n,
        privateBalance: null,
      }),
    ).toBe("locked")
  })
})

describe("getShieldDeficit", () => {
  it("is the shortfall of the private balance", () => {
    expect(getShieldDeficit({ amount: 30n, privateBalance: 10n })).toBe(20n)
    expect(getShieldDeficit({ amount: 30n, privateBalance: null })).toBe(30n)
    expect(getShieldDeficit({ amount: 30n, privateBalance: 40n })).toBe(0n)
  })
})

describe("resolvePublicBalance", () => {
  it("prefers GoodWallet's live token balance over a stale Bubble 0n", () => {
    expect(
      resolvePublicBalance({
        walletBalance: 10n * G,
        walletBalanceIsLive: true,
        bubbleBalance: 0n,
      }),
    ).toBe(10n * G)
  })

  it("uses GoodWallet's balance while the Bubble hook is still loading", () => {
    expect(
      resolvePublicBalance({
        walletBalance: 10n * G,
        walletBalanceIsLive: true,
        bubbleBalance: undefined,
      }),
    ).toBe(10n * G)
  })

  it("falls back to Bubble only when GoodWallet does not list the token", () => {
    expect(
      resolvePublicBalance({
        walletBalance: 0n,
        walletBalanceIsLive: false,
        bubbleBalance: 3n * G,
      }),
    ).toBe(3n * G)
    expect(
      resolvePublicBalance({
        walletBalance: 0n,
        walletBalanceIsLive: false,
        bubbleBalance: undefined,
      }),
    ).toBe(0n)
    expect(
      resolvePublicBalance({
        walletBalance: undefined,
        walletBalanceIsLive: false,
        bubbleBalance: undefined,
      }),
    ).toBeUndefined()
  })
})

describe("sendableBubbleToken", () => {
  const walletToken = (
    token: (typeof CELO_BUBBLE.tokens)[number],
    decimals = token.underlyingDecimals,
  ) => ({ chainId: token.chainId, address: token.underlying, decimals })

  it("returns the Bubble token when the wallet token has the same decimals", () => {
    for (const token of CELO_BUBBLE.tokens) {
      expect(sendableBubbleToken(walletToken(token))).toBe(token)
      expect(
        sendableBubbleToken({
          ...walletToken(token),
          address: token.underlying.toLowerCase(),
        }),
      ).toBe(token)
    }
  })

  it("fails closed when the wallet token's decimals differ from the Bubble config", () => {
    for (const token of CELO_BUBBLE.tokens) {
      for (const decimals of [
        token.underlyingDecimals - 1,
        token.underlyingDecimals + 1,
        0,
      ]) {
        expect(
          sendableBubbleToken(walletToken(token, decimals)),
        ).toBeUndefined()
      }
    }
  })

  it("is undefined for a token Bubble does not wrap, another chain, or no token", () => {
    const [gd] = CELO_BUBBLE.tokens
    expect(
      sendableBubbleToken({
        chainId: gd.chainId,
        address: "0x765DE816845861e75A25fCA122bb6898B8B1282a",
        decimals: 18,
      }),
    ).toBeUndefined()
    expect(
      sendableBubbleToken({ ...walletToken(gd), chainId: 1 }),
    ).toBeUndefined()
    expect(sendableBubbleToken(undefined)).toBeUndefined()
  })
})

describe("computeSendLimit", () => {
  const CELO = 10n ** 18n
  const gasPrice = 25n * 10n ** 9n
  const privateFee = gasPrice * 1_500_000n

  it("10 G$ public, 0 private, no CELO: 10 G$ is still available and 10 does not exceed it", () => {
    const limit = computeSendLimit({
      publicBalance: 10n * G,
      privateBalance: 0n,
      isPrivate: true,
      isNativeToken: false,
      networkFee: privateFee,
      nativeBalance: 0n,
    })
    expect(limit.maxUnits).toBe(10n * G)
    // Gas is reported separately (low-gas banner), not as "exceeds your balance".
    expect(limit.isGasInsufficient).toBe(true)
    expect(exceedsSendLimit(10n * G, limit.maxUnits)).toBe(false)
    expect(exceedsSendLimit(10n * G + 1n, limit.maxUnits)).toBe(true)
  })

  it("10 G$ public with CELO for gas, private locked", () => {
    const limit = computeSendLimit({
      publicBalance: 10n * G,
      privateBalance: null,
      isPrivate: true,
      isNativeToken: false,
      networkFee: privateFee,
      nativeBalance: CELO,
    })
    expect(limit).toEqual({ maxUnits: 10n * G, isGasInsufficient: false })
    expect(exceedsSendLimit(10n * G, limit.maxUnits)).toBe(false)
  })

  it("adds the private balance for a private send", () => {
    expect(
      computeSendLimit({
        publicBalance: 10n * G,
        privateBalance: 5n * G,
        isPrivate: true,
        isNativeToken: false,
        networkFee: 1n,
        nativeBalance: CELO,
      }).maxUnits,
    ).toBe(15n * G)
  })

  it("is the public balance for a public ERC-20 send, even without gas", () => {
    expect(
      computeSendLimit({
        publicBalance: 10n * G,
        privateBalance: 5n * G,
        isPrivate: false,
        isNativeToken: false,
        networkFee: privateFee,
        nativeBalance: 0n,
      }),
    ).toEqual({ maxUnits: 10n * G, isGasInsufficient: true })
  })

  it("subtracts the fee from a native-token send and floors at zero", () => {
    expect(
      computeSendLimit({
        publicBalance: CELO,
        privateBalance: null,
        isPrivate: false,
        isNativeToken: true,
        networkFee: 1000n,
        nativeBalance: CELO,
      }).maxUnits,
    ).toBe(CELO - 1000n)
    expect(
      computeSendLimit({
        publicBalance: 500n,
        privateBalance: null,
        isPrivate: false,
        isNativeToken: true,
        networkFee: 1000n,
        nativeBalance: 500n,
      }),
    ).toEqual({ maxUnits: 0n, isGasInsufficient: true })
  })
})

describe("10 G$ public / 0 private end to end", () => {
  // What usePrivateSendState + useAmountLimits do: resolve the public balance, then the limit, then validate.
  const run = (bubbleBalance: bigint | undefined, nativeBalance: bigint) => {
    const publicBalance = resolvePublicBalance({
      walletBalance: 10n * G,
      walletBalanceIsLive: true,
      bubbleBalance,
    })
    if (publicBalance === undefined) throw new Error("no public balance")
    const limit = computeSendLimit({
      publicBalance,
      privateBalance: 0n,
      isPrivate: true,
      isNativeToken: false,
      networkFee: 25n * 10n ** 9n * 1_500_000n,
      nativeBalance,
    })
    return { publicBalance, limit }
  }

  for (const [label, bubbleBalance] of [
    ["Bubble hook returns 0n", 0n],
    ["Bubble hook still loading", undefined],
    ["Bubble hook agrees", 10n * G],
  ] as const) {
    for (const nativeBalance of [0n, 10n ** 18n]) {
      it(`${label}, ${nativeBalance === 0n ? "no" : "some"} CELO`, () => {
        const { publicBalance, limit } = run(bubbleBalance, nativeBalance)
        expect(publicBalance).toBe(10n * G)
        expect(limit.maxUnits).toBe(10n * G)
        expect(exceedsSendLimit(10n * G, limit.maxUnits)).toBe(false)
        // Private 0 -> the send shields first: 2 steps, not "insufficient".
        expect(
          classifyPrivateReadiness({
            amount: 10n * G,
            publicBalance,
            privateBalance: 0n,
          }),
        ).toBe("needsShield")
      })
    }
  }
})

describe("private send steps", () => {
  const base = {
    symbol: "G$",
    amountText: "100 G$",
    recipientText: "0x1234...abcd",
  }

  it("is a single confidential transfer when the private balance covers it", () => {
    const steps = buildPrivateSendSteps(
      { ...base, needsShield: false, needsApproval: false },
      copy,
    )
    expect(steps.map((step) => step.kind)).toEqual(["confidentialTransfer"])
    expect(steps[0]).toEqual({
      kind: "confidentialTransfer",
      title: "Confidential transfer",
      description: "Send 100 G$ privately to 0x1234...abcd",
      signing:
        "Approve sending 100 G$ privately to 0x1234...abcd. Transfer details stay hidden on-chain.",
    })
  })

  it("ignores needsApproval when nothing is shielded", () => {
    expect(
      getPrivateSendStepKinds({ needsShield: false, needsApproval: true }),
    ).toEqual(["confidentialTransfer"])
  })

  it("shields first, then transfers, when the private balance is short", () => {
    const steps = buildPrivateSendSteps(
      {
        ...base,
        shieldAmountText: "60 G$",
        needsShield: true,
        needsApproval: false,
      },
      copy,
    )
    expect(steps.map((step) => step.kind)).toEqual([
      "wrap",
      "confidentialTransfer",
    ])
    expect(steps[0]).toEqual({
      kind: "wrap",
      title: "Shield 60 G$",
      description: "Move to your private balance",
      signing:
        "Shield 60 G$ into your private balance — funds stay in your wallet",
    })
    expect(steps[1].description).toBe("Send 100 G$ privately to 0x1234...abcd")
  })

  it("shields the full amount when no shield amount is given", () => {
    const [shield] = buildPrivateSendSteps(
      { ...base, needsShield: true, needsApproval: false },
      copy,
    )
    expect(shield.title).toBe("Shield 100 G$")
  })

  it("adds a one-time approval before shielding when the allowance is missing", () => {
    const steps = buildPrivateSendSteps(
      { ...base, needsShield: true, needsApproval: true },
      copy,
    )
    expect(steps.map((step) => step.kind)).toEqual([
      "approve",
      "wrap",
      "confidentialTransfer",
    ])
    expect(steps[0]).toEqual({
      kind: "approve",
      title: "One-time approval",
      description: "Allow shielding G$",
      signing: "One-time token approval to allow shielding G$",
    })
  })

  it("merges runtime steps into the planned order", () => {
    expect(
      mergeStepKinds(["wrap", "confidentialTransfer"], ["approve", "wrap"]),
    ).toEqual(["approve", "wrap", "confidentialTransfer"])
    expect(mergeStepKinds(["confidentialTransfer"], [])).toEqual([
      "confidentialTransfer",
    ])
  })
})
