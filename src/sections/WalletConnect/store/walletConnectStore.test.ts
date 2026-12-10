import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../requests/RequestHandler", () => ({
  setupListeners: vi.fn(),
}))

vi.mock("@/config", () => ({
  config: {
    walletConnectEnabled: true,
    walletConnectProjectId: "test-project-id",
  },
}))

vi.mock("@walletconnect/core", () => ({
  Core: vi.fn(),
}))

vi.mock("@/utils/reownAppKitWrapper", () => ({
  getWCUri: vi.fn(() => undefined),
}))

const { mockWalletKitInit, mockDisconnectSession } = vi.hoisted(() => ({
  mockWalletKitInit: vi.fn(),
  mockDisconnectSession: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@reown/walletkit", () => ({
  default: {
    init: mockWalletKitInit,
  },
}))

import type WalletKit from "@reown/walletkit"
import type { SessionTypes } from "@walletconnect/types"

import type { ISigner } from "@/login/types"

import { BIP122_MAINNET_CAIP2, BIP122_TESTNET_CAIP2 } from "../data/BIP122Data"
import { SOLANA_DEVNET, SOLANA_MAINNET } from "../data/SolanaData"
import { getSupportedNamespaces } from "../utils/supportedNamespaces"
import {
  disconnectAllWalletConnectSessions,
  hasPendingLogoutCleanup,
  trackWalletConnectApproval,
} from "./walletConnectLogout"
import {
  _resetWalletConnectForTesting,
  disconnectIncompatibleSessions,
  getActiveSigner,
  isSessionCompatibleWithSigner,
  walletConnectState,
} from "./walletConnectStore"

describe("walletConnectStore - session compatibility and isolation", () => {
  const pendingLogoutKey = "WALLET_CONNECT_LOGOUT_PENDING"
  const evmAddressA = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  const evmAddressB = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

  const signerA = {
    EVM: {
      address: evmAddressA,
    },
  } as unknown as ISigner

  const signerB = {
    EVM: {
      address: evmAddressB,
    },
  } as unknown as ISigner

  const sessionForA = {
    topic: "topic-a",
    namespaces: {
      eip155: {
        accounts: [`eip155:1:${evmAddressA}`, `eip155:42220:${evmAddressA}`],
        methods: ["eth_sendTransaction"],
        events: [],
      },
    },
  } as unknown as SessionTypes.Struct

  const sessionForB = {
    topic: "topic-b",
    namespaces: {
      eip155: {
        accounts: [`eip155:1:${evmAddressB}`, `eip155:42220:${evmAddressB}`],
        methods: ["eth_sendTransaction"],
        events: [],
      },
    },
  } as unknown as SessionTypes.Struct

  const createRestoredWallet = (...sessions: SessionTypes.Struct[]) => {
    const activeSessions = new Map(sessions.map((s) => [s.topic, s]))
    const wallet = {
      getActiveSessions: () => Object.fromEntries(activeSessions),
      disconnectSession: vi.fn(async (args: { topic: string }) => {
        await mockDisconnectSession(args)
        activeSessions.delete(args.topic)
      }),
      pair: vi.fn(),
    }
    return { wallet, activeSessions }
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:3000" },
    })
    vi.stubGlobal("sessionStorage", {
      setItem: vi.fn(),
      getItem: vi.fn(),
    })
    const storage = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    _resetWalletConnectForTesting()
    walletConnectState.walletConnectInstance = undefined
    walletConnectState.sessions = []
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("considers an EVM session compatible only if its account matches the active signer", () => {
    expect(isSessionCompatibleWithSigner(sessionForA, signerA)).toBe(true)
    expect(isSessionCompatibleWithSigner(sessionForA, signerB)).toBe(false)
  })

  it("rejects non-EVM sessions for an EVM-only external signer", () => {
    const solanaSession = {
      topic: "topic-sol",
      namespaces: {
        solana: {
          accounts: ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:SomeSolAddress"],
          methods: ["solana_signTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    expect(isSessionCompatibleWithSigner(solanaSession, signerA)).toBe(false)
  })

  it("disconnects incompatible restored sessions so they do not silently rebind to a new signer (helper)", async () => {
    const mockWallet = {
      getActiveSessions: () => ({
        "topic-a": sessionForA,
        "topic-b": sessionForB,
      }),
      disconnectSession: mockDisconnectSession,
    } as unknown as WalletKit

    // When signer B logs in, session A must be disconnected; session B is retained
    await disconnectIncompatibleSessions(mockWallet, signerB)

    expect(mockDisconnectSession).toHaveBeenCalledTimes(1)
    expect(mockDisconnectSession).toHaveBeenCalledWith({
      topic: "topic-a",
      reason: expect.objectContaining({
        message: expect.stringContaining("User disconnected"),
      }),
    })
  })

  it("disconnects incompatible restored sessions during initializeWalletConnect integration", async () => {
    const activeSessions: Record<string, SessionTypes.Struct> = {
      "topic-a": sessionForA,
      "topic-b": sessionForB,
    }
    const mockWallet = {
      getActiveSessions: vi.fn(() => ({ ...activeSessions })),
      disconnectSession: vi.fn(
        async (args: { topic: string; reason: unknown }) => {
          delete activeSessions[args.topic]
          await mockDisconnectSession(args)
        },
      ),
      pair: vi.fn(),
    }
    mockWalletKitInit.mockResolvedValueOnce(mockWallet)

    // Account B logs in and initializes WalletConnect
    await walletConnectState.initializeWalletConnect(signerB)

    // Integration check: initializeWalletConnect must prune Account A's session
    expect(mockDisconnectSession).toHaveBeenCalledTimes(1)
    expect(mockDisconnectSession).toHaveBeenCalledWith({
      topic: "topic-a",
      reason: expect.objectContaining({
        message: expect.stringContaining("User disconnected"),
      }),
    })
    // And retained sessions should only be Account B's
    expect(walletConnectState.sessions).toEqual([sessionForB])
  })

  it("rejects restored sessions with methods unsupported by the signer (M8)", async () => {
    const externalSigner = {
      EVM: {
        address: evmAddressA,
        submitTransaction: vi.fn(),
      },
    } as unknown as ISigner

    const sessionWithRawSign = {
      topic: "topic-raw-sign",
      namespaces: {
        eip155: {
          accounts: [`eip155:1:${evmAddressA}`],
          methods: ["eth_signTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    const sessionWithSupportedMethods = {
      topic: "topic-supported-methods",
      namespaces: {
        eip155: {
          accounts: [`eip155:1:${evmAddressA}`],
          methods: ["eth_sendTransaction", "personal_sign"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    expect(
      isSessionCompatibleWithSigner(sessionWithRawSign, externalSigner),
    ).toBe(false)
    expect(
      isSessionCompatibleWithSigner(
        sessionWithSupportedMethods,
        externalSigner,
      ),
    ).toBe(true)

    const mockWallet = {
      getActiveSessions: () => ({
        "topic-raw-sign": sessionWithRawSign,
        "topic-supported-methods": sessionWithSupportedMethods,
      }),
      disconnectSession: mockDisconnectSession,
    } as unknown as WalletKit

    await disconnectIncompatibleSessions(mockWallet, externalSigner)

    expect(mockDisconnectSession).toHaveBeenCalledWith({
      topic: "topic-raw-sign",
      reason: expect.objectContaining({
        message: expect.stringContaining("User disconnected"),
      }),
    })
    expect(mockDisconnectSession).not.toHaveBeenCalledWith(
      expect.objectContaining({ topic: "topic-supported-methods" }),
    )
  })

  it("prefers the matching-network address for Bitcoin and Solana testnets (M9)", () => {
    const multiChainSigner = {
      EVM: { address: evmAddressA },
      BTC: { address: "1MainnetBtcAddress" },
      BTC_TESTNET: { address: "tb1qTestnetBtcAddress" },
      SOLANA: { address: "MainnetSolAddress" },
      SOLANA_DEVNET: { address: "DevnetSolAddress" },
    } as unknown as ISigner

    const btcTestnetSession = {
      topic: "topic-btc-testnet",
      namespaces: {
        bip122: {
          accounts: [`${BIP122_TESTNET_CAIP2}:tb1qTestnetBtcAddress`],
          methods: ["signPsbt"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    const btcMainnetSession = {
      topic: "topic-btc-mainnet",
      namespaces: {
        bip122: {
          accounts: [`${BIP122_MAINNET_CAIP2}:1MainnetBtcAddress`],
          methods: ["signPsbt"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    const solDevnetSession = {
      topic: "topic-sol-devnet",
      namespaces: {
        solana: {
          accounts: [`${SOLANA_DEVNET}:DevnetSolAddress`],
          methods: ["solana_signTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    const solMainnetSession = {
      topic: "topic-sol-mainnet",
      namespaces: {
        solana: {
          accounts: [`${SOLANA_MAINNET}:MainnetSolAddress`],
          methods: ["solana_signTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    expect(
      isSessionCompatibleWithSigner(btcTestnetSession, multiChainSigner),
    ).toBe(true)
    expect(
      isSessionCompatibleWithSigner(btcMainnetSession, multiChainSigner),
    ).toBe(true)
    expect(
      isSessionCompatibleWithSigner(solDevnetSession, multiChainSigner),
    ).toBe(true)
    expect(
      isSessionCompatibleWithSigner(solMainnetSession, multiChainSigner),
    ).toBe(true)

    const btcWrongTestnetSession = {
      topic: "topic-btc-wrong-testnet",
      namespaces: {
        bip122: {
          accounts: [`${BIP122_TESTNET_CAIP2}:wrongAddress`],
          methods: ["signPsbt"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct
    expect(
      isSessionCompatibleWithSigner(btcWrongTestnetSession, multiChainSigner),
    ).toBe(false)
  })

  it("does not expose the new signer before incompatible sessions are pruned (B9)", async () => {
    let resolvePruning!: () => void
    const pruningPromise = new Promise<void>((resolve) => {
      resolvePruning = resolve
    })

    const mockWallet = {
      getActiveSessions: () => ({
        "topic-a": sessionForA,
      }),
      disconnectSession: vi.fn(async () => {
        await pruningPromise
      }),
      pair: vi.fn(),
    }
    mockWalletKitInit.mockResolvedValueOnce(mockWallet)

    // Start initialization for signerB while signerA sessions are present
    const initPromise = walletConnectState.initializeWalletConnect(signerB)

    // Yield to let initialization proceed up to the pruning step
    await new Promise((r) => setTimeout(r, 0))

    // During pruning, getActiveSigner must NOT expose signerB and must throw
    expect(() => getActiveSigner()).toThrow("No active wallet session")

    // Once pruning completes, getActiveSigner returns signerB
    resolvePruning()
    await initPromise

    expect(getActiveSigner()).toBe(signerB)
  })

  it("normalizes chain-scoped namespace keys in restored session compatibility (B11)", () => {
    // Session uses chain-scoped namespace key "eip155:1"
    const chainScopedSession = {
      topic: "topic-scoped",
      namespaces: {
        "eip155:1": {
          accounts: [`eip155:1:${evmAddressA}`],
          methods: ["eth_sendTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    expect(isSessionCompatibleWithSigner(chainScopedSession, signerA)).toBe(
      true,
    )
    expect(isSessionCompatibleWithSigner(chainScopedSession, signerB)).toBe(
      false,
    )
  })

  it("rejects restored EVM sessions requesting unsupported chains (B13)", () => {
    // Session uses an unsupported EVM chain ID 999
    const unsupportedChainSession = {
      topic: "topic-unsupported-chain",
      namespaces: {
        eip155: {
          accounts: [`eip155:999:${evmAddressA}`],
          methods: ["eth_sendTransaction"],
          events: [],
        },
      },
    } as unknown as SessionTypes.Struct

    expect(
      isSessionCompatibleWithSigner(unsupportedChainSession, signerA),
    ).toBe(false)
  })

  it("excludes eth_sendRawTransaction from supported EIP155 methods for all signers", () => {
    const socialSigner = {
      EVM: {
        address: evmAddressA,
      },
    } as unknown as ISigner

    const externalSigner = {
      EVM: {
        address: evmAddressA,
        submitTransaction: vi.fn(),
      },
    } as unknown as ISigner

    const socialMethods = getSupportedNamespaces(socialSigner).eip155.methods
    const externalMethods =
      getSupportedNamespaces(externalSigner).eip155.methods

    expect(socialMethods).not.toContain("eth_sendRawTransaction")
    expect(externalMethods).not.toContain("eth_sendRawTransaction")
    expect(externalMethods).not.toContain("eth_signTransaction")
    expect(socialMethods).toContain("eth_sendTransaction")
    expect(externalMethods).toContain("eth_sendTransaction")
  })

  it("shares WalletKit initialization across overlapping initializeWalletConnect calls", async () => {
    let resolveInit!: (wallet: unknown) => void
    const initDelay = new Promise((resolve) => {
      resolveInit = resolve
    })

    const mockWallet = {
      getActiveSessions: () => ({}),
      disconnectSession: mockDisconnectSession,
      pair: vi.fn(),
    }
    mockWalletKitInit.mockImplementationOnce(() => initDelay)

    // Call 1 begins initializing
    const p1 = walletConnectState.initializeWalletConnect(signerA)
    // Call 2 arrives while instance is initializing
    const p2 = walletConnectState.initializeWalletConnect(signerB)

    // WalletKit.init should only be called ONCE
    expect(mockWalletKitInit).toHaveBeenCalledTimes(1)

    resolveInit(mockWallet)
    await Promise.all([p1, p2])

    // SignerB was the latest caller, so activeSigner should be signerB
    expect(getActiveSigner()).toBe(signerB)
  })

  it("disconnects compatible restored sessions after logout before WalletKit starts", async () => {
    const { wallet } = createRestoredWallet(sessionForA)
    mockWalletKitInit.mockResolvedValueOnce(wallet)

    await disconnectAllWalletConnectSessions()
    expect(mockWalletKitInit).not.toHaveBeenCalled()
    expect(localStorage.getItem(pendingLogoutKey)).toBe("true")
    await walletConnectState.initializeWalletConnect(signerA)

    expect(wallet.disconnectSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: sessionForA.topic }),
    )
    expect(walletConnectState.sessions).toEqual([])
    expect(localStorage.getItem(pendingLogoutKey)).toBeNull()
    expect(getActiveSigner()).toBe(signerA)
  })

  it("revokes the signer immediately and still disconnects a ready WalletKit on logout", async () => {
    const { wallet } = createRestoredWallet(sessionForA)
    mockWalletKitInit.mockResolvedValueOnce(wallet)
    await walletConnectState.initializeWalletConnect(signerA)
    expect(getActiveSigner()).toBe(signerA)

    const cleanup = disconnectAllWalletConnectSessions()
    expect(() => getActiveSigner()).toThrow("No active wallet session")
    await cleanup

    expect(wallet.disconnectSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: sessionForA.topic }),
    )
    expect(hasPendingLogoutCleanup()).toBe(false)
    expect(() => getActiveSigner()).toThrow("No active wallet session")
  })

  it("honors a persisted logout marker on a fresh page", async () => {
    const { wallet } = createRestoredWallet(sessionForA)
    mockWalletKitInit.mockResolvedValueOnce(wallet)
    localStorage.setItem(pendingLogoutKey, "true")

    await walletConnectState.initializeWalletConnect(signerA)

    expect(wallet.disconnectSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: sessionForA.topic }),
    )
    expect(localStorage.getItem(pendingLogoutKey)).toBeNull()
    expect(getActiveSigner()).toBe(signerA)
  })

  it("honors pending logout cleanup when the same account re-logs in during initialization", async () => {
    const { wallet } = createRestoredWallet(sessionForA)
    const init = Promise.withResolvers<typeof wallet>()
    const disconnectStarted = Promise.withResolvers<void>()
    const finishDisconnect = Promise.withResolvers<void>()
    mockWalletKitInit.mockReturnValueOnce(init.promise)
    mockDisconnectSession.mockImplementationOnce(() => {
      disconnectStarted.resolve()
      return finishDisconnect.promise
    })

    const first = walletConnectState.initializeWalletConnect(signerA)
    await disconnectAllWalletConnectSessions()
    const newSigner = { ...signerA }
    const second = walletConnectState.initializeWalletConnect(newSigner)

    init.resolve(wallet)
    try {
      await expect(
        Promise.race([
          disconnectStarted.promise.then(() => "disconnecting"),
          second.then(() => "initialized"),
        ]),
      ).resolves.toBe("disconnecting")
      expect(hasPendingLogoutCleanup()).toBe(true)
      expect(() => getActiveSigner()).toThrow("No active wallet session")
    } finally {
      finishDisconnect.resolve()
      await Promise.all([first, second])
    }

    expect(wallet.disconnectSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: sessionForA.topic }),
    )
    expect(walletConnectState.sessions).toEqual([])
    expect(getActiveSigner()).toBe(newSigner)
  })

  it("drains compatible topics that appear while logout cleanup is running", async () => {
    const { wallet, activeSessions } = createRestoredWallet(sessionForA)
    const lateSession = { ...sessionForA, topic: "late-topic" }
    mockWalletKitInit.mockResolvedValueOnce(wallet)
    mockDisconnectSession.mockImplementationOnce(async () => {
      activeSessions.set(lateSession.topic, lateSession)
    })

    await disconnectAllWalletConnectSessions()
    await walletConnectState.initializeWalletConnect(signerA)

    expect(
      wallet.disconnectSession.mock.calls.map(([{ topic }]) => topic),
    ).toEqual([sessionForA.topic, lateSession.topic])
    expect(walletConnectState.sessions).toEqual([])
    expect(getActiveSigner()).toBe(signerA)
  })

  it.each([
    "resolves",
    "rejects",
  ])("cleans up a late topic even if SDK approval %s", async (outcome) => {
    const { wallet, activeSessions } = createRestoredWallet()
    mockWalletKitInit.mockResolvedValueOnce(wallet)
    await walletConnectState.initializeWalletConnect(signerA)

    const started = Promise.withResolvers<void>()
    const settle = Promise.withResolvers<void>()
    const approval = Promise.allSettled([
      trackWalletConnectApproval(async () => {
        started.resolve()
        await settle.promise
        activeSessions.set(sessionForA.topic, sessionForA)
        if (outcome === "rejects") {
          throw new Error("SDK approval did not publish")
        }
      }),
    ])
    await started.promise

    const logout = disconnectAllWalletConnectSessions()
    const sameAccount = { ...signerA }
    const login = walletConnectState.initializeWalletConnect(sameAccount)
    try {
      expect(localStorage.getItem(pendingLogoutKey)).toBe("true")
      expect(() => getActiveSigner()).toThrow("No active wallet session")
    } finally {
      settle.resolve()
      await Promise.all([approval, logout, login])
    }

    expect(wallet.disconnectSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: sessionForA.topic }),
    )
    expect(walletConnectState.sessions).toEqual([])
    expect(hasPendingLogoutCleanup()).toBe(false)
    expect(getActiveSigner()).toBe(sameAccount)
  })

  it.each([
    "disconnect rejects",
    "disconnect leaves the topic active",
  ])("keeps the signer unavailable and retries pending cleanup if %s", async (outcome) => {
    const { wallet } = createRestoredWallet(sessionForA)
    mockWalletKitInit.mockResolvedValueOnce(wallet)
    if (outcome === "disconnect rejects") {
      wallet.disconnectSession.mockRejectedValueOnce(new Error("Offline"))
    } else {
      wallet.disconnectSession.mockResolvedValueOnce(undefined)
    }

    await disconnectAllWalletConnectSessions()
    await walletConnectState.initializeWalletConnect(signerA)

    expect(wallet.disconnectSession).toHaveBeenCalledOnce()
    expect(localStorage.getItem(pendingLogoutKey)).toBe("true")
    expect(() => getActiveSigner()).toThrow("No active wallet session")

    await walletConnectState.initializeWalletConnect(signerA)
    expect(wallet.disconnectSession).toHaveBeenCalledTimes(2)
    expect(walletConnectState.sessions).toEqual([])
    expect(localStorage.getItem(pendingLogoutKey)).toBeNull()
    expect(getActiveSigner()).toBe(signerA)
  })

  it("does not publish signer and disconnects restored sessions if logged out during initialization", async () => {
    const { wallet } = createRestoredWallet(sessionForA)
    const init = Promise.withResolvers<typeof wallet>()
    mockWalletKitInit.mockReturnValueOnce(init.promise)

    // User A starts initialization
    const p1 = walletConnectState.initializeWalletConnect(signerA)

    // User logs out before initialization completes
    await disconnectAllWalletConnectSessions()

    init.resolve(wallet)
    await p1

    // Restored session must be disconnected on logout
    expect(mockDisconnectSession).toHaveBeenCalledWith({
      topic: sessionForA.topic,
      reason: expect.objectContaining({
        message: expect.stringContaining("User disconnected"),
      }),
    })

    // Stale initializer must NOT publish signerA after logout
    expect(() => getActiveSigner()).toThrow("No active wallet session")
  })

  it("prevents superseded initialization from pruning restored sessions of a newer signer", async () => {
    let resolveInit!: (wallet: unknown) => void
    const initDelay = new Promise((resolve) => {
      resolveInit = resolve
    })

    const sessionB = {
      topic: "topic-b",
      namespaces: {
        eip155: {
          accounts: [`eip155:1:${evmAddressB}`],
          methods: ["eth_sendTransaction", "personal_sign"],
          events: [],
        },
      },
    }

    const mockWallet = {
      getActiveSessions: () => ({
        "topic-b": sessionB,
      }),
      disconnectSession: mockDisconnectSession,
      pair: vi.fn(),
    }
    mockWalletKitInit.mockImplementationOnce(() => initDelay)

    // User A starts initialization
    const p1 = walletConnectState.initializeWalletConnect(signerA)
    // User B supersedes user A while WalletKit is still initializing
    const p2 = walletConnectState.initializeWalletConnect(signerB)

    resolveInit(mockWallet)
    await Promise.all([p1, p2])

    // Signer A was superseded, so it must NOT have pruned signer B's restored session
    expect(mockDisconnectSession).not.toHaveBeenCalledWith(
      expect.objectContaining({ topic: "topic-b" }),
    )
    expect(getActiveSigner()).toBe(signerB)
  })
})
