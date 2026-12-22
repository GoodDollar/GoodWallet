import {
  type Address,
  encodeEventTopics,
  encodeFunctionData,
  getAddress,
  type Hash,
  type Hex,
  pad,
  TransactionReceiptNotFoundError,
  toHex,
} from "viem"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { CONFIDENTIAL_TOKEN_ABI, GCACL_ABI } from "./abi"
import { SodaClient } from "./client"
import { CELO_BUBBLE } from "./config"
import { bigIntToBytes, encryptBlock, keyBytesToHex } from "./crypto"
import { FALLBACK_GAS } from "./fees"
import type { UserKeyStore } from "./keyStore"
import type { BubbleProxyClient } from "./proxy"
import {
  buildShareLink,
  parseConfidentialTransferFromReceipt,
  parseShareTxParam,
  ShareError,
} from "./sharing"

// ---------------------------------------------------------------------------
// Chain mocks: the viem public client SodaClient reads through, and GoodWallet's sendTx.
// ---------------------------------------------------------------------------

const { publicClient, sendTx } = vi.hoisted(() => ({
  publicClient: {
    getTransactionReceipt: vi.fn(),
    getBlock: vi.fn(),
    readContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
  },
  sendTx: vi.fn(),
}))

vi.mock("@/chain/provider/EVM/viemClients", () => ({
  getViemClient: () => publicClient,
}))

vi.mock("@/ethers-utils", () => ({
  estimateGasLimit: vi.fn(async () => null),
  estimateTypeAndFees: vi.fn(async () => ({})),
  getEthersProvider: vi.fn(() => ({ getTransactionCount: async () => 0 })),
  sendTx,
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const G$ = CELO_BUBBLE.tokens[0]
const USDC = CELO_BUBBLE.tokens[1]
const SENDER = getAddress("0x1111111111111111111111111111111111111111")
const RECIPIENT = getAddress("0x2222222222222222222222222222222222222222")
const VIEWER = getAddress("0x3333333333333333333333333333333333333333")
const ZERO = getAddress("0x0000000000000000000000000000000000000000")
const TX_HASH: Hash = `0x${"ab".repeat(32)}`
const PERMIT_HASH: Hash = `0x${"cd".repeat(32)}`
const HANDLE: Hex = pad(toHex(123456789n), { size: 32 })
const MINT_HANDLE: Hex = pad(toHex(42n), { size: 32 })

const transferLog = (
  address: Address,
  from: Address,
  to: Address,
  amount: Hex,
) => ({
  address,
  topics: encodeEventTopics({
    abi: CONFIDENTIAL_TOKEN_ABI,
    eventName: "ConfidentialTransfer",
    args: { from, to, amount },
  }) as [Hex, ...Hex[]],
  data: "0x" as Hex,
  blockNumber: 100n,
  blockHash: `0x${"00".repeat(32)}` as Hash,
  logIndex: 0,
  transactionHash: TX_HASH,
  transactionIndex: 0,
  removed: false,
})

const receiptWith = (logs: ReturnType<typeof transferLog>[]) => ({
  transactionHash: TX_HASH,
  blockNumber: 100n,
  status: "success" as const,
  logs,
})

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("parseConfidentialTransferFromReceipt", () => {
  it("extracts the transfer and its encrypted handle", () => {
    const parsed = parseConfidentialTransferFromReceipt(
      receiptWith([transferLog(G$.confidential, SENDER, RECIPIENT, HANDLE)]),
      CELO_BUBBLE,
    )
    expect(parsed).toEqual({
      txHash: TX_HASH,
      blockNumber: 100n,
      token: G$,
      from: SENDER,
      to: RECIPIENT,
      handle: HANDLE,
      handleBigInt: 123456789n,
    })
  })

  it("prefers the transfer over the mint an auto-shield emits", () => {
    const parsed = parseConfidentialTransferFromReceipt(
      receiptWith([
        transferLog(USDC.confidential, ZERO, SENDER, MINT_HANDLE),
        transferLog(USDC.confidential, SENDER, RECIPIENT, HANDLE),
      ]),
      CELO_BUBBLE,
    )
    expect(parsed?.token).toBe(USDC)
    expect(parsed?.handle).toBe(HANDLE)
    expect(parsed?.to).toBe(RECIPIENT)
  })

  it("ignores ConfidentialTransfer events from unknown contracts", () => {
    const unknown = getAddress("0x9999999999999999999999999999999999999999")
    expect(
      parseConfidentialTransferFromReceipt(
        receiptWith([transferLog(unknown, SENDER, RECIPIENT, HANDLE)]),
        CELO_BUBBLE,
      ),
    ).toBeUndefined()
  })

  it("returns undefined for a receipt without confidential transfers", () => {
    expect(
      parseConfidentialTransferFromReceipt(receiptWith([]), CELO_BUBBLE),
    ).toBeUndefined()
  })
})

describe("share links", () => {
  it("builds a ?shareTx= link on the given page", () => {
    expect(
      buildShareLink("https://wallet.example", "/en", TX_HASH.toUpperCase()),
    ).toBe(`https://wallet.example/en?shareTx=${TX_HASH}`)
  })

  it("rejects an invalid hash", () => {
    expect(() =>
      buildShareLink("https://wallet.example", "/en", "0x12"),
    ).toThrow(ShareError)
  })

  it("parses the hash back from a query string", () => {
    const link = buildShareLink("https://wallet.example", "/da", TX_HASH)
    expect(parseShareTxParam(new URL(link).search)).toBe(TX_HASH)
    expect(parseShareTxParam(`shareTx=${TX_HASH}&x=1`)).toBe(TX_HASH)
    expect(
      parseShareTxParam(new URLSearchParams({ shareTx: ` ${TX_HASH} ` })),
    ).toBe(TX_HASH)
  })

  it.each([
    "",
    "?foo=bar",
    "?shareTx=0x1234",
    `?shareTx=${TX_HASH}00`,
    `?shareTx=${"zz".repeat(33)}`,
  ])("ignores %j", (search) => {
    expect(parseShareTxParam(search)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// SodaClient sharing flow
// ---------------------------------------------------------------------------

const AES_KEY = new Uint8Array(16).map((_, i) => i + 1)

const memoryKeyStore = (): UserKeyStore => {
  const keys = new Map<string, string>()
  const id = (chainId: number, address: string) =>
    `${chainId}:${address.toLowerCase()}`
  return {
    get: (chainId, address) => keys.get(id(chainId, address)) ?? null,
    set: (chainId, address, key) => {
      keys.set(id(chainId, address), key)
    },
    remove: (chainId, address) => {
      keys.delete(id(chainId, address))
    },
  }
}

/** What the proxy returns for a handle: the amount encrypted under the viewer's AES key. */
const encryptedOutput = async (value: bigint) => {
  const { ciphertext, r } = await encryptBlock(
    AES_KEY,
    bigIntToBytes(value, 16),
  )
  const output = new Uint8Array(32)
  output.set(ciphertext, 0)
  output.set(r, 16)
  return output
}

const makeClient = (
  account: Address,
  { unlocked = true }: { unlocked?: boolean } = {},
) => {
  const keyStore = memoryKeyStore()
  if (unlocked) {
    keyStore.set(CELO_BUBBLE.chainId, account, keyBytesToHex(AES_KEY))
  }
  const proxy: BubbleProxyClient = {
    onboard: vi.fn(),
    encryptToUser: vi.fn(async () =>
      encryptedOutput(1_500_000_000_000_000_000n),
    ),
  }
  const signer = { address: account } as unknown as ConstructorParameters<
    typeof SodaClient
  >[0]["signer"]
  return {
    client: new SodaClient({ signer, network: CELO_BUBBLE, proxy, keyStore }),
    proxy,
  }
}

/** `isPermitted` answers from this set of `handle:account` pairs. */
let permitted: Set<string>
const permit = (handle: bigint, account: Address) =>
  permitted.add(`${handle}:${account.toLowerCase()}`)

beforeEach(() => {
  vi.clearAllMocks()
  permitted = new Set()
  permit(123456789n, SENDER)
  permit(123456789n, RECIPIENT)
  publicClient.getTransactionReceipt.mockResolvedValue(
    receiptWith([transferLog(G$.confidential, SENDER, RECIPIENT, HANDLE)]),
  )
  publicClient.getBlock.mockResolvedValue({ timestamp: 1_700_000_000n })
  publicClient.readContract.mockImplementation(
    async ({
      address,
      functionName,
      args,
    }: {
      address: Address
      functionName: string
      args: [bigint, Address]
    }) => {
      expect(address).toBe(CELO_BUBBLE.gcAcl)
      expect(functionName).toBe("isPermitted")
      return permitted.has(`${args[0]}:${args[1].toLowerCase()}`)
    },
  )
  publicClient.waitForTransactionReceipt.mockResolvedValue({
    status: "success",
    logs: [],
    transactionHash: PERMIT_HASH,
  })
  sendTx.mockResolvedValue({
    hash: PERMIT_HASH,
    trxMinedPromise: Promise.resolve(),
  })
})

describe("SodaClient.inspectConfidentialTransfer", () => {
  it("returns the transfer with its block timestamp", async () => {
    const { client } = makeClient(SENDER)
    await expect(client.inspectConfidentialTransfer(TX_HASH)).resolves.toEqual(
      expect.objectContaining({
        txHash: TX_HASH,
        token: G$,
        from: SENDER,
        to: RECIPIENT,
        handle: HANDLE,
        handleBigInt: 123456789n,
        timestamp: 1_700_000_000,
      }),
    )
    expect(publicClient.getBlock).toHaveBeenCalledWith({ blockNumber: 100n })
  })

  it("explains a hash that is not a private transfer", async () => {
    publicClient.getTransactionReceipt.mockResolvedValue(receiptWith([]))
    const { client } = makeClient(SENDER)
    await expect(
      client.inspectConfidentialTransfer(TX_HASH),
    ).rejects.toMatchObject({ code: "notConfidentialTransfer" })
  })

  it("explains an unknown transaction", async () => {
    publicClient.getTransactionReceipt.mockRejectedValue(
      new TransactionReceiptNotFoundError({ hash: TX_HASH }),
    )
    const { client } = makeClient(SENDER)
    await expect(
      client.inspectConfidentialTransfer(TX_HASH),
    ).rejects.toMatchObject({ code: "txNotFound" })
  })

  it("rejects a malformed hash without touching the network", async () => {
    const { client } = makeClient(SENDER)
    await expect(
      client.inspectConfidentialTransfer("0x1234" as Hash),
    ).rejects.toMatchObject({ code: "invalidHash" })
    expect(publicClient.getTransactionReceipt).not.toHaveBeenCalled()
  })
})

describe("SodaClient.shareTransaction", () => {
  it("sends GCACL.permit(handle, viewer) and waits for it", async () => {
    const { client } = makeClient(SENDER)
    const result = await client.shareTransaction(TX_HASH, VIEWER.toLowerCase())

    expect(result).toMatchObject({
      txHash: TX_HASH,
      viewer: VIEWER,
      permitTxHash: PERMIT_HASH,
      alreadyPermitted: false,
      handleBigInt: 123456789n,
    })
    expect(sendTx).toHaveBeenCalledTimes(1)
    const [, gasLimit, tx] = sendTx.mock.calls[0] as [
      unknown,
      bigint,
      { to: Address; data: Hex; chainId: number },
    ]
    expect(gasLimit).toBe(FALLBACK_GAS.permit)
    expect(tx.to).toBe(CELO_BUBBLE.gcAcl)
    expect(tx.chainId).toBe(CELO_BUBBLE.chainId)
    expect(tx.data).toBe(
      encodeFunctionData({
        abi: GCACL_ABI,
        functionName: "permit",
        args: [123456789n, VIEWER],
      }),
    )
    expect(publicClient.waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ hash: PERMIT_HASH }),
    )
  })

  it("skips the permit when the viewer already has access", async () => {
    permit(123456789n, VIEWER)
    const { client } = makeClient(SENDER)
    const result = await client.shareTransaction(TX_HASH, VIEWER)
    expect(result).toMatchObject({ viewer: VIEWER, alreadyPermitted: true })
    expect(result.permitTxHash).toBeUndefined()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("refuses to share a transfer this wallet cannot read", async () => {
    const outsider = getAddress("0x4444444444444444444444444444444444444444")
    const { client } = makeClient(outsider)
    await expect(
      client.shareTransaction(TX_HASH, VIEWER),
    ).rejects.toMatchObject({ code: "notAllowedToShare" })
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("rejects an invalid viewer address", async () => {
    const { client } = makeClient(SENDER)
    await expect(
      client.shareTransaction(TX_HASH, "0xnope"),
    ).rejects.toMatchObject({ code: "invalidViewer" })
    expect(publicClient.getTransactionReceipt).not.toHaveBeenCalled()
  })
})

describe("SodaClient.verifySharedTransaction", () => {
  it("decrypts the amount when the viewer is permitted and unlocked", async () => {
    permit(123456789n, VIEWER)
    const { client, proxy } = makeClient(VIEWER)
    const result = await client.verifySharedTransaction(TX_HASH)

    expect(result).toMatchObject({
      permitted: true,
      needsUnlock: false,
      viewer: VIEWER,
      from: SENDER,
      to: RECIPIENT,
      timestamp: 1_700_000_000,
      amountUnits: 1_500_000_000_000_000_000n,
      formattedAmount: "1.5",
    })
    expect(proxy.encryptToUser).toHaveBeenCalledWith({
      handle: 123456789n,
      chainId: CELO_BUBBLE.chainId,
      owner: VIEWER,
    })
  })

  it("asks to unlock when permitted but the key is not loaded", async () => {
    permit(123456789n, VIEWER)
    const { client, proxy } = makeClient(VIEWER, { unlocked: false })
    const result = await client.verifySharedTransaction(TX_HASH)
    expect(result).toMatchObject({
      permitted: true,
      needsUnlock: true,
      viewer: VIEWER,
    })
    expect("amountUnits" in result).toBe(false)
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("reports not permitted without decrypting", async () => {
    const { client, proxy } = makeClient(VIEWER)
    const result = await client.verifySharedTransaction(TX_HASH)
    expect(result).toMatchObject({ permitted: false, viewer: VIEWER })
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })
})
