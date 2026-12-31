/**
 * Regression test for "Unlock private does nothing": with `reactCompiler: true` (next.config.mjs), a render-time
 * `client.isOnboarded()` is memoized on `client` alone. The client is cached per signer, so the value never changed
 * after onboarding stored the key and the UI kept showing "Unlock private".
 */
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const require = createRequire(import.meta.url)
const babel = require("@babel/core") as {
  transformSync: (
    code: string,
    options: Record<string, unknown>,
  ) => { code?: string | null } | null
}

const compile = (code: string, filename: string): string =>
  babel.transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [["babel-plugin-react-compiler", { panicThreshold: "none" }]],
  })?.code ?? ""

/** The pre-fix shape of `useSodaBalances` (src/lib/soda/useSodaBalances.ts at 2c4486e), trimmed. */
const BEFORE_FIX = `
import useSWR from "swr"
export const useSodaBalances = (chainId, enabled = true) => {
  const client = useSodaClient(chainId)
  const keysVersion = useBubbleKeysVersion()
  const isOnboarded = client?.isOnboarded() ?? false
  const { data, mutate } = useSWR(
    client && enabled ? ["sodaBalances", chainId, client.account, isOnboarded, keysVersion] : null,
    fetcher,
  )
  return { client, balances: data, isOnboarded, refresh: mutate }
}
`

describe("React Compiler and the Bubble onboarded flag", () => {
  it("memoizes a render-time isOnboarded() call on the client alone (the bug)", () => {
    const code = compile(BEFORE_FIX, "useSodaBalances.ts")
    // Guarded by `$[n] !== client` only: a key store change (keysVersion) never re-runs the call.
    expect(code).toMatch(
      /\$\[\d+\] !== client\)\s*\{[^}]*client\?\.isOnboarded\(\)/,
    )
  })

  it("useSodaBalances reads the flag through the key store subscription", () => {
    const file = fileURLToPath(new URL("./useSodaBalances.ts", import.meta.url))
    const code = compile(readFileSync(file, "utf8"), file)
    expect(code).toContain("useIsBubbleOnboarded(client)")
    // No memoizable render-time call: isOnboarded() only runs inside the getSnapshot closure.
    expect(code).not.toMatch(/client\?\.isOnboarded\(\)/)
    expect(code).toMatch(/useSyncExternalStore\(\s*subscribeBubbleKeys/)
  })
})
