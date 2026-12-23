/**
 * A verification link (`?shareTx=0x…`) survives login and opens the share drawer on "Verify shared".
 *
 * The trace under test, for a viewer who opens the link `buildShareLink` produced:
 *
 * 1. `DeepLink` (mounted in the locale layout for everyone) saves path + query to localStorage while logged out.
 * 2. Login: the identity provider redirect returns to /Welcome/Auth, which pushes `/{locale}` without the query.
 * 3. `DeepLink` sees the signer, clears the saved link and pushes it back.
 * 4. `ShareTxLinkHandler` reads the parameter, opens the drawer on Verify and removes it from the address bar.
 *
 * The real components run against a small in-memory browser (location, history, localStorage, router): the test
 * environment is node, so hooks are driven by the minimal renderer below instead of a DOM.
 */
import type { ReactElement, ReactNode } from "react"
import { isValidElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type DrawerProps = {
  isOpen: boolean
  onClose: () => void
  initialTab: string
  initialTxHash: string
}

const env = vi.hoisted(() => {
  /** One mounted component: its hook slots persist across renders, like a React fiber. */
  type Mount = { slots: unknown[]; cursor: number; effects: (() => void)[] }
  return {
    flag: { enabled: true },
    session: { signer: undefined as unknown },
    mount: undefined as Mount | undefined,
    needsRender: false,
    /** Props of the share drawer in the latest render; undefined when it is not rendered. */
    drawer: undefined as DrawerProps | undefined,
    /** `pathname?search#hash` of the page the browser is on. */
    url: "/",
    router: { push: vi.fn(), replace: vi.fn() },
    searchParams: { key: "", value: new URLSearchParams() },
  }
})

const slot = <T,>(init: () => T): { value: T } => {
  const mount = env.mount
  if (!mount) throw new Error("hook called outside render()")
  const index = mount.cursor++
  if (!(index in mount.slots)) mount.slots[index] = { value: init() }
  return mount.slots[index] as { value: T }
}

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(initial: T) => {
    const state = slot(() => initial)
    const setState = (next: T) => {
      if (Object.is(state.value, next)) return
      state.value = next
      env.needsRender = true
    }
    return [state.value, setState]
  },
  // Runs after the render, and again only when a dependency changed.
  useEffect: (effect: () => void, deps?: unknown[]) => {
    const previous = slot<{ deps?: unknown[] }>(() => ({}))
    const last = previous.value.deps
    const changed =
      !deps ||
      !last ||
      deps.length !== last.length ||
      deps.some((dep, index) => !Object.is(dep, last[index]))
    previous.value = { deps }
    if (changed) env.mount?.effects.push(effect)
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => env.router,
  // Like Next's hook: the same object until the query string changes.
  useSearchParams: () => {
    const search = new URL(env.url, "https://app.invalid").search
    if (env.searchParams.key !== search) {
      env.searchParams = { key: search, value: new URLSearchParams(search) }
    }
    return env.searchParams.value
  },
}))
vi.mock("@/login", () => ({
  useSessionContext: () => ({ signer: env.session.signer }),
}))
vi.mock("@/lib/soda/flags", () => ({
  get BUBBLE_PRIVACY_ENABLED() {
    return env.flag.enabled
  },
}))
// The drawer itself is not under test (and needs the app bundler); what it is opened with is.
vi.mock("./BubbleShareDrawer", () => ({
  BubbleShareDrawer: (props: DrawerProps) => {
    env.drawer = props
    return null
  },
}))

import { buildShareLink, SHARE_TX_PARAM } from "@/lib/soda/sharing"
import { DEEP_LINK_URL, DeepLink } from "@/sections/Home/components/DeepLink"

import { ShareTxLinkHandler } from "./ShareTxLinkHandler"

const ORIGIN = "https://wallet.example"
const TX_HASH = `0x${"ab".repeat(32)}`
const SIGNER = {
  EVM: { address: "0x00000000000000000000000000000000000000A1" },
}

/** Calls function components down to host elements, so their hooks run. */
const expand = (node: ReactNode): void => {
  if (Array.isArray(node)) {
    for (const child of node) expand(child)
    return
  }
  if (!isValidElement(node)) return
  const element = node as ReactElement<{ children?: ReactNode }>
  if (typeof element.type === "function") {
    const component = element.type as (props: unknown) => ReactNode
    expand(component(element.props))
  } else {
    expand(element.props.children)
  }
}

/** Mounts `Component`; `render()` renders it, runs its effects and re-renders until state settles. */
const mount = (Component: () => ReactNode) => {
  const mounted = {
    slots: [] as unknown[],
    cursor: 0,
    effects: [] as (() => void)[],
  }
  return {
    render: () => {
      for (let pass = 0; pass < 10; pass++) {
        env.mount = mounted
        env.needsRender = false
        env.drawer = undefined
        mounted.cursor = 0
        mounted.effects = []
        expand(<Component />)
        for (const effect of mounted.effects) effect()
        env.mount = undefined
        if (!env.needsRender) return
      }
      throw new Error("render did not settle")
    },
  }
}

/** Follows a link or a router navigation: only the URL changes, localStorage stays. */
const navigate = (to: string) => {
  const url = new URL(to, new URL(env.url, ORIGIN))
  env.url = `${url.pathname}${url.search}${url.hash}`
}
const savedDeepLink = () => localStorage.getItem(DEEP_LINK_URL)

beforeEach(() => {
  env.flag.enabled = true
  env.session.signer = undefined
  env.drawer = undefined
  env.url = "/"
  env.router.push.mockReset().mockImplementation(navigate)
  env.router.replace.mockReset().mockImplementation(navigate)

  const items = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  })
  vi.stubGlobal("window", {
    get location() {
      const url = new URL(env.url, ORIGIN)
      return {
        href: url.href,
        pathname: url.pathname,
        search: url.search,
        hash: url.hash,
      }
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, to: string) =>
        navigate(to),
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("?shareTx= verification link", () => {
  const SHARE_LINK = buildShareLink(ORIGIN, "/en", TX_HASH)
  const SHARE_PATH = `/en?${SHARE_TX_PARAM}=${TX_HASH}`

  it("buildShareLink produces the locale path with the shareTx parameter", () => {
    expect(SHARE_LINK).toBe(`${ORIGIN}${SHARE_PATH}`)
  })

  it("survives a redirect login and opens the drawer on Verify", () => {
    // 1. Logged out on the link: DeepLink saves path + query. The handler is not mounted (it lives in the home
    //    slot, which renders only with a signer), so the parameter stays in the address bar.
    navigate(SHARE_LINK)
    mount(DeepLink).render()

    expect(savedDeepLink()).toBe(SHARE_PATH)
    expect(env.url).toBe(SHARE_PATH)
    expect(env.router.push).not.toHaveBeenCalled()

    // 2. The login redirect reloads the app on /Welcome/Auth, which sets the session and pushes `/{locale}`: the
    //    query is gone from the URL, only the saved link carries it.
    navigate("/Welcome/Auth")
    env.session.signer = SIGNER
    navigate("/en")
    expect(env.url).toBe("/en")

    // 3. DeepLink (a fresh mount after the reload) restores the saved link and clears it.
    mount(DeepLink).render()

    expect(env.router.push).toHaveBeenCalledTimes(1)
    expect(env.router.push).toHaveBeenCalledWith(SHARE_PATH)
    expect(savedDeepLink()).toBeNull()
    expect(env.url).toBe(SHARE_PATH)

    // 4. The handler opens the drawer on "Verify shared" with the hash and cleans the address bar.
    const handler = mount(ShareTxLinkHandler)
    handler.render()

    expect(env.drawer).toMatchObject({
      isOpen: true,
      initialTab: "verify",
      initialTxHash: TX_HASH,
    })
    expect(env.url).toBe("/en")

    // Closing it stays closed: the parameter was consumed, so nothing opens it again.
    env.drawer?.onClose()
    handler.render()

    expect(env.drawer).toMatchObject({ isOpen: false })
    expect(env.router.push).toHaveBeenCalledTimes(1)
  })

  it("survives an in-page login, where the URL never changes", () => {
    navigate(SHARE_LINK)
    const deepLink = mount(DeepLink)
    deepLink.render()
    expect(savedDeepLink()).toBe(SHARE_PATH)

    env.session.signer = SIGNER
    deepLink.render()
    const handler = mount(ShareTxLinkHandler)
    handler.render()

    expect(env.router.push).toHaveBeenCalledWith(SHARE_PATH)
    expect(savedDeepLink()).toBeNull()
    expect(env.drawer).toMatchObject({
      isOpen: true,
      initialTab: "verify",
      initialTxHash: TX_HASH,
    })
    expect(env.url).toBe("/en")

    // Nothing is left to restore or reopen on later renders.
    deepLink.render()
    handler.render()

    expect(env.router.push).toHaveBeenCalledTimes(1)
    expect(env.url).toBe("/en")
    expect(env.drawer).toMatchObject({ isOpen: true })
  })

  it("does not reopen after a reload once the link was consumed", () => {
    navigate(SHARE_LINK)
    mount(DeepLink).render()
    env.session.signer = SIGNER
    mount(DeepLink).render()
    mount(ShareTxLinkHandler).render()
    expect(env.drawer).toMatchObject({ isOpen: true })

    // Reload: every component mounts afresh on the cleaned URL.
    mount(DeepLink).render()
    mount(ShareTxLinkHandler).render()

    expect(env.drawer).toBeUndefined()
    expect(env.router.push).toHaveBeenCalledTimes(1)
    expect(env.url).toBe("/en")
  })

  it("keeps the rest of the URL when the parameter is consumed", () => {
    const withMore = `/en?tab=activity&${SHARE_TX_PARAM}=${TX_HASH}#recent`
    navigate(withMore)
    mount(DeepLink).render()
    expect(savedDeepLink()).toBe(withMore)

    env.session.signer = SIGNER
    navigate("/en")
    mount(DeepLink).render()
    mount(ShareTxLinkHandler).render()

    expect(env.drawer).toMatchObject({ isOpen: true, initialTxHash: TX_HASH })
    expect(env.url).toBe("/en?tab=activity#recent")
  })

  it("removes an invalid shareTx value without opening the drawer", () => {
    env.session.signer = SIGNER
    navigate(`/en?${SHARE_TX_PARAM}=not-a-hash`)

    mount(ShareTxLinkHandler).render()

    expect(env.drawer).toBeUndefined()
    expect(env.url).toBe("/en")
  })

  it("with Bubble privacy off, the link is still restored but nothing consumes it", () => {
    env.flag.enabled = false
    navigate(SHARE_LINK)
    mount(DeepLink).render()
    env.session.signer = SIGNER
    navigate("/en")
    mount(DeepLink).render()

    mount(ShareTxLinkHandler).render()

    expect(env.url).toBe(SHARE_PATH)
    expect(env.drawer).toBeUndefined()
  })
})
