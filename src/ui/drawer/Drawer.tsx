"use client"

import type { ReactNode } from "react"

import styles from "./Drawer.module.css"
import { useDrawerClose } from "./useDrawerClose"

export function Drawer({
  open,
  onClose,
  children,
  height,
  dismissible = true,
}: {
  open: boolean
  onClose: () => void
  children?: ReactNode
  height?: "half" | "full"
  /** False while the content must stay open (e.g. a transaction is running): backdrop, Escape and drag do nothing. */
  dismissible?: boolean
}) {
  const {
    visible,
    panelRef,
    backdropRef,
    onPointerDown,
    onAnimationEnd,
    requestClose,
  } = useDrawerClose(open, onClose, dismissible)

  if (!visible) return null

  return (
    <div ref={backdropRef} className={styles.backdrop} onClick={requestClose}>
      <div
        ref={panelRef}
        className={[styles.panel, height && styles[`height-${height}`]]
          .filter(Boolean)
          .join(" ")}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={onPointerDown}
        onAnimationEnd={onAnimationEnd}
      >
        <div className={styles.grabHandle} />
        <div
          className={styles.inner}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
