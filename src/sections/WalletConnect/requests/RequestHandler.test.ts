import { formatJsonRpcResult } from "@json-rpc-tools/utils"
import { getSdkError } from "@walletconnect/utils"
import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  mockOpenDialog,
  mockCaptureEvent,
  mockRejectSession,
  mockApproveSession,
  mockRespondSessionRequest,
} = vi.hoisted(() => ({
  mockOpenDialog: vi.fn(),
  mockCaptureEvent: vi.fn(),
  mockRejectSession: vi.fn().mockResolvedValue(undefined),
  mockApproveSession: vi.fn().mockResolvedValue(undefined),
  mockRespondSessionRequest: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/chain/chains", () => {
  const celoChain = { id: 42220, name: "Celo", family: "EVM" }
  const ethChain = { id: 1, name: "Ethereum", family: "EVM" }
  return {
    AVAILABLE_CHAINS_IDS: [42220, 1],
    AVAILABLE_EVM_CHAINS: new Map([
      [42220, celoChain],
      [1, ethChain],
    ]),
    AVAILABLE_CHAINS: new Map([
      [42220, celoChain],
      [1, ethChain],
    ]),
  }
})

vi.mock("./SolanaRequestHandlerUtil", () => ({
  approveSolanaRequest: vi.fn(),
}))

vi.mock("./BIP122RequestHandlerUtil", () => ({
  approveBIP122Request: vi.fn(),
}))

vi.mock("./EIP5792RequestHandlerUtil", () => ({
  approveEIP5792Request: vi.fn(),
}))

vi.mock("ethers-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ethers-utils")>()),
  getEthersProvider: () => ({}),
}))

vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: vi.fn(),
}))

vi.mock("@/analytics/useAnalytics", () => ({
  captureEvent: mockCaptureEvent,
}))

vi.mock("../store/walletConnectDialogStore", () => ({
  openWalletConnectDialog: mockOpenDialog,
}))

vi.mock("../store/walletConnectStore", () => ({
  flushWalletConnectLogoutCleanup: vi.fn(),
}))

vi.mock("@/utils/reownAppKitWrapper", () => ({
  getCloseAfterWCAction: () => false,
}))

import type { ISigner } from "@/login/types"

import {
  BIP122_MAINNET_CAIP2,
  BIP122_SIGNING_METHODS,
} from "../data/BIP122Data"
import {
  clearPendingLogoutCleanup,
  disconnectAllWalletConnectSessions,
} from "../store/walletConnectLogout"
import { approveBIP122Request } from "./BIP122RequestHandlerUtil"
import { setupListeners } from "./RequestHandler"

type MockWalletKit = {
  on: ReturnType<typeof vi.fn>
  removeListener: ReturnType<typeof vi.fn>
  rejectSession: ReturnType<typeof vi.fn>
  approveSession: ReturnType<typeof vi.fn>
  respondSessionRequest: ReturnType<typeof vi.fn>
  getActiveSessions: ReturnType<typeof vi.fn<() => Record<string, unknown>>>
  getPendingSessionRequests: ReturnType<
    typeof vi.fn<() => { id: number; topic: string }[]>
  >
  engine: {
    signClient: {
      formatAuthMessage: ReturnType<typeof vi.fn>
      approveSessionAuthenticate: ReturnType<typeof vi.fn>
      rejectSessionAuthenticate: ReturnType<typeof vi.fn>
      events: {
        on: ReturnType<typeof vi.fn>
        removeListener: ReturnType<typeof vi.fn>
      }
    }
  }
}

describe("RequestHandler - Session Proposal", () => {
  let listeners: Record<string, (arg: unknown) => Promise<void>>
  let mockWalletKit: MockWalletKit
  let mockSigner: ISigner
  let pendingSessionRequests: { id: number; topic: string }[]

  beforeEach(() => {
    vi.resetAllMocks()
    clearPendingLogoutCleanup()
    listeners = {}
    // The SDK keeps a session request pending until it is answered or expires.
    pendingSessionRequests = []

    mockWalletKit = {
      on: vi.fn((event: string, handler: (arg: unknown) => Promise<void>) => {
        listeners[event] =
          event === "session_request"
            ? async (arg) => {
                const { id, topic } = arg as { id: number; topic: string }
                pendingSessionRequests.push({ id, topic })
                return handler(arg)
              }
            : handler
      }),
      removeListener: vi.fn(),
      rejectSession: mockRejectSession,
      approveSession: mockApproveSession,
      respondSessionRequest: mockRespondSessionRequest,
      getActiveSessions: vi.fn(() => ({})),
      getPendingSessionRequests: vi.fn(() => pendingSessionRequests),
      engine: {
        signClient: {
          formatAuthMessage: vi.fn(() => "Test authentication message"),
          approveSessionAuthenticate: vi.fn(async () => ({
            session: undefined,
          })),
          rejectSessionAuthenticate: vi.fn(async () => {}),
          events: {
            on: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
    }

    // External EVM wallet: has EVM with submitTransaction, but NO solana/BTC
    mockSigner = {
      EVM: {
        address: "0x1111111111111111111111111111111111111111",
        signMessage: vi.fn(),
        signTypedData: vi.fn(),
        signTransaction: vi.fn(),
        submitTransaction: vi.fn(),
      },
    } as unknown as ISigner

    setupListeners(() => mockSigner, mockWalletKit as never, vi.fn())
  })

  it.each([
    { outcome: "resolves", error: undefined },
    { outcome: "rejects", error: new Error("Failed to send rejection") },
  ])("handles a proposal without an active signer when rejectSession $outcome", async ({
    error,
  }) => {
    setupListeners(
      () => {
        throw new Error("No active wallet session")
      },
      mockWalletKit as never,
      vi.fn(),
    )
    if (error) mockRejectSession.mockRejectedValueOnce(error)

    const proposal = { id: 12345 }
    await expect(listeners.session_proposal(proposal)).resolves.toBeUndefined()
    expect(mockRejectSession).toHaveBeenCalledExactlyOnceWith({
      id: proposal.id,
      reason: getSdkError("USER_REJECTED"),
    })
    expect(mockApproveSession).not.toHaveBeenCalled()
    expect(mockOpenDialog).not.toHaveBeenCalled()
  })

  it("rejects session proposal with UNSUPPORTED_CHAINS when required chains are not supported", async () => {
    const onSessionProposal = listeners.session_proposal
    expect(onSessionProposal).toBeDefined()

    // Proposal requesting an unsupported chain (e.g. Solana or Bitcoin for EVM-only wallet)
    const unsupportedProposal = {
      id: 12345,
      params: {
        requiredNamespaces: {
          solana: {
            chains: ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
            methods: ["solana_signTransaction"],
            events: [],
          },
        },
        optionalNamespaces: {},
      },
      verifyContext: {
        verified: {
          origin: "https://solana-dapp.com",
        },
      },
    }

    await onSessionProposal(unsupportedProposal)

    // Verify error dialog was shown
    expect(mockOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
      }),
    )

    // Verify rejectSession was called with UNSUPPORTED_CHAINS error so dApp does not hang
    expect(mockRejectSession).toHaveBeenCalledWith({
      id: 12345,
      reason: expect.objectContaining({
        message: expect.stringContaining("Unsupported"),
      }),
    })
  })

  it("rejects session proposal with UNSUPPORTED_METHODS when required methods are not supported", async () => {
    const onSessionProposal = listeners.session_proposal
    expect(onSessionProposal).toBeDefined()

    // Proposal requesting an unsupported method for external wallet (e.g. eth_signTransaction)
    const unsupportedProposal = {
      id: 54321,
      params: {
        requiredNamespaces: {
          eip155: {
            chains: ["eip155:42220"],
            methods: ["eth_signTransaction"],
            events: [],
          },
        },
        optionalNamespaces: {},
      },
      verifyContext: {
        verified: {
          origin: "https://evm-dapp.com",
        },
      },
    }

    await onSessionProposal(unsupportedProposal)

    // Verify error dialog was shown with unsupported methods
    expect(mockOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        errorText: expect.stringContaining("eth_signTransaction"),
      }),
    )

    // Verify rejectSession was called with UNSUPPORTED_METHODS error so dApp does not hang
    expect(mockRejectSession).toHaveBeenCalledWith({
      id: 54321,
      reason: expect.objectContaining({
        code: 5101,
        message: expect.stringContaining("Unsupported methods"),
      }),
    })

    // Dialog was not opened for approval
    expect(mockOpenDialog).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: "sessionProposal",
      }),
    )
  })

  it("accepts session proposal with chain-scoped namespace keys (eip155:1)", async () => {
    const onSessionProposal = listeners.session_proposal
    expect(onSessionProposal).toBeDefined()

    mockOpenDialog.mockResolvedValueOnce("accepted")

    const scopedProposal = {
      id: 99999,
      params: {
        requiredNamespaces: {
          "eip155:1": {
            methods: ["personal_sign"],
            events: [],
          },
        },
        optionalNamespaces: {},
      },
      verifyContext: {
        verified: {
          origin: "https://ethereum-dapp.com",
        },
      },
    }

    await onSessionProposal(scopedProposal)

    // Should NOT reject as UNSUPPORTED_CHAINS
    expect(mockRejectSession).not.toHaveBeenCalled()
    expect(mockOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "sessionProposal",
      }),
    )
  })

  it("rejects session request if session topic is not compatible with active signer", async () => {
    const onSessionRequest = listeners.session_request
    expect(onSessionRequest).toBeDefined()

    // Session belongs to another address
    const otherAccountSession = {
      topic: "other-topic",
      namespaces: {
        eip155: {
          accounts: ["eip155:1:0x9999999999999999999999999999999999999999"],
          methods: ["personal_sign"],
          events: [],
        },
      },
    }

    mockWalletKit.getActiveSessions = vi.fn(() => ({
      "other-topic": otherAccountSession,
    }))

    const requestEvent = {
      id: 111,
      topic: "other-topic",
      params: {
        request: {
          method: "personal_sign",
          params: ["0xhello", "0x1111111111111111111111111111111111111111"],
        },
        chainId: "eip155:1",
      },
    }

    await onSessionRequest(requestEvent)

    // Should open error dialog and reject request with USER_DISCONNECTED
    expect(mockOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
      }),
    )
    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: "other-topic",
      response: expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining("disconnected"),
        }),
      }),
    })
  })

  it("rejects session request if signer switches while approval dialog is open", async () => {
    let activeSigner = mockSigner
    listeners = {}
    setupListeners(() => activeSigner, mockWalletKit as never, vi.fn())
    const onSessionRequest = listeners.session_request
    expect(onSessionRequest).toBeDefined()

    const compatibleSession = {
      topic: "compatible-topic",
      namespaces: {
        eip155: {
          accounts: ["eip155:1:0x1111111111111111111111111111111111111111"],
          methods: ["personal_sign"],
          events: [],
        },
      },
    }

    mockWalletKit.getActiveSessions = vi.fn(() => ({
      "compatible-topic": compatibleSession,
    }))

    // Dialog opens, and while it is open, user switches accounts
    mockOpenDialog.mockImplementationOnce(async () => {
      activeSigner = {
        EVM: {
          address: "0x2222222222222222222222222222222222222222",
          signMessage: vi.fn(),
          signTypedData: vi.fn(),
          signTransaction: vi.fn(),
          submitTransaction: vi.fn(),
        },
      } as unknown as ISigner
      return "accepted"
    })

    const requestEvent = {
      id: 222,
      topic: "compatible-topic",
      params: {
        request: {
          method: "personal_sign",
          params: ["0xhello", "0x1111111111111111111111111111111111111111"],
        },
        chainId: "eip155:1",
      },
    }

    await onSessionRequest(requestEvent)

    // Since active signer changed to 0x2222... during approval, post-dialog check fails
    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: "compatible-topic",
      response: expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining("disconnected"),
        }),
      }),
    })
  })

  const signingMethods = [
    "personal_sign",
    "eth_signTypedData",
    "eth_signTypedData_v3",
    "eth_signTypedData_v4",
  ]

  const evmRequest = (method: string, params: unknown[]) => {
    const topic = "signing-topic"
    mockWalletKit.getActiveSessions.mockReturnValue({
      [topic]: {
        topic,
        namespaces: {
          eip155: {
            accounts: [`eip155:1:${mockSigner.EVM.address}`],
            methods: [method],
            events: [],
          },
        },
      },
    })
    return {
      id: 333,
      topic,
      params: {
        chainId: "eip155:1",
        request: { method, params },
      },
    }
  }

  const signingRequest = (method: string, address: string) =>
    evmRequest(
      method,
      method === "personal_sign"
        ? ["0x6869", address]
        : [address, JSON.stringify({ domain: {}, types: {}, message: {} })],
    )

  it.each(
    signingMethods,
  )("rejects %s for an address other than the connected account", async (method) => {
    const request = signingRequest(
      method,
      "0x2222222222222222222222222222222222222222",
    )
    mockOpenDialog.mockResolvedValueOnce("accepted")

    await listeners.session_request(request)

    expect(mockSigner.EVM.signMessage).not.toHaveBeenCalled()
    expect(mockSigner.EVM.signTypedData).not.toHaveBeenCalled()
    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: request.topic,
      response: expect.objectContaining({
        error: expect.objectContaining({
          message:
            "Signing request address does not match the connected account",
        }),
      }),
    })
  })

  it.each(
    signingMethods,
  )("accepts %s for the connected account regardless of address casing", async (method) => {
    mockSigner.EVM.address = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1bEAeD"
    const request = signingRequest(method, mockSigner.EVM.address.toLowerCase())
    mockOpenDialog.mockResolvedValueOnce("accepted")
    vi.mocked(mockSigner.EVM.signMessage).mockResolvedValue("0xsignature")
    vi.mocked(mockSigner.EVM.signTypedData).mockResolvedValue("0xsignature")

    await listeners.session_request(request)

    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: request.topic,
      response: expect.objectContaining({ result: "0xsignature" }),
    })
  })

  it("rejects a request if its topic disappears while approval is open, even with the same signer", async () => {
    const request = signingRequest("personal_sign", mockSigner.EVM.address)
    mockOpenDialog.mockImplementationOnce(async () => {
      mockWalletKit.getActiveSessions.mockReturnValue({})
      return "accepted"
    })

    await listeners.session_request(request)

    expect(mockSigner.EVM.signMessage).not.toHaveBeenCalled()
    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: request.topic,
      response: expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining("disconnected"),
        }),
      }),
    })
  })

  it("ignores a request that already expired before the prompt", async () => {
    const request = signingRequest("personal_sign", mockSigner.EVM.address)
    mockWalletKit.getPendingSessionRequests.mockReturnValue([])

    await listeners.session_request(request)

    expect(mockOpenDialog).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "sessionRequest" }),
    )
    expect(mockSigner.EVM.signMessage).not.toHaveBeenCalled()
    expect(mockRespondSessionRequest).not.toHaveBeenCalled()
  })

  it("does not dispatch a request that expires while the prompt is open", async () => {
    const request = signingRequest("personal_sign", mockSigner.EVM.address)
    mockOpenDialog.mockImplementationOnce(async () => {
      mockWalletKit.getPendingSessionRequests.mockReturnValue([])
      return "accepted"
    })

    await listeners.session_request(request)

    expect(mockSigner.EVM.signMessage).not.toHaveBeenCalled()
  })

  it("passes topic authorization through to the external signer for deferred work", async () => {
    const request = signingRequest("personal_sign", mockSigner.EVM.address)
    const signing = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    mockOpenDialog.mockResolvedValueOnce("accepted")
    mockSigner.EVM.withOperationGuard = (assertActive) => ({
      ...mockSigner.EVM,
      signMessage: async (message) => {
        signing.resolve()
        await resume.promise
        assertActive()
        return mockSigner.EVM.signMessage(message)
      },
    })

    const response = listeners.session_request(request)
    await signing.promise
    mockWalletKit.getActiveSessions.mockReturnValue({})
    resume.resolve()
    await response

    expect(mockSigner.EVM.signMessage).not.toHaveBeenCalled()
    expect(mockRespondSessionRequest).toHaveBeenCalledWith({
      topic: request.topic,
      response: expect.objectContaining({
        error: expect.objectContaining({
          message: getSdkError("USER_DISCONNECTED").message,
        }),
      }),
    })
  })

  it.each(
    signingMethods,
  )("rejects a late %s result after logout even if the topic is still listed", async (method) => {
    const request = signingRequest(method, mockSigner.EVM.address)
    const sign =
      method === "personal_sign"
        ? mockSigner.EVM.signMessage
        : mockSigner.EVM.signTypedData
    mockOpenDialog.mockResolvedValueOnce("accepted")
    vi.mocked(sign).mockImplementationOnce(async () => {
      await disconnectAllWalletConnectSessions()
      return "0xmock-signature"
    })

    await listeners.session_request(request)

    expect(mockOpenDialog).toHaveBeenCalledTimes(1)
    expect(mockWalletKit.getActiveSessions()[request.topic]).toBeDefined()
    expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
      topic: request.topic,
      response: {
        id: request.id,
        jsonrpc: "2.0",
        error: expect.objectContaining({
          message: getSdkError("USER_DISCONNECTED").message,
        }),
      },
    })
  })

  it("rejects a late signature if its topic was removed without changing signers", async () => {
    const request = signingRequest("personal_sign", mockSigner.EVM.address)
    mockOpenDialog.mockResolvedValueOnce("accepted")
    vi.mocked(mockSigner.EVM.signMessage).mockImplementationOnce(async () => {
      mockWalletKit.getActiveSessions.mockReturnValue({})
      return "0xmock-signature"
    })

    await listeners.session_request(request)

    expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
      topic: request.topic,
      response: {
        id: request.id,
        jsonrpc: "2.0",
        error: expect.objectContaining({
          message: getSdkError("USER_DISCONNECTED").message,
        }),
      },
    })
  })

  it("keeps the hash of an already-submitted EVM transaction after logout", async () => {
    const request = evmRequest("eth_sendTransaction", [
      { to: mockSigner.EVM.address },
    ])
    mockOpenDialog.mockResolvedValueOnce("accepted")
    mockSigner.EVM.submitTransaction = vi.fn(async () => {
      await disconnectAllWalletConnectSessions()
      return "0xmock-hash"
    })

    await listeners.session_request(request)

    expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
      topic: request.topic,
      response: formatJsonRpcResult(request.id, "0xmock-hash"),
    })
  })

  it("keeps the ID of an already-broadcast Bitcoin transfer after logout", async () => {
    const address = "mock-btc-address"
    const topic = "btc-topic"
    const chainId = BIP122_MAINNET_CAIP2
    const method = BIP122_SIGNING_METHODS.BIP122_SEND_TRANSACTION
    const id = 334
    mockSigner.EVM.submitTransaction = undefined
    mockSigner.BTC = { address, publicKey: "mock-key", signPsbt: vi.fn() }
    mockWalletKit.getActiveSessions.mockReturnValue({
      [topic]: {
        topic,
        namespaces: {
          bip122: { accounts: [`${chainId}:${address}`], methods: [method] },
        },
      },
    })
    mockOpenDialog.mockResolvedValueOnce("accepted")
    const response = formatJsonRpcResult(id, { txId: "mock-tx-id" })
    vi.mocked(approveBIP122Request).mockImplementationOnce(async () => {
      await disconnectAllWalletConnectSessions()
      return response
    })

    await listeners.session_request({
      id,
      topic,
      params: { chainId, request: { method, params: {} } },
    })

    expect(mockRespondSessionRequest).toHaveBeenCalledExactlyOnceWith({
      topic,
      response,
    })
  })

  const authRequest = {
    id: 401,
    params: {
      authPayload: {
        chains: ["eip155:1"],
        domain: "wallet-qa.example",
        aud: "https://wallet-qa.example",
        version: "1",
        nonce: "mockonly",
        iat: "2026-01-01T00:00:00.000Z",
      },
    },
  }

  it("approves authentication for an unchanged wallet session", async () => {
    mockOpenDialog.mockResolvedValueOnce("accepted")
    vi.mocked(mockSigner.EVM.signMessage).mockResolvedValue("0xsignature")

    await listeners.session_authenticate(authRequest)

    expect(
      mockWalletKit.engine.signClient.approveSessionAuthenticate,
    ).toHaveBeenCalledExactlyOnceWith({
      id: authRequest.id,
      auths: [
        expect.objectContaining({ s: { t: "eip191", s: "0xsignature" } }),
      ],
    })
    expect(
      mockWalletKit.engine.signClient.rejectSessionAuthenticate,
    ).not.toHaveBeenCalled()
  })

  it("does not use a signature returned after the originating session ends", async () => {
    const signing = Promise.withResolvers<void>()
    const signature = Promise.withResolvers<string>()
    mockOpenDialog.mockResolvedValueOnce("accepted")
    vi.mocked(mockSigner.EVM.signMessage).mockImplementationOnce(() => {
      signing.resolve()
      return signature.promise
    })

    const authentication = listeners.session_authenticate(authRequest)
    await signing.promise
    await disconnectAllWalletConnectSessions()
    signature.resolve("0xsignature")
    await authentication

    expect(
      mockWalletKit.engine.signClient.approveSessionAuthenticate,
    ).not.toHaveBeenCalled()
    expect(
      mockWalletKit.engine.signClient.rejectSessionAuthenticate,
    ).toHaveBeenCalledExactlyOnceWith({
      id: authRequest.id,
      reason: getSdkError("USER_DISCONNECTED"),
    })
  })
})
