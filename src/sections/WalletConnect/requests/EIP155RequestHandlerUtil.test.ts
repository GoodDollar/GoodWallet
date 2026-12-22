import { beforeEach, describe, expect, it, vi } from "vitest"

const { mockSendTransactionHash, mockConnect, mockOpenDialog } = vi.hoisted(
  () => {
    const sendTransactionHash = vi.fn().mockResolvedValue("0xhash")
    return {
      mockSendTransactionHash: sendTransactionHash,
      mockConnect: vi.fn(() => ({ sendTransactionHash })),
      mockOpenDialog: vi.fn(),
    }
  },
)

vi.mock("ethers-utils", () => ({
  getEthersProvider: vi.fn(() => ({})),
}))

vi.mock("../store/walletConnectDialogStore", () => ({
  openWalletConnectDialog: mockOpenDialog,
}))

import type { WalletWrapper } from "../utils/WalletWrapper"
import { approveEIP155Request } from "./EIP155RequestHandlerUtil"

const buildSendTransactionEvent = (
  transactionChainId?: number | string | null,
) =>
  ({
    id: 7,
    topic: "topic",
    params: {
      chainId: "eip155:42220",
      request: {
        method: "eth_sendTransaction",
        params: [
          {
            to: "0x2222222222222222222222222222222222222222",
            value: "0x1",
            ...(transactionChainId === undefined
              ? {}
              : { chainId: transactionChainId }),
          },
        ],
      },
    },
  }) as unknown as Parameters<typeof approveEIP155Request>[1]

describe("approveEIP155Request eth_sendTransaction chain handling", () => {
  const wallet = { connect: mockConnect } as unknown as WalletWrapper

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendTransactionHash.mockResolvedValue("0xhash")
  })

  it("rejects a transaction whose chainId differs from the approved request chain", async () => {
    const response = await approveEIP155Request(
      wallet,
      buildSendTransactionEvent(1),
    )

    expect(mockSendTransactionHash).not.toHaveBeenCalled()
    expect(response).toMatchObject({
      error: {
        message: "Transaction chainId does not match the requested network",
      },
    })
  })

  it("sends a transaction whose chainId matches, including a hex string", async () => {
    const response = await approveEIP155Request(
      wallet,
      buildSendTransactionEvent("0xa4ec"),
    )

    expect(mockSendTransactionHash).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 42220 }),
    )
    expect(response).toMatchObject({ result: "0xhash" })
  })

  it("treats a null chainId as absent instead of mismatching chain 0", async () => {
    await approveEIP155Request(wallet, buildSendTransactionEvent(null))

    expect(mockSendTransactionHash).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 42220 }),
    )
  })

  it("sends a transaction that carries no chainId on the request chain", async () => {
    await approveEIP155Request(wallet, buildSendTransactionEvent())

    expect(mockSendTransactionHash).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 42220 }),
    )
  })
})
