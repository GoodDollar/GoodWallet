"use client"

import { useCallback, useRef, useState } from "react"
import { createToast } from "ui"

import { type BubbleToken, CELO_MAINNET_CHAIN_ID } from "@/lib/soda/config"
import { describeUnlockError, unlockBubbleClient } from "@/lib/soda/unlock"
import { refreshSodaBalances, useSodaClient } from "@/lib/soda/useSodaBalances"
import { useTranslation } from "@/translations"

/**
 * The one "Unlock private balance" action every entry point uses (Home badge, balance split, Send toggle / inline
 * link, shield drawer): Bubble onboarding (one signature + AES key) through `unlockBubbleClient`, with
 *
 * - `isUnlocking` for a loading state, and a synchronous guard so a double click starts one onboarding;
 * - on any failure, an error toast plus `error` (a human-readable sentence) for an inline message. It never fails
 *   silently, including when unlocking returns without the account becoming onboarded.
 *
 * `unlock()` resolves to `true` once the private key is in place, `false` otherwise.
 */
export const useBubbleUnlock = (token: BubbleToken | undefined) => {
  const t = useTranslation().translations.bubble
  const client = useSodaClient(token?.chainId ?? CELO_MAINNET_CHAIN_ID)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [error, setError] = useState<string>()
  const running = useRef(false)

  const unlock = useCallback(async (): Promise<boolean> => {
    if (running.current) return false
    running.current = true
    setIsUnlocking(true)
    setError(undefined)
    try {
      await unlockBubbleClient(token ? client : undefined)
      void refreshSodaBalances()
      return true
    } catch (e) {
      console.error("Bubble: unlock failed", e)
      const reason = describeUnlockError(e, t.unlockErrors)
      setError(reason)
      createToast({
        message: `${t.unlockFailed}: ${reason}`,
        status: "error",
        autoClose: true,
      })
      return false
    } finally {
      running.current = false
      setIsUnlocking(false)
    }
  }, [client, token, t])

  return { unlock, isUnlocking, error }
}
