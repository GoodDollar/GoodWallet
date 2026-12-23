/**
 * Regression test: after a shield, unshield or private send, `refreshSodaBalances()` refetches the balances, but the
 * Home badge kept the old private amount. `readSodaBalances` returns a Map, and SWR's default comparer
 * (`dequal/lite`) treats any two Maps as equal, so SWR dropped the refreshed Map and kept the cached one.
 *
 * The real hook runs through the real `useSWR`, mounted with `react-dom/client`. The test environment is node, so a
 * minimal in-memory DOM (just enough for React to create, insert and read host nodes) stands in for the browser.
 */
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { SWRConfig } from "swr"
import { cache } from "swr/_internal"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/login", () => ({
  useSessionContext: () => ({ signer: { EVM: {} } }),
}))
vi.mock("./flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))
vi.mock("./client", () => ({
  getSodaClient: () => ({ account: "0xabc", isOnboarded: () => true }),
}))
vi.mock("./unlock", () => ({ unlockBubbleClient: vi.fn() }))
vi.mock("./balances", () => ({ readSodaBalances: vi.fn() }))

import { readSodaBalances, type SodaTokenBalance } from "./balances"
import {
  refreshSodaBalances,
  sameSodaBalances,
  useSodaBalances,
} from "./useSodaBalances"

// --- Minimal DOM -----------------------------------------------------------------------------------------------

type Listener = (event: unknown) => void

class FakeEventTarget {
  private listeners = new Map<string, Set<Listener>>()
  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener)
  }
  dispatchEvent(event: { type: string }) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event)
    return true
  }
}

class FakeNode extends FakeEventTarget {
  childNodes: FakeNode[] = []
  parentNode: FakeNode | null = null
  nodeValue: string | null = null
  constructor(public nodeType: number) {
    super()
  }
  appendChild(child: FakeNode) {
    return this.insertBefore(child, null)
  }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    if (child.nodeType === 11) {
      for (const kid of [...child.childNodes]) this.insertBefore(kid, ref)
      return child
    }
    child.parentNode?.removeChild(child)
    const index = ref ? this.childNodes.indexOf(ref) : -1
    if (index < 0) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: FakeNode) {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes
    return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null
  }
  get textContent(): string {
    return this.nodeType === 3
      ? (this.nodeValue ?? "")
      : this.childNodes.map((child) => child.textContent).join("")
  }
  set textContent(value: string) {
    if (this.nodeType === 3) this.nodeValue = value
    else {
      this.childNodes = []
      if (value !== "") this.appendChild(fakeDocument.createTextNode(value))
    }
  }
}

class FakeElement extends FakeNode {
  tagName: string
  nodeName: string
  namespaceURI = "http://www.w3.org/1999/xhtml"
  style = {}
  private attributes = new Map<string, string>()
  constructor(tag: string) {
    super(1)
    this.tagName = tag.toUpperCase()
    this.nodeName = this.tagName
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value))
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  get ownerDocument() {
    return fakeDocument
  }
}

const fakeDocument = Object.assign(new FakeNode(9), {
  nodeName: "#document",
  activeElement: null as unknown,
  defaultView: null as unknown,
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  createTextNode: (value: string) =>
    Object.assign(new FakeNode(3), { nodeValue: String(value) }),
  createComment: (value: string) =>
    Object.assign(new FakeNode(8), { nodeValue: String(value) }),
  createDocumentFragment: () => new FakeNode(11),
})
const fakeWindow = Object.assign(new FakeEventTarget(), {
  document: fakeDocument,
  Node: FakeNode,
  Element: FakeElement,
  HTMLElement: FakeElement,
  HTMLIFrameElement: class {},
})
fakeDocument.defaultView = fakeWindow

const globals = globalThis as Record<string, unknown>
const savedGlobals = new Map<string, PropertyDescriptor | undefined>()
const stubGlobal = (name: string, value: unknown) => {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  })
}

// --- Fixtures --------------------------------------------------------------------------------------------------

const GD = "0xgdollar"
const ONE = 10n ** 18n
// The token comes from the static Bubble config, so every read returns the same object.
const GD_TOKEN = { underlying: GD }

const balancesWith = (privateGd: bigint) =>
  new Map<string, SodaTokenBalance>([
    [
      GD,
      {
        token: GD_TOKEN,
        publicBalance: 250n * ONE,
        privateBalance: privateGd * ONE,
      } as unknown as SodaTokenBalance,
    ],
  ])

let container: FakeElement
let root: Root | undefined

const Probe = () => {
  const { balances } = useSodaBalances()
  const priv = balances?.get(GD)?.privateBalance
  return createElement(
    "span",
    null,
    priv === undefined || priv === null ? "none" : String(priv / ONE),
  )
}

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

beforeEach(() => {
  stubGlobal("window", fakeWindow)
  stubGlobal("document", fakeDocument)
  stubGlobal("HTMLIFrameElement", fakeWindow.HTMLIFrameElement)
  stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  container = fakeDocument.createElement("div")
})

afterEach(async () => {
  if (root) {
    const mounted = root
    await act(async () => mounted.unmount())
    root = undefined
  }
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globals[name]
  }
  savedGlobals.clear()
  vi.mocked(readSodaBalances).mockReset()
  for (const key of cache.keys()) cache.delete(key)
})

describe("useSodaBalances through real useSWR", () => {
  it("shows refreshed private balances after refreshSodaBalances()", async () => {
    vi.mocked(readSodaBalances).mockResolvedValue(balancesWith(40n))

    const mounted = createRoot(container as unknown as Element)
    root = mounted
    await act(async () => {
      mounted.render(
        createElement(
          SWRConfig,
          // The default cache, which refreshSodaBalances (global mutate) targets; emptied after each test.
          { value: { dedupingInterval: 0 } },
          createElement(Probe),
        ),
      )
    })
    await settle()
    expect(container.textContent).toBe("40")
    const readsAfterLoad = vi.mocked(readSodaBalances).mock.calls.length

    // The shield lands: the next read decrypts 50 G$ private, into a new Map.
    vi.mocked(readSodaBalances).mockResolvedValue(balancesWith(50n))
    await act(async () => {
      await refreshSodaBalances()
    })
    await settle()

    expect(vi.mocked(readSodaBalances).mock.calls.length).toBeGreaterThan(
      readsAfterLoad,
    )
    expect(container.textContent).toBe("50")
  })
})

describe("sameSodaBalances", () => {
  it("tells apart Maps whose balances differ, and treats equal content as equal", () => {
    expect(sameSodaBalances(balancesWith(40n), balancesWith(50n))).toBe(false)
    expect(sameSodaBalances(balancesWith(40n), balancesWith(40n))).toBe(true)
    expect(sameSodaBalances(undefined, balancesWith(40n))).toBe(false)
    expect(sameSodaBalances(undefined, undefined)).toBe(true)
    expect(sameSodaBalances(new Map(), balancesWith(40n))).toBe(false)
  })
})
