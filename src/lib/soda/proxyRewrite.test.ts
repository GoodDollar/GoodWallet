/**
 * next.config.mjs registers the same-origin Bubble proxy rewrite (and exposes the key environment) only when Bubble
 * privacy is enabled and BUBBLE_CELO_PROXY_URL is configured (https only in production); otherwise the key
 * environment is empty, which keeps the client-side gate off (see flags.test.ts). It reads the env at load, so each
 * case re-imports it and pins NODE_ENV with vi.stubEnv.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

type NextConfigLike = {
  rewrites?: () => Promise<unknown>
  env?: Record<string, string | undefined>
}

const loadNextConfig = async (
  env: Record<string, string | undefined>,
): Promise<NextConfigLike> => {
  vi.resetModules()
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  const mod = (await import("../../../next.config.mjs")) as {
    default: NextConfigLike
  }
  return mod.default
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
})

const PROXY = "https://proxy.bubble.sodalabs.xyz"

describe("next.config.mjs Bubble proxy rewrite", () => {
  it.each([
    {
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: undefined,
      BUBBLE_CELO_PROXY_URL: PROXY,
    },
    {
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "false",
      BUBBLE_CELO_PROXY_URL: PROXY,
    },
    {
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
      BUBBLE_CELO_PROXY_URL: undefined,
    },
    { NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true", BUBBLE_CELO_PROXY_URL: "" },
  ])("registers nothing for %o", async (env) => {
    const config = await loadNextConfig({ NODE_ENV: "production", ...env })
    await expect(config.rewrites?.()).resolves.toEqual([])
    // Always present and empty: the client-side gate (flags.ts) stays off, and Next inlines this value over any
    // NEXT_PUBLIC_BUBBLE_KEY_ENV set by hand in the environment.
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe("")
  })

  it("rewrites only /bubble-celo/onboard and /bubble-celo/encrypt-to-user and exposes the proxy host as the key environment", async () => {
    const config = await loadNextConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
      BUBBLE_CELO_PROXY_URL: `${PROXY}//`,
    })
    await expect(config.rewrites?.()).resolves.toEqual([
      { source: "/bubble-celo/onboard", destination: `${PROXY}/onboard` },
      {
        source: "/bubble-celo/encrypt-to-user",
        destination: `${PROXY}/encrypt-to-user`,
      },
    ])
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe(
      "proxy.bubble.sodalabs.xyz",
    )
  })

  it.each([
    {
      name: "an http proxy URL in production",
      NODE_ENV: "production",
      BUBBLE_CELO_PROXY_URL: "http://proxy.bubble.sodalabs.xyz",
    },
    {
      name: "a non-http(s) proxy URL",
      NODE_ENV: "development",
      BUBBLE_CELO_PROXY_URL: "ftp://proxy.bubble.sodalabs.xyz",
    },
    {
      name: "an invalid proxy URL in production",
      NODE_ENV: "production",
      BUBBLE_CELO_PROXY_URL: "not a url",
    },
    {
      name: "an invalid proxy URL in development",
      NODE_ENV: "development",
      BUBBLE_CELO_PROXY_URL: "not a url",
    },
  ])("registers nothing for $name", async ({ name: _, ...env }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const config = await loadNextConfig({
      ...env,
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
    })
    await expect(config.rewrites?.()).resolves.toEqual([])
    // Always present and empty: the client-side gate (flags.ts) stays off, and Next inlines this value over any
    // NEXT_PUBLIC_BUBBLE_KEY_ENV set by hand in the environment.
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe("")
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).not.toContain(
      env.BUBBLE_CELO_PROXY_URL,
    )
  })

  it("allows an http proxy URL outside production (local dev)", async () => {
    const config = await loadNextConfig({
      NODE_ENV: "development",
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
      BUBBLE_CELO_PROXY_URL: "http://localhost:8080/",
    })
    await expect(config.rewrites?.()).resolves.toEqual([
      {
        source: "/bubble-celo/onboard",
        destination: "http://localhost:8080/onboard",
      },
      {
        source: "/bubble-celo/encrypt-to-user",
        destination: "http://localhost:8080/encrypt-to-user",
      },
    ])
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe("localhost:8080")
  })

  it("does not pass through a hand-set NEXT_PUBLIC_BUBBLE_KEY_ENV when the proxy URL is unusable", async () => {
    const config = await loadNextConfig({
      NODE_ENV: "production",
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
      BUBBLE_CELO_PROXY_URL: undefined,
      NEXT_PUBLIC_BUBBLE_KEY_ENV: "proxy.bubble.sodalabs.xyz",
    })
    await expect(config.rewrites?.()).resolves.toEqual([])
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe("")
  })
})
