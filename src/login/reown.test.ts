import { ref } from "valtio"
import { createWalletClient, custom } from "viem"
import { celo } from "viem/chains"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const {
  mockSubscribeAccount,
  mockGetAddress,
  mockGetChainId,
  mockSwitchNetwork,
  mockGetProvider,
  mockDisconnect,
} = vi.hoisted(() => ({
  mockSubscribeAccount: vi.fn(),
  mockGetAddress: vi.fn(),
  mockGetChainId: vi.fn(),
  mockSwitchNetwork: vi.fn(),
  mockGetProvider: vi.fn(),
  mockDisconnect: vi.fn(),
}))

vi.mock("@reown/appkit", () => ({
  createAppKit: vi.fn(() => ({
    ready: vi.fn().mockResolvedValue(undefined),
    subscribeAccount: mockSubscribeAccount,
    subscribeState: vi.fn(),
    getAddress: mockGetAddress,
    getChainId: mockGetChainId,
    switchNetwork: mockSwitchNetwork,
    getProvider: mockGetProvider,
    disconnect: mockDisconnect,
  })),
}))

vi.mock("@reown/appkit-adapter-ethers", () => ({
  EthersAdapter: vi.fn(),
}))

vi.mock("@/chain/chains", () => ({
  AVAILABLE_EVM_CHAINS: new Map([
    [
      42220,
      {
        id: 42220,
        name: "Celo",
        nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
        rpcUrls: { default: { http: ["https://rpc.celo.org"] } },
      },
    ],
    [
      122,
      {
        id: 122,
        name: "Fuse",
        nativeCurrency: { name: "FUSE", symbol: "FUSE", decimals: 18 },
        rpcUrls: { default: { http: ["https://rpc.fuse.io"] } },
      },
    ],
  ]),
}))

vi.mock("@/config", () => ({
  config: {
    enabledLoginOptions: { existingWallet: true },
    walletConnectEnabled: true,
    walletConnectProjectId: "test-project-id",
  },
}))

import { sessionState } from "./context/SessionContext/state"
import {
  disconnectReown,
  getReownEip1193Provider,
  getReownSession,
  watchReownAccount,
} from "./reown"

describe("reown - coordinated switching and account monitoring", () => {
  const address = "0x1111111111111111111111111111111111111111"
  const activateSession = async () => {
    const session = await getReownSession("direct", "existing_wallet", {
      interactive: false,
      expectedAddress: address,
    })
    sessionState.session = ref(session)
    return session
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:3000" },
    })
    mockGetAddress.mockReturnValue(address)
    mockGetProvider.mockReturnValue({
      request: vi.fn(),
    })
    mockGetChainId.mockReturnValue(42220)
  })

  afterEach(() => {
    sessionState.session = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe("disconnectReown", () => {
    it("makes a following session read wait until the disconnect settled", async () => {
      await activateSession()
      let finishDisconnect: () => void = () => {}
      mockDisconnect.mockReturnValue(
        new Promise<void>((resolve) => {
          finishDisconnect = resolve
        }),
      )
      const events: string[] = []

      const disconnecting = disconnectReown().then(() =>
        events.push("disconnected"),
      )
      const sessionRead = getReownSession("direct", "existing_wallet", {
        interactive: false,
        expectedAddress: address,
      }).then(() => events.push("session read"))

      await Promise.resolve()
      expect(events).toEqual([])

      finishDisconnect()
      await Promise.all([disconnecting, sessionRead])
      expect(events).toEqual(["disconnected", "session read"])
    })

    it("stops waiting for a hung disconnect after the timeout", async () => {
      await activateSession()
      mockDisconnect.mockReturnValue(new Promise<void>(() => {}))
      vi.useFakeTimers()
      try {
        void disconnectReown()
        const sessionRead = getReownSession("direct", "existing_wallet", {
          interactive: false,
          expectedAddress: address,
        })
        await vi.advanceTimersByTimeAsync(3000)
        await expect(sessionRead).resolves.toBeDefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it("still lets later session reads proceed after a failed disconnect", async () => {
      await activateSession()
      mockDisconnect.mockRejectedValue(new Error("disconnect failed"))

      await expect(disconnectReown()).rejects.toThrow("disconnect failed")
      await expect(activateSession()).resolves.toBeDefined()
    })
  })

  describe("watchReownAccount", () => {
    type AccountState = {
      isConnected: boolean
      address?: string
      status: string
    }

    it("notifies onAccountChanged when account address changes", async () => {
      let accountCallback: (state: AccountState) => void = () => {}
      mockSubscribeAccount.mockImplementation(
        (cb: (state: AccountState) => void) => {
          accountCallback = cb
          return vi.fn()
        },
      )

      // Initialize AppKit instance via getReownSession first
      await getReownSession("direct", "existing_wallet", {
        interactive: false,
        expectedAddress: address,
      })

      const onAccountChanged = vi.fn()
      const onDisconnected = vi.fn()

      watchReownAccount(address, onAccountChanged, onDisconnected)

      // Simulate account address change
      accountCallback({
        isConnected: true,
        address: "0x2222222222222222222222222222222222222222",
        status: "connected",
      })

      expect(onAccountChanged).toHaveBeenCalledTimes(1)
      expect(onDisconnected).not.toHaveBeenCalled()
    })

    it("notifies onDisconnected without triggering accountChanged when wallet disconnects", async () => {
      let accountCallback: (state: AccountState) => void = () => {}
      mockSubscribeAccount.mockImplementation(
        (cb: (state: AccountState) => void) => {
          accountCallback = cb
          return vi.fn()
        },
      )

      // Initialize AppKit instance via getReownSession first
      await getReownSession("direct", "existing_wallet", {
        interactive: false,
        expectedAddress: address,
      })

      const onAccountChanged = vi.fn()
      const onDisconnected = vi.fn()

      watchReownAccount(address, onAccountChanged, onDisconnected)

      // Simulate external wallet disconnect
      accountCallback({
        isConnected: false,
        address: undefined,
        status: "disconnected",
      })

      expect(onDisconnected).toHaveBeenCalledTimes(1)
      expect(onAccountChanged).not.toHaveBeenCalled()
    })
  })

  describe("coordinated network switching", () => {
    it("queues a LiFi wallet send behind a chain switch and keeps the chain until submission finishes", async () => {
      const switchStarted = Promise.withResolvers<void>()
      const finishSwitch = Promise.withResolvers<void>()
      const swapStarted = Promise.withResolvers<void>()
      const finishSwap = Promise.withResolvers<void>()
      const executionOrder: string[] = []
      let activeChain = celo.id as number
      mockGetChainId.mockImplementation(() => activeChain)
      mockSwitchNetwork.mockImplementation(async ({ id }) => {
        executionOrder.push(`switch_started:${id}`)
        if (executionOrder.length === 1) {
          switchStarted.resolve()
          await finishSwitch.promise
        }
        activeChain = id
        executionOrder.push(`switch_finished:${id}`)
      })
      const walletRequest = vi.fn(async () => {
        executionOrder.push(`swap_started:${activeChain}`)
        swapStarted.resolve()
        await finishSwap.promise
        executionOrder.push(`swap_finished:${activeChain}`)
        return "0xswaphash"
      })
      mockGetProvider.mockReturnValue({ request: walletRequest })
      const session = await activateSession()
      const { BrowserProvider } = await import("ethers")
      vi.spyOn(BrowserProvider.prototype, "getSigner").mockResolvedValue({
        signTypedData: vi.fn(async () => {
          executionOrder.push(`sign:${activeChain}`)
          return "0xsignature"
        }),
      } as never)

      const { provider } = await getReownEip1193Provider(
        address,
        celo.id,
        vi.fn(),
        vi.fn(),
      )
      const swapClient = createWalletClient({
        account: address,
        chain: celo,
        transport: custom(provider),
      })
      const signer = session.signer.EVM
      const firstSign = signer.signTypedData({ chainId: 122 }, {}, {})
      await switchStarted.promise
      const swap = swapClient.sendTransaction({ to: address, value: BigInt(1) })

      // Let viem reach the RPC request while the first switch is still pending.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(walletRequest).not.toHaveBeenCalled()
      finishSwitch.resolve()
      await swapStarted.promise
      const nextSign = signer.signTypedData({ chainId: 122 }, {}, {})
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(activeChain).toBe(celo.id)
      finishSwap.resolve()

      await expect(swap).resolves.toBe("0xswaphash")
      await Promise.all([firstSign, nextSign])
      expect(executionOrder).toEqual([
        "switch_started:122",
        "switch_finished:122",
        "sign:122",
        "switch_started:42220",
        "switch_finished:42220",
        "swap_started:42220",
        "swap_finished:42220",
        "switch_started:122",
        "switch_finished:122",
        "sign:122",
      ])
    })

    it("releases the queue when a chain switch fails so subsequent operations can proceed", async () => {
      const session = await activateSession()

      // First call: switch to Fuse (122), but user rejects switch
      mockSwitchNetwork.mockRejectedValueOnce(
        new Error("User rejected chain switch"),
      )

      expect(session.signer.EVM.submitTransaction).toBeDefined()

      await expect(
        session.signer.EVM.submitTransaction?.({
          chainId: 122,
          to: "0xrecipient",
          value: BigInt(0),
        }),
      ).rejects.toThrow("User rejected chain switch")

      // Second call: now switch to Celo (42220) which succeeds
      // If the queue was not released in finally, this would hang forever!
      mockSwitchNetwork.mockResolvedValueOnce(undefined)
      mockGetChainId.mockReturnValue(42220)

      // Mock signer sendUncheckedTransaction
      const { BrowserProvider } = await import("ethers")
      const mockSigner = {
        sendUncheckedTransaction: vi.fn().mockResolvedValue("0xsuccesshash"),
      }
      vi.spyOn(BrowserProvider.prototype, "getSigner").mockResolvedValue(
        mockSigner as never,
      )

      const hash = await session.signer.EVM.submitTransaction?.({
        chainId: 42220,
        to: "0xrecipient",
        value: BigInt(0),
      })

      expect(hash).toBe("0xsuccesshash")
    })

    it("serializes signMessage so it cannot interleave with an in-progress submitTransaction", async () => {
      const session = await activateSession()

      const executionOrder: string[] = []
      let resolveSubmit: () => void = () => {}
      const submitInFlight = new Promise<void>((resolve) => {
        resolveSubmit = resolve
      })

      const { BrowserProvider } = await import("ethers")
      const mockSigner = {
        sendUncheckedTransaction: vi.fn(async () => {
          executionOrder.push("submit_started")
          await submitInFlight
          executionOrder.push("submit_finished")
          return "0xhash"
        }),
        signMessage: vi.fn(async () => {
          executionOrder.push("sign_message")
          return "0xsignature"
        }),
      }
      vi.spyOn(BrowserProvider.prototype, "getSigner").mockResolvedValue(
        mockSigner as never,
      )

      mockSwitchNetwork.mockResolvedValue(undefined)
      mockGetChainId.mockReturnValue(42220)

      // 1. Start submitTransaction (it acquires the lock and waits on submitInFlight)
      const submitPromise = session.signer.EVM.submitTransaction?.({
        chainId: 42220,
        to: "0xrecipient",
        value: BigInt(0),
      })

      // 2. Concurrently call signMessage while submitTransaction holds the lock
      const signMessagePromise =
        session.signer.EVM.signMessage?.("test-payload")

      // Give event loop ticks to confirm signMessage cannot proceed while submit holds lock
      await new Promise((r) => setTimeout(r, 50))
      expect(executionOrder).toEqual(["submit_started"])
      expect(mockSigner.signMessage).not.toHaveBeenCalled()

      // 3. Complete the in-flight submission
      resolveSubmit()
      await submitPromise
      const signature = await signMessagePromise

      // 4. Verify signMessage executed strictly after submitTransaction finished
      expect(executionOrder).toEqual([
        "submit_started",
        "submit_finished",
        "sign_message",
      ])
      expect(signature).toBe("0xsignature")
    })

    it("holds chainOpLock until signTypedData finishes and does not allow a concurrent operation to proceed while signing is pending", async () => {
      const address = "0x1111111111111111111111111111111111111111"
      mockGetAddress.mockReturnValue(address)
      mockGetProvider.mockReturnValue({ request: vi.fn() })

      const session = await activateSession()

      let resolveSigning!: () => void
      const signingInFlight = new Promise<void>((resolve) => {
        resolveSigning = resolve
      })

      const executionOrder: string[] = []
      const mockSigner = {
        signTypedData: vi.fn(async () => {
          executionOrder.push("typed_data_started")
          await signingInFlight
          executionOrder.push("typed_data_finished")
          return "0xtypedsig"
        }),
        sendUncheckedTransaction: vi.fn(async () => {
          executionOrder.push("submit_executed")
          return "0xhash"
        }),
      }
      const { BrowserProvider } = await import("ethers")
      vi.spyOn(BrowserProvider.prototype, "getSigner").mockResolvedValue(
        mockSigner as never,
      )

      mockSwitchNetwork.mockResolvedValue(undefined)
      mockGetChainId.mockReturnValue(42220)

      // 1. Start signTypedData (must hold lock while waiting for wallet user)
      const signPromise = session.signer.EVM.signTypedData?.(
        { chainId: 42220 },
        {},
        {},
      )

      await new Promise((r) => setTimeout(r, 20))

      // 2. Concurrently attempt submitTransaction while signTypedData is pending
      const submitPromise = session.signer.EVM.submitTransaction?.({
        chainId: 42220,
        to: "0xrecipient",
        value: BigInt(0),
      })

      await new Promise((r) => setTimeout(r, 50))
      expect(executionOrder).toEqual(["typed_data_started"])
      expect(mockSigner.sendUncheckedTransaction).not.toHaveBeenCalled()

      // 3. Complete the in-flight signing
      resolveSigning()
      const signature = await signPromise
      await submitPromise

      expect(executionOrder).toEqual([
        "typed_data_started",
        "typed_data_finished",
        "submit_executed",
      ])
      expect(signature).toBe("0xtypedsig")
    })
  })

  describe("direct signer session guard", () => {
    // Use the real ethers signer with a mocked EIP-1193 wallet boundary.
    const mockWallet = (request: (method: string) => Promise<unknown>) => {
      const walletRequest = vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [address]
        if (method === "eth_chainId") return `0x${celo.id.toString(16)}`
        return request(method)
      })
      mockGetProvider.mockReturnValue({ request: walletRequest })
      return walletRequest
    }

    it("rejects queued submit, message and typed-data requests after same-address re-login", async () => {
      const promptStarted = Promise.withResolvers<void>()
      const finishPrompt = Promise.withResolvers<string>()
      const walletRequest = mockWallet(async (method) => {
        if (method === "personal_sign") {
          promptStarted.resolve()
          return finishPrompt.promise
        }
        if (method === "eth_signTypedData_v4") return "0xtypedsig"
        if (method === "eth_sendTransaction") return "0xhash"
        throw new Error(`Unexpected wallet request: ${method}`)
      })
      const { signer } = await activateSession()
      const inFlight = signer.EVM.signMessage("already sent")
      await promptStarted.promise

      const queued = Promise.allSettled([
        signer.EVM.signMessage("queued"),
        signer.EVM.signTypedData(
          { chainId: celo.id },
          { Message: [{ name: "text", type: "string" }] },
          { text: "queued" },
        ),
        signer.EVM.submitTransaction?.({
          chainId: celo.id,
          to: address,
          gasLimit: BigInt(21_000),
        }),
      ])
      sessionState.session = null
      const current = await activateSession()
      finishPrompt.resolve("0xsignature")

      await expect(inFlight).resolves.toBe("0xsignature")
      for (const outcome of await queued) {
        expect(outcome).toMatchObject({
          status: "rejected",
          reason: { message: "GoodWallet session changed. Please reconnect." },
        })
      }
      expect(
        walletRequest.mock.calls
          .map(([{ method }]) => method)
          .filter(
            (method) => !["eth_accounts", "eth_chainId"].includes(method),
          ),
      ).toEqual(["personal_sign"])
      await expect(current.signer.EVM.signMessage("current")).resolves.toBe(
        "0xsignature",
      )
    })

    it("does not forward submission if logout happens during ethers gas estimation", async () => {
      const estimationStarted = Promise.withResolvers<void>()
      const finishEstimation = Promise.withResolvers<string>()
      const walletRequest = mockWallet(async (method) => {
        if (method === "eth_estimateGas") {
          estimationStarted.resolve()
          return finishEstimation.promise
        }
        if (method === "eth_sendTransaction") return "0xhash"
        throw new Error(`Unexpected wallet request: ${method}`)
      })
      const { signer } = await activateSession()
      const submitted = signer.EVM.submitTransaction?.({
        to: address,
        chainId: celo.id,
      })
      await estimationStarted.promise
      sessionState.session = null
      finishEstimation.resolve("0x5208")

      await expect(submitted).rejects.toThrow("GoodWallet session changed")
      expect(walletRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ method: "eth_sendTransaction" }),
      )
    })

    it("checks operation authorization after the queue resumes without releasing an active prompt", async () => {
      const promptStarted = Promise.withResolvers<void>()
      const finishPrompt = Promise.withResolvers<string>()
      const walletRequest = mockWallet(async (method) => {
        if (method === "personal_sign") {
          promptStarted.resolve()
          return finishPrompt.promise
        }
        throw new Error(`Unexpected wallet request: ${method}`)
      })
      const { signer } = await activateSession()
      let authorized = true
      const assertActive = vi.fn(() => {
        if (!authorized) throw new Error("Operation revoked")
      })
      const guarded = signer.EVM.withOperationGuard?.(assertActive)
      if (!guarded?.submitTransaction) throw new Error("Missing guarded signer")
      const inFlight = signer.EVM.signMessage("active prompt")
      await promptStarted.promise

      const queued = Promise.allSettled([
        guarded.signMessage("queued message"),
        guarded.signTypedData({ chainId: 122 }, {}, {}),
        guarded.submitTransaction({
          chainId: 122,
          to: address,
          gasLimit: BigInt(21_000),
        }),
      ])
      authorized = false
      try {
        await Promise.resolve()
        expect(assertActive).not.toHaveBeenCalled()
      } finally {
        finishPrompt.resolve("0xsignature")
        await inFlight
        await queued
      }

      await expect(queued).resolves.toEqual(
        Array.from({ length: 3 }, () => ({
          status: "rejected",
          reason: expect.objectContaining({ message: "Operation revoked" }),
        })),
      )
      expect(mockSwitchNetwork).not.toHaveBeenCalled()
      expect(
        walletRequest.mock.calls.filter(
          ([{ method }]) => method === "personal_sign",
        ),
      ).toHaveLength(1)
    })

    it("rechecks operation authorization at the submitting RPC boundary", async () => {
      const estimationStarted = Promise.withResolvers<void>()
      const finishEstimation = Promise.withResolvers<string>()
      const walletRequest = mockWallet(async (method) => {
        if (method === "eth_estimateGas") {
          estimationStarted.resolve()
          return finishEstimation.promise
        }
        throw new Error(`Unexpected wallet request: ${method}`)
      })
      const { signer } = await activateSession()
      let authorized = true
      const guarded = signer.EVM.withOperationGuard?.(() => {
        if (!authorized) throw new Error("Operation revoked")
      })
      if (!guarded?.submitTransaction) throw new Error("Missing guarded signer")
      const submitted = guarded.submitTransaction({
        to: address,
        chainId: celo.id,
      })
      await estimationStarted.promise
      authorized = false
      finishEstimation.resolve("0x5208")

      await expect(submitted).rejects.toThrow("Operation revoked")
      expect(walletRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ method: "eth_sendTransaction" }),
      )
    })
  })
})
