"use client"

import { useMemo } from "react"

import { useTokenBalances } from "./index"
import { getVisibleBalances, type VisibleBalances } from "./visibleBalances"

/**
 * Balances with hidden spam/dust tokens removed, or undefined until both
 * balances and token metadata are loaded
 */
export function useVisibleBalances(): VisibleBalances | undefined {
  const { balances, tokens } = useTokenBalances()

  return useMemo(
    () =>
      balances && tokens ? getVisibleBalances(balances, tokens) : undefined,
    [balances, tokens],
  )
}
