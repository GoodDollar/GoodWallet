/**
 * A drawer with `dismissible={false}` (e.g. while a transaction runs) must not close on a backdrop click, Escape or
 * drag-to-dismiss, and must stay visible; closing it through `open` still works.
 *
 * There is no DOM in this test environment, so React's state, ref and effect hooks run on a minimal stand-in and the
 * drawer nodes are fakes that record their attributes.
 */
import type { EffectCallback, ReactElement, ReactNode, RefObject } from "react"
import { isValidElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** Hook slots of the one component under test, kept across renders by call order. */
const slots: unknown[] = []
let cursor = 0
const pendingEffects: (() => void)[] = []

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>()
  const slot = <T,>(init: () => T): [T, number] => {
    const i = cursor++
    if (!(i in slots)) slots[i] = init()
    return [slots[i] as T, i]
  }
  return {
    ...react,
    useState: <T,>(initial: T) => {
      const [value, i] = slot(() => initial)
      return [value, (next: T) => void (slots[i] = next)]
    },
    useRef: <T,>(initial: T) => slot(() => ({ current: initial }))[0],
    useEffect: (effect: EffectCallback, deps?: unknown[]) => {
      const [state] = slot(() => ({
        deps: undefined as unknown[] | undefined,
        cleanup: undefined as ReturnType<EffectCallback>,
      }))
      if (
        state.deps &&
        deps &&
        deps.length === state.deps.length &&
        deps.every((d, k) => Object.is(d, state.deps?.[k]))
      ) {
        return
      }
      state.deps = deps
      pendingEffects.push(() => {
        state.cleanup?.()
        state.cleanup = effect()
      })
    },
  }
})

import { Drawer } from "./Drawer"
import { useDrawerClose } from "./useDrawerClose"

class FakeElement extends EventTarget {
  attributes = new Set<string>()
  style = {
    values: new Map<string, string>(),
    setProperty(name: string, value: string) {
      this.values.set(name, value)
    },
  }
  toggleAttribute(name: string, force?: boolean) {
    if (force ?? !this.attributes.has(name)) this.attributes.add(name)
    else this.attributes.delete(name)
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  getBoundingClientRect() {
    return { height: 400 }
  }
  setPointerCapture() {}
}

const event = <T extends object>(type: string, fields: T) =>
  Object.assign(new Event(type), fields)

/** Renders `render` once and runs the effects it scheduled, like a commit. */
const commit = <T,>(render: () => T): T => {
  cursor = 0
  const result = render()
  for (const effect of pendingEffects.splice(0)) effect()
  return result
}

beforeEach(() => {
  slots.length = 0
  pendingEffects.length = 0
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { body: { style: {} } }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const setup = (dismissible: boolean) => {
  const onClose = vi.fn()
  const panel = new FakeElement()
  const backdrop = new FakeElement()
  const render = (open = true, isDismissible = dismissible) =>
    commit(() => {
      const hook = useDrawerClose(open, onClose, isDismissible)
      hook.panelRef.current = panel as unknown as HTMLDivElement
      hook.backdropRef.current = backdrop as unknown as HTMLDivElement
      return hook
    })
  let hook = render()
  const closing = () =>
    panel.attributes.has("closing") || backdrop.attributes.has("closing")
  /** The close animation ending: unmounts and reports the close if one was triggered. */
  const finishAnimation = () => {
    hook.onAnimationEnd({
      currentTarget: panel,
      target: panel,
    } as unknown as React.AnimationEvent)
    hook = render()
  }
  const drag = (distance: number) => {
    hook.onPointerDown({
      target: panel,
      pointerId: 1,
      clientY: 100,
    } as unknown as React.PointerEvent)
    panel.dispatchEvent(event("pointermove", { clientY: 100 + distance }))
    panel.dispatchEvent(event("pointerup", { clientY: 100 + distance }))
  }
  return {
    onClose,
    panel,
    closing,
    finishAnimation,
    drag,
    hook: () => hook,
    rerender: (open?: boolean, isDismissible?: boolean) => {
      hook = render(open, isDismissible)
    },
  }
}

const escape = () => document.dispatchEvent(event("keydown", { key: "Escape" }))

describe("useDrawerClose", () => {
  it.each([
    ["Escape", (_: ReturnType<typeof setup>) => escape()],
    [
      "a backdrop click",
      (d: ReturnType<typeof setup>) => d.hook().requestClose(),
    ],
    ["drag-to-dismiss", (d: ReturnType<typeof setup>) => d.drag(300)],
  ])("closes on %s when dismissible", (_name, dismiss) => {
    const drawer = setup(true)
    dismiss(drawer)
    expect(drawer.closing()).toBe(true)
    drawer.finishAnimation()
    expect(drawer.hook().visible).toBe(false)
    expect(drawer.onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ["Escape", (_: ReturnType<typeof setup>) => escape()],
    [
      "a backdrop click",
      (d: ReturnType<typeof setup>) => d.hook().requestClose(),
    ],
    ["drag-to-dismiss", (d: ReturnType<typeof setup>) => d.drag(300)],
  ])("ignores %s and stays visible when not dismissible", (_name, dismiss) => {
    const drawer = setup(false)
    dismiss(drawer)
    expect(drawer.closing()).toBe(false)
    drawer.finishAnimation()
    expect(drawer.hook().visible).toBe(true)
    expect(drawer.onClose).not.toHaveBeenCalled()
  })

  it("snaps a drag back instead of dismissing when not dismissible", () => {
    const drawer = setup(false)
    drawer.drag(300)
    expect(drawer.panel.attributes.has("dragging")).toBe(false)
    expect(drawer.panel.style.values.get("--drag")).toBe("0px")
  })

  it("follows a change of dismissible, including mid-drag", () => {
    const drawer = setup(true)
    drawer.rerender(true, false)
    escape()
    drawer.drag(300)
    expect(drawer.closing()).toBe(false)

    drawer.rerender(true, true)
    escape()
    expect(drawer.closing()).toBe(true)
  })

  it("still closes when the parent sets open to false", () => {
    const drawer = setup(false)
    drawer.rerender(false)
    expect(drawer.closing()).toBe(true)
    drawer.finishAnimation()
    expect(drawer.hook().visible).toBe(false)
    expect(drawer.onClose).toHaveBeenCalledOnce()
  })
})

type AnyElement = ReactElement<Record<string, unknown>>

describe("Drawer", () => {
  it("does not close on a backdrop click when not dismissible", () => {
    const onClose = vi.fn()
    const backdrop = new FakeElement()
    const panel = new FakeElement()
    const render = (dismissible: boolean) =>
      commit(() => {
        const tree = Drawer({
          open: true,
          onClose,
          dismissible,
          children: "content" as ReactNode,
        }) as AnyElement
        const panelElement = tree.props.children as AnyElement
        ;(tree.props.ref as RefObject<unknown>).current = backdrop
        ;(panelElement.props.ref as RefObject<unknown>).current = panel
        return tree
      })

    let tree = render(false)
    expect(isValidElement(tree)).toBe(true)
    ;(tree.props.onClick as () => void)()
    expect(backdrop.attributes.has("closing")).toBe(false)
    expect(panel.attributes.has("closing")).toBe(false)

    tree = render(true)
    ;(tree.props.onClick as () => void)()
    expect(backdrop.attributes.has("closing")).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })
})
