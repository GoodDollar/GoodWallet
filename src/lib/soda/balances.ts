/**
 * Reads the public and private balance of every Bubble token for one client. The fetcher behind `useSodaBalances`,
 * kept free of React so its failure handling is unit-testable.
 */
import type { SodaClient } from "./client"
import type { BubbleToken } from "./config"

export type SodaTokenBalance = {
  token: BubbleToken
  /** Public ERC-20 balance, in underlying units. */
  publicBalance: bigint
  /**
   * Decrypted private balance in underlying units. `null` means unknown, never zero: the account is locked (not
   * onboarded), or the read failed and `privateBalanceError` says why.
   */
  privateBalance: bigint | null
  /** Set when the account is unlocked but its private balance could not be read or decrypted right now. */
  privateBalanceError?: unknown
}

type BalanceReader = Pick<
  SodaClient,
  "network" | "readPublicBalance" | "readPrivateBalance"
>

/**
 * Balances of every Bubble token on the client's network, keyed by the lower-cased underlying address.
 *
 * - A token whose public read fails is left out; the others are still returned.
 * - A failed private read keeps the token, with `privateBalance: null` and the reason in `privateBalanceError`.
 * - When no token could be read at all, the first failure is thrown. An empty map would read as "no balances" and
 *   replace the last good data; a rejection lets SWR keep that data and report the error.
 */
export const readSodaBalances = async (
  client: BalanceReader,
): Promise<Map<string, SodaTokenBalance>> => {
  const results = await Promise.allSettled(
    client.network.tokens.map(async (token): Promise<SodaTokenBalance> => {
      const [publicBalance, privateRead] = await Promise.all([
        client.readPublicBalance(token),
        client.readPrivateBalance(token).then(
          (privateBalance) => ({ privateBalance }),
          (error: unknown) => {
            console.warn(
              `Bubble: could not decrypt ${token.confidentialSymbol}`,
              error,
            )
            return { privateBalance: null, privateBalanceError: error }
          },
        ),
      ])
      return { token, publicBalance, ...privateRead }
    }),
  )
  const balances = new Map<string, SodaTokenBalance>()
  for (const result of results) {
    if (result.status === "fulfilled") {
      balances.set(result.value.token.underlying.toLowerCase(), result.value)
    }
  }
  const failure = results.find((result) => result.status === "rejected")
  if (balances.size === 0 && failure) throw failure.reason
  return balances
}
