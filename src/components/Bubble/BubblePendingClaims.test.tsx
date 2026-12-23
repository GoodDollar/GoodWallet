/**
 * Removing a saved unshield claim takes two steps. The record is the only handle GoodWallet has on a parked payout,
 * so a single tap on a claim row must never delete it.
 *
 * The component is stateless (the drawer owns the confirmation state), so it is rendered by calling it and its
 * buttons are found in the returned element tree: no DOM is needed.
 */
import type { ReactElement, ReactNode } from "react"
import { isValidElement } from "react"
import { pad } from "viem"
import { describe, expect, it, vi } from "vitest"

import type { PendingUnwrap } from "@/lib/soda/pendingUnwraps"
import da from "@/translations/translations/da"
import en from "@/translations/translations/en"

vi.mock("ui", () => ({
  Box: ({ children }: { children?: ReactNode }) => children,
  Text: ({ children }: { children?: ReactNode }) => children,
  Icon: ({ name }: { name: string }) => `[${name}]`,
}))
vi.mock("@/translations", () => ({
  useTranslation: () => ({ locale: "en", translations: en }),
}))

import { BubblePendingClaims } from "./BubblePendingClaims"

const entry = (seed: number): PendingUnwrap => ({
  confidential: "0x00000000000000000000000000000000000000c1",
  unwrapRequestId: pad(`0x${seed.toString(16)}`, { size: 32 }),
  hash: pad(`0x${(seed + 0xa0).toString(16)}`, { size: 32 }),
  createdAt: seed,
})
const FIRST = entry(1)
const SECOND = entry(2)

type Props = Parameters<typeof BubblePendingClaims>[0]
type AnyElement = ReactElement<Record<string, unknown>>

/** Renders the component (and the function components inside it) down to host elements and text. */
const expand = (node: ReactNode): ReactNode => {
  if (Array.isArray(node)) return node.map(expand)
  if (!isValidElement(node)) return node
  const element = node as AnyElement
  if (typeof element.type === "function") {
    const render = element.type as (props: unknown) => ReactNode
    return expand(render(element.props))
  }
  return {
    ...element,
    props: {
      ...element.props,
      children: expand(element.props.children as ReactNode),
    },
  }
}

const collect = (node: ReactNode, out: AnyElement[] = []): AnyElement[] => {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
  } else if (isValidElement(node)) {
    const element = node as AnyElement
    out.push(element)
    collect(element.props.children as ReactNode, out)
  }
  return out
}

const textOf = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(textOf).join("")
  if (isValidElement(node)) {
    return textOf((node as AnyElement).props.children as ReactNode)
  }
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : ""
}

const render = (overrides: Partial<Props> = {}) => {
  const handlers = {
    onClaim: vi.fn(),
    onRemoveRequest: vi.fn(),
    onRemoveConfirm: vi.fn(),
    onRemoveCancel: vi.fn(),
  }
  const tree = expand(
    BubblePendingClaims({
      pending: [FIRST, SECOND],
      removing: undefined,
      explorerTxUrl: (hash) => `https://explorer.test/tx/${hash}`,
      ...handlers,
      ...overrides,
    }),
  )
  const buttons = collect(tree).filter((el) => el.type === "button")
  const button = (label: string, index = 0) => {
    const matches = buttons.filter(
      (el) => el.props["aria-label"] === label || textOf(el) === label,
    )
    return matches[index]
  }
  const click = (label: string, index = 0) => {
    const target = button(label, index)
    if (!target) throw new Error(`no "${label}" button #${index}`)
    ;(target.props.onClick as () => void)()
  }
  return { tree, buttons, button, click, text: textOf(tree), handlers }
}

describe("BubblePendingClaims", () => {
  it("renders nothing without saved claims", () => {
    expect(
      BubblePendingClaims({
        ...render().handlers,
        pending: [],
        removing: undefined,
        explorerTxUrl: () => undefined,
      }),
    ).toBeNull()
  })

  it("lists each claim with Claim and a remove button that is labelled as removal, not as cancelling", () => {
    const { buttons, button, text, tree } = render()

    expect(text).toContain(en.bubble.pendingClaims(2))
    expect(buttons.map((el) => el.props["aria-label"] ?? textOf(el))).toEqual([
      en.bubble.claim,
      en.bubble.claimRemove,
      en.bubble.claim,
      en.bubble.claimRemove,
    ])
    expect(button(en.bubble.claimRemove)?.props.title).toBe(
      en.bubble.claimRemove,
    )
    expect(button(en.bubble.cancel)).toBeUndefined()
    // No confirmation is open, so nothing on screen can delete a record.
    expect(button(en.bubble.claimRemoveConfirm)).toBeUndefined()
    expect(text).not.toContain(en.bubble.claimRemoveTitle)

    const links = collect(tree).filter((el) => el.type === "a")
    expect(links.map((el) => el.props.href)).toEqual([
      `https://explorer.test/tx/${FIRST.hash}`,
      `https://explorer.test/tx/${SECOND.hash}`,
    ])
  })

  it("a single tap on the remove button only asks: it deletes nothing", () => {
    const { click, handlers } = render()

    click(en.bubble.claimRemove, 1)

    expect(handlers.onRemoveRequest).toHaveBeenCalledExactlyOnceWith(
      SECOND.unwrapRequestId,
    )
    expect(handlers.onRemoveConfirm).not.toHaveBeenCalled()
    expect(handlers.onClaim).not.toHaveBeenCalled()
  })

  it("the confirmation explains what removing means and is the only way to delete", () => {
    const { buttons, click, text, handlers } = render({
      removing: SECOND.unwrapRequestId,
    })

    expect(text).toContain(en.bubble.claimRemoveTitle)
    expect(text).toContain(en.bubble.claimRemoveWarning)
    // Only the entry being confirmed swaps its remove button for Cancel + Remove.
    expect(buttons.map((el) => el.props["aria-label"] ?? textOf(el))).toEqual([
      en.bubble.claim,
      en.bubble.claimRemove,
      en.bubble.claim,
      en.bubble.cancel,
      en.bubble.claimRemoveConfirm,
    ])

    click(en.bubble.claimRemoveConfirm)
    expect(handlers.onRemoveConfirm).toHaveBeenCalledExactlyOnceWith(
      SECOND.unwrapRequestId,
    )
  })

  it("Cancel keeps the record", () => {
    const { click, handlers } = render({ removing: FIRST.unwrapRequestId })

    click(en.bubble.cancel)

    expect(handlers.onRemoveCancel).toHaveBeenCalledOnce()
    expect(handlers.onRemoveConfirm).not.toHaveBeenCalled()
  })

  it("Claim stays available while a removal is being confirmed", () => {
    const { click, handlers } = render({ removing: FIRST.unwrapRequestId })

    click(en.bubble.claim, 0)

    expect(handlers.onClaim).toHaveBeenCalledExactlyOnceWith(FIRST)
    expect(handlers.onRemoveConfirm).not.toHaveBeenCalled()
  })

  it("while the drawer is busy nothing can be claimed or removed, but a confirmation can still be cancelled", () => {
    const idle = render({ disabled: true })
    expect(idle.buttons.every((el) => el.props.disabled === true)).toBe(true)

    const confirming = render({
      disabled: true,
      removing: FIRST.unwrapRequestId,
    })
    expect(
      confirming.button(en.bubble.claimRemoveConfirm)?.props.disabled,
    ).toBe(true)
    expect(confirming.button(en.bubble.cancel)?.props.disabled).toBeUndefined()
  })

  it.each([
    ["en", en],
    ["da", da],
  ])("the %s warning says the claim button goes away while the tokens stay claimable on-chain", (_locale, translations) => {
    const t = translations.bubble
    expect(t.claimRemoveWarning).toContain("GoodWallet")
    expect(t.claimRemoveWarning).toContain("on-chain")
    expect(t.claimRemoveWarning).toContain(t.claim)
    for (const text of [
      t.claimRemove,
      t.claimRemoveTitle,
      t.claimRemoveConfirm,
      t.claimSettled,
    ]) {
      expect(text.trim().length).toBeGreaterThan(0)
    }
    expect(t.claimRemove).not.toBe(t.cancel)
  })
})
