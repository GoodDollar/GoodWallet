/**
 * A private send belongs to the account that started it. Logout, or a session for another account, abandons the
 * flow (run epoch, see src/sections/Send/hooks/privateFlow.ts): a send still in flight is cut off from the store,
 * so it cannot finish into the next session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  clearBubbleKeys: vi.fn(),
  resetWalletConnectDialogs: vi.fn(),
  getTransactions: vi.fn(),
}))

// The session's dependencies that reach for chain clients, WalletConnect or browser storage.
vi.mock("@/login/adapters/privatekey", () => ({
  getPrivateKeySession: vi.fn(),
}))
vi.mock("@/sections/WalletConnect/store/walletConnectDialogStore", () => ({
  resetWalletConnectDialogs: mocks.resetWalletConnectDialogs,
}))
vi.mock("@/lib/soda/keyStore", () => ({
  clearBubbleKeys: mocks.clearBubbleKeys,
}))
vi.mock("@/chain/chains", () => ({ AVAILABLE_CHAINS_IDS: [42220] }))
vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: () => ({
    family: "EVM",
    getTransactions: mocks.getTransactions,
  }),
}))

import { type Tx, TxDirection } from "@/hooks/useLedger/types"
import type { Addresses, ISignerSession } from "@/login/types"
import {
  openPrivateReview,
  privateFlow,
  startPrivateFlowRun,
} from "@/sections/Send/hooks/privateFlow"
import { PRIVATE_SENT_METHOD } from "@/stores/localActivity"
import { activityHistoryStore } from "@/stores/transactionHistoryStore"

import { logout, sessionState, setSession } from "./storage"

const ALICE = "0x00000000000000000000000000000000000000A1"
const BOB = "0x00000000000000000000000000000000000000B2"

const sessionOf = (evmAddress: string) =>
  ({
    type: "PRIVATE_KEY",
    sessionOrigin: "localStorage",
    signer: { EVM: { address: evmAddress } },
  }) as unknown as ISignerSession

/** A private send in flight: on the progress screen, with a broadcast transfer. */
const startRun = () => {
  const isLive = startPrivateFlowRun()
  privateFlow.stage = "progress"
  privateFlow.isRunning = true
  privateFlow.hashes.confidentialTransfer = `0x${"ab".repeat(32)}`
  return isLive
}

beforeEach(() => {
  const items = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  })
  setSession(sessionOf(ALICE))
})

/** The plaintext Activity row a private send records for ALICE at broadcast (amount included, this page only). */
const alicePrivateSend: Tx = {
  hash: `0x${"cd".repeat(32)}`,
  chainId: 42220,
  method: PRIVATE_SENT_METHOD,
  txDirection: TxDirection.OUTGOING,
  from: ALICE.toLowerCase(),
  to: BOB.toLowerCase(),
  tokenAddress: "0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A",
  amount: "12.5",
  timestamp: 1_700_000_000,
  isPrivate: true,
}

/** Every row Activity would show after BOB's history is (re)loaded with nothing from the indexer. */
const rowsAfterRefreshFor = async (account: string) => {
  mocks.getTransactions.mockResolvedValue([])
  await activityHistoryStore.refreshHistory(
    new Map([["EVM", account]]) as unknown as Addresses,
    true,
  )
  return [...activityHistoryStore.perChain.values()].flat()
}

afterEach(() => {
  setSession(null)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("session changes abandon the private send flow", () => {
  it("logout cuts a running private send off and resets the flow", () => {
    const isLive = startRun()
    expect(isLive()).toBe(true)

    logout()

    expect(isLive()).toBe(false)
    expect(privateFlow.stage).toBe("form")
    expect(privateFlow.isRunning).toBe(false)
    expect(privateFlow.hashes).toEqual({})
    expect(sessionState.session).toBeNull()
    expect(mocks.clearBubbleKeys).toHaveBeenCalledTimes(1)
  })

  it("logout drops a review that was open, so the next account does not land on it", () => {
    openPrivateReview()
    expect(privateFlow.stage).toBe("review")

    logout()

    expect(privateFlow.stage).toBe("form")
  })

  it("a session for another account cuts the previous account's run off", () => {
    const isLive = startRun()

    setSession(sessionOf(BOB))

    expect(isLive()).toBe(false)
    expect(privateFlow.stage).toBe("form")
    expect(privateFlow.isRunning).toBe(false)
  })

  it("a run started by the next account stays live when the previous one was abandoned", () => {
    const previous = startRun()
    logout()
    setSession(sessionOf(BOB))

    const next = startRun()

    expect(previous()).toBe(false)
    expect(next()).toBe(true)
  })

  it("setting the same account again (any letter case) leaves a running send alone", () => {
    const isLive = startRun()

    setSession(sessionOf(ALICE))
    setSession(sessionOf(ALICE.toLowerCase()))

    expect(isLive()).toBe(true)
    expect(privateFlow.stage).toBe("progress")
    expect(privateFlow.isRunning).toBe(true)
  })
})

describe("session changes clear the previous account's Activity", () => {
  it.each([
    ["logout, then another account signs in", () => logout()],
    ["a session for another account", () => undefined],
  ])("%s never sees the previous account's private send row", async (_name, leave) => {
    activityHistoryStore.addPropagatingTx(alicePrivateSend)
    expect(activityHistoryStore.perChain.get(42220)).toEqual([alicePrivateSend])

    leave()
    setSession(sessionOf(BOB))

    expect(activityHistoryStore.perChain.size).toBe(0)
    // The page's own rows (`internalTxs`) are gone too: a refresh for BOB does not bring ALICE's row back.
    expect(await rowsAfterRefreshFor(BOB)).toEqual([])
  })

  it("logout alone clears the rows", async () => {
    activityHistoryStore.addPropagatingTx(alicePrivateSend)

    logout()

    expect(activityHistoryStore.perChain.size).toBe(0)
    expect(await rowsAfterRefreshFor(ALICE)).toEqual([])
  })

  it("setting the same account again keeps its rows", () => {
    activityHistoryStore.addPropagatingTx(alicePrivateSend)

    setSession(sessionOf(ALICE.toLowerCase()))

    expect(activityHistoryStore.perChain.get(42220)).toEqual([alicePrivateSend])
  })
})
