import { describe, expect, it } from "vitest"

import type { BubbleStep } from "@/lib/soda/client"
import da from "@/translations/translations/da"
import en from "@/translations/translations/en"

import { describeBubbleStep } from "./bubbleSteps"

const STEPS: BubbleStep[] = [
  { key: "prepareKey" },
  { key: "signOnboarding" },
  { key: "requestKey" },
  { key: "confirmApproval" },
  { key: "confirmShield" },
  { key: "encryptAmount" },
  { key: "sendTransfer" },
  { key: "confirmUnshield" },
  { key: "confirmClaim" },
  { key: "approve", symbol: "G$" },
  { key: "shield", symbol: "G$" },
  { key: "unshield", symbol: "G$" },
  { key: "awaitRelease", symbol: "G$" },
  { key: "claim", symbol: "G$" },
]

describe("describeBubbleStep", () => {
  it.each([
    ["en", en],
    ["da", da],
  ])("has %s copy for every step", (_, translations) => {
    for (const step of STEPS) {
      const text = describeBubbleStep(step, translations.bubble.steps)
      expect(text.trim().length).toBeGreaterThan(0)
      if ("symbol" in step) expect(text).toContain(step.symbol)
    }
  })

  it("uses the translated copy", () => {
    expect(
      describeBubbleStep({ key: "shield", symbol: "USDC" }, en.bubble.steps),
    ).toBe("Shielding USDC")
    expect(describeBubbleStep({ key: "encryptAmount" }, en.bubble.steps)).toBe(
      "Encrypting the amount",
    )
  })
})
