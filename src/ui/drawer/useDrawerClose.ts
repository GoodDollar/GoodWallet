"use client"

import { useEffect, useRef, useState } from "react"

/**
 * Open/close animation state of a drawer. With `dismissible` false, the user cannot close it (backdrop click, Escape,
 * drag-to-dismiss all do nothing); setting `open` to false still closes it.
 */
export function useDrawerClose(
  open: boolean,
  onClose: () => void,
  dismissible = true,
) {
  const [visible, setVisible] = useState(open)
  const closingRef = useRef(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  // Read at event time: a drag that started while dismissible must not close it once it no longer is.
  const dismissibleRef = useRef(dismissible)
  useEffect(() => {
    dismissibleRef.current = dismissible
  }, [dismissible])

  // sets closing attributes on both nodes, guarded against double-fire
  const triggerClose = () => {
    if (closingRef.current) return
    closingRef.current = true
    panelRef.current?.toggleAttribute("closing", true)
    backdropRef.current?.toggleAttribute("closing", true)
  }

  /** A close the user asked for (backdrop, Escape, drag): ignored while not dismissible. */
  const requestClose = () => {
    if (dismissibleRef.current) triggerClose()
  }

  useEffect(() => {
    if (open) {
      closingRef.current = false
      panelRef.current?.removeAttribute("closing")
      backdropRef.current?.removeAttribute("closing")
      setVisible(true)
    } else {
      triggerClose()
    }
  }, [open, triggerClose])

  // scroll lock + Escape key
  useEffect(() => {
    if (!visible) return
    document.body.style.overflow = "hidden"
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.body.style.overflow = ""
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [visible, requestClose])

  // unmounts after close animation finishes
  const onAnimationEnd = (e: React.AnimationEvent) => {
    if (e.currentTarget !== e.target) return
    if (closingRef.current) {
      setVisible(false)
      onClose()
    }
  }

  // drag-to-dismiss
  const onPointerDown = (e: React.PointerEvent) => {
    const panel = panelRef.current
    if (!panel) return

    const target = e.target as HTMLElement
    target.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const visibleHeight = panel.getBoundingClientRect().height
    const controller = new AbortController()
    const { signal } = controller

    const snapBack = () => {
      panel.removeAttribute("dragging")
      panel.style.setProperty("--drag", "0px")
    }

    target.addEventListener(
      "pointermove",
      (ev: PointerEvent) => {
        const dragY = Math.max(0, ev.clientY - startY)
        panel.toggleAttribute("dragging", true)
        panel.style.setProperty("--drag", dragY + "px")
      },
      { signal },
    )

    target.addEventListener(
      "pointerup",
      (ev: PointerEvent) => {
        controller.abort()
        if (
          dismissibleRef.current &&
          ev.clientY - startY > visibleHeight * 0.2
        ) {
          panel.removeAttribute("dragging")
          triggerClose()
        } else {
          snapBack()
        }
      },
      { signal },
    )

    target.addEventListener(
      "pointercancel",
      () => {
        controller.abort()
        snapBack()
      },
      { signal },
    )

    panel.style.setProperty("--drag", "0px")
  }

  return {
    visible,
    panelRef,
    backdropRef,
    onPointerDown,
    onAnimationEnd,
    requestClose,
  }
}
