import type { BubbleStep } from "@/lib/soda/client"
import type { BubbleTranslations } from "@/translations/types"

/** Translated progress text for a Bubble client step (shield, unshield, claim, onboarding). */
export const describeBubbleStep = (
  step: BubbleStep,
  steps: BubbleTranslations["steps"],
): string => {
  switch (step.key) {
    case "approve":
    case "shield":
    case "unshield":
    case "awaitRelease":
    case "claim":
      return steps[step.key](step.symbol)
    default:
      return steps[step.key]
  }
}
