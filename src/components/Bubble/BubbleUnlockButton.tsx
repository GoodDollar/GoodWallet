"use client"

import type { MouseEvent } from "react"
import { Icon, type IconSize } from "ui"

import { useTranslation } from "@/translations"

import styles from "./Bubble.module.css"

/**
 * Link-style "Unlock private" action for a `useBubbleUnlock()` state: spinner + "Unlocking…" while it runs, disabled
 * against double clicks.
 */
export const BubbleUnlockButton = ({
  label,
  unlock,
  isUnlocking,
  disabled,
  className = styles.linkButton,
  iconSize,
  stopPropagation,
}: {
  label: string
  unlock: () => Promise<boolean>
  isUnlocking: boolean
  disabled?: boolean
  className?: string
  iconSize?: IconSize
  /** Keep the click from reaching a clickable ancestor (token row, amount card). */
  stopPropagation?: boolean
}) => {
  const t = useTranslation().translations.bubble
  return (
    <button
      type="button"
      className={className}
      disabled={disabled || isUnlocking}
      aria-busy={isUnlocking}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        if (stopPropagation) e.stopPropagation()
        void unlock()
      }}
    >
      <Icon
        name={isUnlocking ? "BsArrowRepeat" : "BsUnlockFill"}
        size={iconSize}
        spin={isUnlocking}
      />
      {isUnlocking ? t.unlocking : label}
    </button>
  )
}

/** Inline reason for the last failed unlock (the toast disappears; this stays until the next attempt). */
export const BubbleUnlockError = ({
  error,
  className = styles.inlineError,
}: {
  error: string | undefined
  className?: string
}) =>
  error ? (
    <span role="alert" className={className}>
      {error}
    </span>
  ) : null
