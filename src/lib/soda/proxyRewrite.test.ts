/**
 * next.config.mjs registers the same-origin Bubble proxy rewrite (and exposes the key environment) only when Bubble
 * privacy is enabled and BUBBLE_CELO_PROXY_URL is configured. It reads the env at load, so each case re-imports it.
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
    const config = await loadNextConfig(env)
    await expect(config.rewrites?.()).resolves.toEqual([])
    expect(config.env).not.toHaveProperty("NEXT_PUBLIC_BUBBLE_KEY_ENV")
  })

  it("rewrites /bubble-celo to the configured proxy and exposes its host as the key environment", async () => {
    const config = await loadNextConfig({
      NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED: "true",
      BUBBLE_CELO_PROXY_URL: `${PROXY}//`,
    })
    await expect(config.rewrites?.()).resolves.toEqual([
      { source: "/bubble-celo/:path*", destination: `${PROXY}/:path*` },
    ])
    expect(config.env?.NEXT_PUBLIC_BUBBLE_KEY_ENV).toBe(
      "proxy.bubble.sodalabs.xyz",
    )
  })
})
