import {
  type Address,
  bytesToHex,
  concatBytes,
  concatHex,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  type Hash,
  type Hex,
  keccak256,
  type Log,
  pad,
  TransactionNotFoundError,
  toHex,
} from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  publicClient: {
    readContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    sendRawTransaction: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionCount: vi.fn(),
    getContractEvents: vi.fn(),
    simulateContract: vi.fn(),
  },
  getViemClient: vi.fn(),
  estimateGasLimit: vi.fn(),
  estimateTypeAndFees: vi.fn(),
  sendTx: vi.fn(),
  ethersProvider: { getTransactionCount: vi.fn() },
}))

// Exercise the client with Bubble privacy enabled (the flag is off in CI); see flags.test.ts for the flag itself.
vi.mock("./flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))

vi.mock("@/chain/provider/EVM/viemClients", () => ({
  getViemClient: mocks.getViemClient,
}))
vi.mock("@/ethers-utils", () => ({
  estimateGasLimit: mocks.estimateGasLimit,
  estimateTypeAndFees: mocks.estimateTypeAndFees,
  getEthersProvider: () => mocks.ethersProvider,
  sendTx: mocks.sendTx,
}))

import type { EVMSigner } from "@/login/types"

import { CONFIDENTIAL_TOKEN_ABI, ERC20_ABI } from "./abi"
import {
  BubbleKeyClearedError,
  BubbleLockedError,
  type BubbleStep,
  ConfidentialTransferMismatchError,
  FALLBACK_GAS,
  getSodaClient,
  NothingSentError,
  type PrivateSendPhase,
  SodaClient,
  TransactionReplacedError,
  type UnwrapRequestInfo,
} from "./client"
import { CELO_BUBBLE } from "./config"
import {
  bigIntToBytes,
  decryptOutput,
  encryptUint256,
  hexToKeyBytes,
  keyBytesToHex,
  randomBytes,
  xorBytes,
} from "./crypto"
import { BroadcastOutcomeUnknownError } from "./errors"
import { TYPICAL_GAS } from "./fees"
import {
  clearBubbleKeys,
  createSessionKeyStore,
  type UserKeyStore,
} from "./keyStore"
import type { BubbleProxyClient } from "./proxy"

const ALL_ABI = [...CONFIDENTIAL_TOKEN_ABI, ...ERC20_ABI]
const TOKEN = CELO_BUBBLE.tokens[0] // cG$ / G$
const ACCOUNT = getAddress("0xabcdef0000000000000000000000000000000001")
const RECIPIENT = getAddress("0x2222222222222222222222222222222222222222")
const AES_KEY_HEX = "000102030405060708090a0b0c0d0e0f"
const AES_KEY = hexToKeyBytes(AES_KEY_HEX)
const BALANCE_HANDLE = 0xba1an
const TRANSFER_HANDLE = 0x7a5fn
const REQUEST_ID = pad("0x1234", { size: 32 })
const RECEIPT_BLOCK = 1_000n

const packOutput = async (value: bigint) => {
  const { ciphertextHigh, ciphertextLow } = await encryptUint256(value, AES_KEY)
  return concatBytes([
    bigIntToBytes(ciphertextHigh, 32),
    bigIntToBytes(ciphertextLow, 32),
  ])
}

// --- Fakes -------------------------------------------------------------------

const makeKeyStore = (): UserKeyStore & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  const k = (c: number, a: string) => `${c}:${a.toLowerCase()}`
  return {
    data,
    get: (c, a) => data.get(k(c, a)) ?? null,
    set: (c, a, v) => void data.set(k(c, a), v),
    remove: (c, a) => void data.delete(k(c, a)),
  }
}

type Chain = {
  publicBalance: bigint
  allowance: bigint
  balanceHandle: bigint
  /** handle -> plaintext (confidential units) the proxy can decrypt. */
  plaintexts: Map<bigint, bigint>
  /** logs returned in each receipt, by tx kind. */
  receiptLogs: Record<string, Log[]>
  receiptStatus: Record<string, "success" | "reverted">
  /** tx hash -> function name sent. */
  sent: {
    hash: Hex
    to: Address
    functionName: string
    args: readonly unknown[]
    gasLimit: bigint
  }[]
}

let chain: Chain
let keyStore: ReturnType<typeof makeKeyStore>
let proxy: {
  onboard: ReturnType<typeof vi.fn>
  encryptToUser: ReturnType<typeof vi.fn>
}
let signer: EVMSigner & { signMessage: ReturnType<typeof vi.fn> }

const makeLog = (
  eventName: "ConfidentialTransfer" | "UnwrapRequested",
  args: Record<string, unknown>,
  address: Address = TOKEN.confidential,
): Log => {
  const topics = encodeEventTopics({
    abi: CONFIDENTIAL_TOKEN_ABI,
    eventName,
    args: args as never,
  })
  const data =
    eventName === "UnwrapRequested"
      ? encodeAbiParameters([{ type: "bytes32" }], [args.amount as Hex])
      : "0x"
  return {
    address,
    topics,
    data,
    blockNumber: RECEIPT_BLOCK,
    blockHash: pad("0x01", { size: 32 }),
    logIndex: 0,
    transactionHash: pad("0x02", { size: 32 }),
    transactionIndex: 0,
    removed: false,
  } as unknown as Log
}

const transferLog = (
  handle: bigint,
  overrides: { from?: Address; to?: Address; address?: Address } = {},
) =>
  makeLog(
    "ConfidentialTransfer",
    {
      from: overrides.from ?? ACCOUNT,
      to: overrides.to ?? RECIPIENT,
      amount: pad(toHex(handle), { size: 32 }),
    },
    overrides.address,
  )

const requestedLog = (address: Address = TOKEN.confidential) =>
  makeLog(
    "UnwrapRequested",
    {
      receiver: ACCOUNT,
      unwrapRequestId: REQUEST_ID,
      amount: pad("0x99", { size: 32 }),
    },
    address,
  )

/**
 * Lets real async work (WebCrypto) run while fake timers are installed. Bounded by real elapsed time, not a turn
 * count, so a busy machine (the full suite in parallel) cannot make it give up early; setImmediate and
 * performance.now are never faked here.
 */
const flushUntil = async (condition: () => boolean, timeoutMs = 10_000) => {
  const deadline = performance.now() + timeoutMs
  while (!condition() && performance.now() < deadline) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(condition()).toBe(true)
}
const pollingStarted = () =>
  mocks.publicClient.getContractEvents.mock.calls.length > 0

const sentKinds = () => chain.sent.map((s) => s.functionName)

beforeEach(() => {
  chain = {
    publicBalance: 0n,
    allowance: 0n,
    balanceHandle: BALANCE_HANDLE,
    plaintexts: new Map(),
    receiptLogs: {},
    receiptStatus: {},
    sent: [],
  }
  keyStore = makeKeyStore()

  const pc = mocks.publicClient
  mocks.getViemClient.mockReset().mockReturnValue(pc)
  pc.readContract
    .mockReset()
    .mockImplementation(async ({ functionName, args, address }) => {
      switch (functionName) {
        case "balanceOf":
          expect(address).toBe(TOKEN.underlying)
          expect(args).toEqual([ACCOUNT])
          return chain.publicBalance
        case "allowance":
          expect(address).toBe(TOKEN.underlying)
          expect(args).toEqual([ACCOUNT, TOKEN.confidential])
          return chain.allowance
        case "confidentialBalanceOf":
          expect(address).toBe(TOKEN.confidential)
          expect(args).toEqual([ACCOUNT])
          return pad(toHex(chain.balanceHandle), { size: 32 })
        default:
          throw new Error(`unexpected read ${functionName}`)
      }
    })
  pc.waitForTransactionReceipt
    .mockReset()
    .mockImplementation(async ({ hash }) => {
      const tx = chain.sent.find((s) => s.hash === hash)
      const kind = tx?.functionName ?? "unknown"
      return {
        status: chain.receiptStatus[kind] ?? "success",
        logs: chain.receiptLogs[kind] ?? [],
        blockNumber: RECEIPT_BLOCK,
        transactionHash: hash,
        from: ACCOUNT.toLowerCase(),
        to: tx?.to ?? null,
      }
    })
  pc.getTransaction.mockReset().mockResolvedValue({ nonce: 5 })
  pc.sendRawTransaction.mockReset()
  pc.getTransactionCount.mockReset().mockResolvedValue(6)
  mocks.ethersProvider.getTransactionCount.mockReset().mockResolvedValue(6)
  pc.getContractEvents.mockReset().mockResolvedValue([])
  pc.simulateContract.mockReset().mockResolvedValue({})

  mocks.estimateGasLimit.mockReset().mockResolvedValue(100_000n)
  mocks.estimateTypeAndFees.mockReset().mockResolvedValue({ type: 2 })
  mocks.sendTx
    .mockReset()
    .mockImplementation(async (_signer, gasLimit, req) => {
      const { functionName, args } = decodeFunctionData({
        abi: ALL_ABI,
        data: req.data,
      })
      const hash = pad(toHex(chain.sent.length + 1), { size: 32 })
      chain.sent.push({
        hash,
        to: req.to,
        functionName,
        args: args ?? [],
        gasLimit,
      })
      return { hash, trxMinedPromise: Promise.resolve() }
    })

  proxy = {
    onboard: vi.fn(),
    encryptToUser: vi.fn(async ({ handle }: { handle: bigint }) => {
      const value = chain.plaintexts.get(handle)
      if (value === undefined) throw new Error(`unknown handle ${handle}`)
      return packOutput(value)
    }),
  }

  signer = {
    address: ACCOUNT.toLowerCase(),
    signMessage: vi.fn(async () => bytesToHex(new Uint8Array(65).fill(0xab))),
    signTransaction: vi.fn(),
    signTypedData: vi.fn(),
  } as unknown as typeof signer
})

const makeClient = (onboarded = true) => {
  if (onboarded) keyStore.set(42220, ACCOUNT, AES_KEY_HEX)
  return new SodaClient({
    signer,
    proxy: proxy as unknown as BubbleProxyClient,
    keyStore,
  })
}

const setPrivate = (value: bigint) =>
  chain.plaintexts.set(BALANCE_HANDLE, value)

const REPLACEMENT_HASH = pad("0xdead", { size: 32 }) as Hash

/**
 * The next receipt wait resolves the way viem does when another transaction with the same sender and nonce was
 * mined: `onReplaced` fires and the receipt is the replacement's (a success, under another hash). By default it
 * carries what a second private send to the same recipient would: a matching ConfidentialTransfer event.
 */
const replaceNextReceipt = (
  reason: "replaced" | "repriced" | "cancelled",
  logs: Log[] = [transferLog(TRANSFER_HANDLE)],
) =>
  mocks.publicClient.waitForTransactionReceipt.mockImplementationOnce(
    async ({ onReplaced }) => {
      onReplaced?.({ reason })
      return {
        status: "success",
        logs,
        blockNumber: RECEIPT_BLOCK,
        transactionHash: REPLACEMENT_HASH,
        from: ACCOUNT.toLowerCase(),
        to: TOKEN.confidential.toLowerCase(),
      }
    },
  )

/** A plan step the node could not simulate: fallback gas limit, typical expected gas. */
const fallbackStep = (kind: "approve" | "wrap" | "confidentialTransfer") => ({
  kind,
  gas: FALLBACK_GAS[kind],
  expectedGas: TYPICAL_GAS[kind],
})

// --- Tests -------------------------------------------------------------------

describe("construction / getSodaClient", () => {
  it("checksums the signer address and defaults to Celo", () => {
    const client = makeClient()
    expect(client.account).toBe(ACCOUNT)
    expect(client.network).toBe(CELO_BUBBLE)
    void client.publicClient
    expect(mocks.getViemClient).toHaveBeenCalledWith(42220)
  })

  it("rejects chains without Bubble", () => {
    expect(() => getSodaClient(signer, 1)).toThrow(/not available on chain 1/)
    expect(() => getSodaClient(signer, 122)).toThrow(/chain 122/)
  })

  it("caches one client per signer + chain", () => {
    const a = getSodaClient(signer)
    expect(getSodaClient(signer, 42220)).toBe(a)
    const other = { ...signer } as EVMSigner
    expect(getSodaClient(other)).not.toBe(a)
  })

  it("builds explorer links", () => {
    expect(makeClient().explorerTxUrl("0xabc" as Hex)).toBe(
      "https://celoscan.io/tx/0xabc",
    )
  })
})

describe("onboarding", () => {
  const fakeProxyOnboard = (aesKey: Uint8Array) =>
    proxy.onboard.mockImplementation(async ({ rsaPublicKeySpki }) => {
      const publicKey = await crypto.subtle.importKey(
        "spki",
        rsaPublicKeySpki.slice().buffer,
        { name: "RSA-OAEP", hash: "SHA-256" },
        false,
        ["encrypt"],
      )
      const share0 = randomBytes(16)
      const share1 = xorBytes(aesKey, share0)
      const enc = async (s: Uint8Array) =>
        new Uint8Array(
          await crypto.subtle.encrypt(
            { name: "RSA-OAEP" },
            publicKey,
            s.slice().buffer,
          ),
        )
      return concatBytes([await enc(share0), await enc(share1)])
    })

  it("signs spki||address, calls the proxy and stores the reconstructed key", async () => {
    const aesKey = randomBytes(16)
    fakeProxyOnboard(aesKey)
    const client = makeClient(false)
    expect(client.isOnboarded()).toBe(false)
    const steps: BubbleStep[] = []

    await client.ensureOnboarded((s) => steps.push(s))

    expect(signer.signMessage).toHaveBeenCalledTimes(1)
    const message = signer.signMessage.mock.calls[0][0] as Uint8Array
    expect(message).toBeInstanceOf(Uint8Array)
    expect(bytesToHex(message.slice(-20))).toBe(ACCOUNT.toLowerCase())

    const input = proxy.onboard.mock.calls[0][0]
    expect(input.chainId).toBe(42220)
    expect(input.address).toBe(ACCOUNT)
    expect(bytesToHex(message.slice(0, -20))).toBe(
      bytesToHex(input.rsaPublicKeySpki),
    )
    expect(input.signature).toEqual(new Uint8Array(65).fill(0xab))

    expect(client.isOnboarded()).toBe(true)
    expect(keyStore.get(42220, ACCOUNT)).toBe(keyBytesToHex(aesKey))
    expect(steps).toEqual([
      { key: "prepareKey" },
      { key: "signOnboarding" },
      { key: "requestKey" },
    ])

    // Idempotent: a second call does nothing.
    await client.ensureOnboarded()
    expect(signer.signMessage).toHaveBeenCalledTimes(1)
    expect(proxy.onboard).toHaveBeenCalledTimes(1)
  }, 30_000)

  it("does not store a key when the user rejects the signature", async () => {
    signer.signMessage.mockRejectedValueOnce(new Error("user rejected"))
    const client = makeClient(false)
    await expect(client.ensureOnboarded()).rejects.toThrow("user rejected")
    expect(proxy.onboard).not.toHaveBeenCalled()
    expect(client.isOnboarded()).toBe(false)
  }, 30_000)

  it("does not store a key when the proxy fails", async () => {
    proxy.onboard.mockRejectedValueOnce(new Error("proxy down"))
    const client = makeClient(false)
    await expect(client.ensureOnboarded()).rejects.toThrow("proxy down")
    expect(client.isOnboarded()).toBe(false)
  }, 30_000)

  describe("keys cleared while unlocking (logout / lock)", () => {
    /** Runs `clear` once the proxy has answered, i.e. right before the client would store the key. */
    const clearAfterProxyAnswers = (clear: () => void) => {
      fakeProxyOnboard(randomBytes(16))
      const answer = proxy.onboard.getMockImplementation() as (
        input: unknown,
      ) => Promise<Uint8Array>
      proxy.onboard.mockImplementation(async (input: unknown) => {
        const shares = await answer(input)
        clear()
        return shares
      })
    }

    it("throws instead of storing the key when the session keys are cleared mid-unlock", async () => {
      const store = createSessionKeyStore("client-test-env")
      const client = new SodaClient({
        signer,
        proxy: proxy as unknown as BubbleProxyClient,
        keyStore: store,
      })
      // What logout does (storage.ts): nothing is stored yet, so it has nothing to remove.
      clearAfterProxyAnswers(clearBubbleKeys)

      const error = await client.ensureOnboarded().catch((e) => e)
      expect(error).toBeInstanceOf(BubbleKeyClearedError)
      expect(error.message).toBe(
        "Unlock cancelled: your private balance keys were cleared.",
      )
      // The key is not put back after the clear, and the call did not resolve as if unlocked.
      expect(store.get(42220, ACCOUNT)).toBeNull()
      expect(client.isOnboarded()).toBe(false)
    }, 30_000)

    it("throws when forgetKey runs mid-unlock, with an injected key store too", async () => {
      const client = makeClient(false)
      clearAfterProxyAnswers(() => client.forgetKey())
      await expect(client.ensureOnboarded()).rejects.toBeInstanceOf(
        BubbleKeyClearedError,
      )
      expect(keyStore.data.size).toBe(0)
      expect(client.isOnboarded()).toBe(false)
    }, 30_000)

    it("does not send the signature to the proxy when the keys were cleared while signing", async () => {
      const client = makeClient(false)
      signer.signMessage.mockImplementationOnce(async () => {
        client.forgetKey()
        return bytesToHex(new Uint8Array(65).fill(0xab))
      })
      await expect(client.ensureOnboarded()).rejects.toBeInstanceOf(
        BubbleKeyClearedError,
      )
      expect(proxy.onboard).not.toHaveBeenCalled()
      expect(client.isOnboarded()).toBe(false)
    }, 30_000)

    it("a clear before the unlock starts does not block it", async () => {
      const aesKey = randomBytes(16)
      fakeProxyOnboard(aesKey)
      const client = makeClient(false)
      client.forgetKey()
      clearBubbleKeys()
      await client.ensureOnboarded()
      expect(keyStore.get(42220, ACCOUNT)).toBe(keyBytesToHex(aesKey))
    }, 30_000)
  })

  it("forgetKey removes the key", () => {
    const client = makeClient()
    expect(client.isOnboarded()).toBe(true)
    client.forgetKey()
    expect(client.isOnboarded()).toBe(false)
  })
})

describe("reads", () => {
  it("readBalances returns public and decrypted private balances", async () => {
    chain.publicBalance = 7n
    setPrivate(42n)
    const client = makeClient()
    await expect(client.readBalances(TOKEN)).resolves.toEqual({
      publicBalance: 7n,
      privateBalance: 42n,
    })
    expect(proxy.encryptToUser).toHaveBeenCalledWith({
      handle: BALANCE_HANDLE,
      chainId: 42220,
      owner: ACCOUNT,
    })
  })

  it("returns null private balance when not onboarded, without calling the proxy", async () => {
    chain.publicBalance = 7n
    const client = makeClient(false)
    await expect(client.readBalances(TOKEN)).resolves.toEqual({
      publicBalance: 7n,
      privateBalance: null,
    })
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("treats the zero handle (never shielded) as 0 without the proxy", async () => {
    chain.balanceHandle = 0n
    const client = makeClient()
    await expect(client.readPrivateBalance(TOKEN)).resolves.toBe(0n)
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("rejects when the key is cleared during the balance read, instead of answering a zero balance", async () => {
    chain.balanceHandle = 0n
    const client = makeClient()
    const read = mocks.publicClient.readContract.getMockImplementation()
    mocks.publicClient.readContract.mockImplementation(async (call) => {
      if (call.functionName === "confidentialBalanceOf") client.forgetKey()
      return read?.(call)
    })
    await expect(client.readPrivateBalance(TOKEN)).rejects.toMatchObject({
      name: "BubbleLockedError",
    })
    // The shortcut itself stays: a zero amount handle in a transfer event must read as "moved zero" even when locked.
    await expect(client.decryptHandle(0n)).resolves.toBe(0n)
  })

  it("decryptHandle requires a key", async () => {
    const error = await makeClient(false)
      .decryptHandle(5n)
      .catch((e) => e)
    expect(error).toBeInstanceOf(BubbleLockedError)
    expect(error.message).toBe("Unlock your private balance first.")
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("readPrivateBalance throws when the key is cleared mid-read, instead of answering null or 0", async () => {
    setPrivate(42n)
    const client = makeClient()
    mocks.publicClient.readContract.mockImplementationOnce(async () => {
      client.forgetKey()
      return pad(toHex(BALANCE_HANDLE), { size: 32 })
    })
    await expect(client.readPrivateBalance(TOKEN)).rejects.toBeInstanceOf(
      BubbleLockedError,
    )
  })

  it("propagates a failed private read instead of reporting a balance", async () => {
    // No plaintext registered for the handle: the proxy fake rejects.
    await expect(makeClient().readPrivateBalance(TOKEN)).rejects.toThrow(
      /unknown handle/,
    )
  })

  it("readAllowance targets the wrapper as spender", async () => {
    chain.allowance = 99n
    await expect(makeClient().readAllowance(TOKEN)).resolves.toBe(99n)
  })
})

describe("planPrivateSend", () => {
  it("private balance covers the amount: one confidentialTransfer step with an estimated gas", async () => {
    chain.publicBalance = 0n
    setPrivate(100n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 60n)

    expect(plan).toMatchObject({
      amount: 60n,
      publicBalance: 0n,
      privateBalance: 100n,
      deficit: 0n,
      needsApproval: false,
      insufficient: false,
    })
    expect(plan.steps).toEqual([
      { kind: "confidentialTransfer", gas: 120_000n, expectedGas: 100_000n },
    ])
    expect(plan.totalGas).toBe(120_000n)
    expect(plan.expectedGas).toBe(100_000n)

    // The estimate used a real confidentialTransfer to the recipient.
    const [from, req] = mocks.estimateGasLimit.mock.calls[0]
    expect(from).toBe(ACCOUNT)
    expect(req.to).toBe(TOKEN.confidential)
    const decoded = decodeFunctionData({
      abi: CONFIDENTIAL_TOKEN_ABI,
      data: req.data,
    })
    expect(decoded.functionName).toBe("confidentialTransfer")
    expect(decoded.args?.[0]).toBe(RECIPIENT)
    expect(chain.sent).toHaveLength(0)
  })

  it("exact private balance needs no shield", async () => {
    setPrivate(60n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 60n)
    expect(plan.deficit).toBe(0n)
    expect(plan.steps.map((s) => s.kind)).toEqual(["confidentialTransfer"])
  })

  it("auto-shields the deficit with approve + wrap when allowance is short", async () => {
    chain.publicBalance = 100n
    chain.allowance = 10n
    setPrivate(30n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 50n)

    expect(plan.deficit).toBe(20n)
    expect(plan.needsApproval).toBe(true)
    expect(plan.insufficient).toBe(false)
    expect(plan.steps).toEqual([
      { kind: "approve", gas: 120_000n, expectedGas: 100_000n },
      fallbackStep("wrap"),
      // Simulated for the fee preview, but broadcast with the fallback limit until the shield is mined.
      {
        kind: "confidentialTransfer",
        gas: FALLBACK_GAS.confidentialTransfer,
        expectedGas: 100_000n,
      },
    ])
    expect(plan.totalGas).toBe(
      120_000n + FALLBACK_GAS.wrap + FALLBACK_GAS.confidentialTransfer,
    )
    expect(plan.expectedGas).toBe(100_000n + TYPICAL_GAS.wrap + 100_000n)

    // The approve was simulated for exactly the deficit (the wrap cannot be before it is mined), then the transfer.
    expect(mocks.estimateGasLimit).toHaveBeenCalledTimes(2)
    const req = mocks.estimateGasLimit.mock.calls[0][1]
    expect(req.to).toBe(TOKEN.underlying)
    expect(decodeFunctionData({ abi: ERC20_ABI, data: req.data })).toEqual({
      functionName: "approve",
      args: [TOKEN.confidential, 20n],
    })
  })

  it("auto-shields without approval when the allowance covers the deficit", async () => {
    chain.publicBalance = 100n
    chain.allowance = 20n
    setPrivate(30n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 50n)
    expect(plan.needsApproval).toBe(false)
    expect(plan.steps).toEqual([
      { kind: "wrap", gas: 120_000n, expectedGas: 100_000n },
      {
        kind: "confidentialTransfer",
        gas: FALLBACK_GAS.confidentialTransfer,
        expectedGas: 100_000n,
      },
    ])
    const req = mocks.estimateGasLimit.mock.calls[0][1]
    expect(
      decodeFunctionData({ abi: CONFIDENTIAL_TOKEN_ABI, data: req.data }),
    ).toEqual({
      functionName: "wrap",
      args: [ACCOUNT, 20n],
    })
  })

  it("falls back to FALLBACK_GAS when estimation fails", async () => {
    chain.publicBalance = 100n
    setPrivate(0n)
    mocks.estimateGasLimit.mockResolvedValue(null)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 50n)
    expect(plan.steps).toEqual([
      fallbackStep("approve"),
      fallbackStep("wrap"),
      fallbackStep("confidentialTransfer"),
    ])
    expect(plan.expectedGas).toBe(
      TYPICAL_GAS.approve + TYPICAL_GAS.wrap + TYPICAL_GAS.confidentialTransfer,
    )
  })

  it("flags total insufficient (public + private < amount) so the UI can reject it pre-flight", async () => {
    chain.publicBalance = 10n
    setPrivate(30n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 41n)
    expect(plan.insufficient).toBe(true)
    expect(plan.deficit).toBe(11n)
    expect(chain.sent).toHaveLength(0)

    const exact = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 40n)
    expect(exact.insufficient).toBe(false)
  })

  it("treats a not-onboarded account as having no private balance", async () => {
    chain.publicBalance = 100n
    const plan = await makeClient(false).planPrivateSend(TOKEN, RECIPIENT, 50n)
    // Unknown, not zero: the plan reports `null` and previews a full shield; sendConfidential re-reads after unlock.
    expect(plan.privateBalance).toBeNull()
    expect(plan.deficit).toBe(50n)
    expect(plan.needsApproval).toBe(true)
    // Without the user key there is no encrypted input to simulate the transfer with.
    expect(plan.steps.at(-1)).toEqual(fallbackStep("confidentialTransfer"))
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("zero amount: no shield, no transfer simulation, not insufficient", async () => {
    setPrivate(0n)
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 0n)
    expect(plan.deficit).toBe(0n)
    expect(plan.insufficient).toBe(false)
    expect(plan.steps).toEqual([fallbackStep("confidentialTransfer")])
    expect(mocks.estimateGasLimit).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    "",
    "not-an-address",
    "0x1234",
  ])("invalid recipient %j uses fallback gas and does not simulate", async (recipient) => {
    setPrivate(100n)
    const plan = await makeClient().planPrivateSend(TOKEN, recipient, 10n)
    expect(plan.steps).toEqual([fallbackStep("confidentialTransfer")])
    expect(mocks.estimateGasLimit).not.toHaveBeenCalled()
  })

  it("a throwing transfer estimate falls back instead of failing the plan", async () => {
    setPrivate(100n)
    mocks.estimateGasLimit.mockRejectedValue(new Error("execution reverted"))
    const plan = await makeClient().planPrivateSend(TOKEN, RECIPIENT, 10n)
    expect(plan.steps).toEqual([fallbackStep("confidentialTransfer")])
  })
})

describe("shield", () => {
  it("approves only when allowance < amount, then wraps", async () => {
    chain.publicBalance = 100n
    chain.allowance = 0n
    const steps: BubbleStep[] = []
    const hash = await makeClient().shield(TOKEN, 40n, (s) => steps.push(s))

    expect(sentKinds()).toEqual(["approve", "wrap"])
    expect(chain.sent[0]).toMatchObject({
      to: TOKEN.underlying,
      args: [TOKEN.confidential, 40n],
    })
    expect(chain.sent[1]).toMatchObject({
      to: TOKEN.confidential,
      args: [ACCOUNT, 40n],
    })
    expect(hash).toBe(chain.sent[1].hash)
    expect(steps).toEqual([
      { key: "approve", symbol: "G$" },
      { key: "confirmApproval" },
      { key: "shield", symbol: "G$" },
      { key: "confirmShield" },
    ])
    // Waited for the approval receipt before sending the wrap.
    expect(mocks.publicClient.waitForTransactionReceipt).toHaveBeenCalledTimes(
      2,
    )
    // sendTx received gas with headroom and the fee options.
    expect(mocks.sendTx.mock.calls[0][1]).toBe(120_000n)
    expect(mocks.sendTx.mock.calls[0][2]).toMatchObject({
      chainId: 42220,
      value: 0n,
    })
    expect(mocks.sendTx.mock.calls[0][3]).toEqual({ type: 2 })
    // Signed by the wallet's signer (through the wrapper that records the signed bytes, see "broadcast recovery").
    expect(mocks.sendTx.mock.calls[0][0].address).toBe(signer.address)
  })

  it.each([
    40n,
    1000n,
  ])("skips approval when allowance (%s) >= amount", async (allowance) => {
    chain.publicBalance = 100n
    chain.allowance = allowance
    await makeClient().shield(TOKEN, 40n)
    expect(sentKinds()).toEqual(["wrap"])
  })

  it("uses fallback gas when estimation is not possible", async () => {
    chain.publicBalance = 100n
    mocks.estimateGasLimit.mockResolvedValue(null)
    await makeClient().shield(TOKEN, 40n)
    expect(chain.sent.map((s) => s.gasLimit)).toEqual([
      FALLBACK_GAS.approve,
      FALLBACK_GAS.wrap,
    ])
  })

  it("rejects zero / negative amounts and insufficient public balance without sending", async () => {
    chain.publicBalance = 10n
    const client = makeClient()
    await expect(client.shield(TOKEN, 0n)).rejects.toThrow("above zero")
    await expect(client.shield(TOKEN, -1n)).rejects.toThrow("above zero")
    await expect(client.shield(TOKEN, 11n)).rejects.toThrow(
      "Not enough public G$ to shield.",
    )
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it("throws when the approval reverts and does not wrap", async () => {
    chain.publicBalance = 100n
    chain.receiptStatus.approve = "reverted"
    await expect(makeClient().shield(TOKEN, 40n)).rejects.toThrow(
      /failed on chain/,
    )
    expect(sentKinds()).toEqual(["approve"])
  })
})

describe("sendConfidential", () => {
  const decodeTransferInput = async () => {
    const tx = chain.sent.find((s) => s.functionName === "confidentialTransfer")
    if (!tx) throw new Error("no confidentialTransfer was sent")
    const [to, amount, data] = tx.args as [Address, Hex, Hex]
    expect(amount).toBe(keccak256(data))
    const [decoded] = decodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "userAddress", type: "address" },
            {
              name: "ciphertext",
              type: "tuple",
              components: [
                { name: "ciphertextHigh", type: "uint256" },
                { name: "ciphertextLow", type: "uint256" },
              ],
            },
          ],
        },
      ],
      data,
    )
    const output = concatBytes([
      bigIntToBytes(decoded.ciphertext.ciphertextHigh, 32),
      bigIntToBytes(decoded.ciphertext.ciphertextLow, 32),
    ])
    return {
      to,
      owner: decoded.userAddress,
      value: await decryptOutput(output, AES_KEY),
    }
  }

  it("private balance covers: a single confidentialTransfer with the encrypted amount", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]

    const result = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT.toLowerCase(),
      60n,
    )

    expect(sentKinds()).toEqual(["confidentialTransfer"])
    expect(result.shieldedAmount).toBe(0n)
    expect(result.hash).toBe(chain.sent[0].hash)
    expect(chain.sent[0].to).toBe(TOKEN.confidential)
    await expect(decodeTransferInput()).resolves.toEqual({
      to: RECIPIENT,
      owner: ACCOUNT,
      value: 60n,
    })
    const mined = await result.trxMinedPromise
    expect(mined.sentAmount).toBe(60n)
  })

  it("auto-shields the deficit (approve + wrap) before the transfer", async () => {
    chain.publicBalance = 100n
    chain.allowance = 0n
    setPrivate(30n)
    chain.plaintexts.set(TRANSFER_HANDLE, 50n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    const steps: BubbleStep[] = []

    const result = await makeClient().sendConfidential(TOKEN, RECIPIENT, 50n, {
      onStep: (s) => steps.push(s),
    })

    expect(sentKinds()).toEqual(["approve", "wrap", "confidentialTransfer"])
    expect(chain.sent[0].args).toEqual([TOKEN.confidential, 20n])
    expect(chain.sent[1].args).toEqual([ACCOUNT, 20n])
    expect(result.shieldedAmount).toBe(20n)
    expect((await decodeTransferInput()).value).toBe(50n)
    expect(steps).toEqual([
      { key: "approve", symbol: "G$" },
      { key: "confirmApproval" },
      { key: "shield", symbol: "G$" },
      { key: "confirmShield" },
      { key: "encryptAmount" },
      { key: "sendTransfer" },
    ])
    await expect(result.trxMinedPromise).resolves.toMatchObject({
      sentAmount: 50n,
    })
  })

  it("auto-shield skips approval when allowance covers the deficit", async () => {
    chain.publicBalance = 100n
    chain.allowance = 20n
    setPrivate(30n)
    chain.plaintexts.set(TRANSFER_HANDLE, 50n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    await makeClient().sendConfidential(TOKEN, RECIPIENT, 50n)
    expect(sentKinds()).toEqual(["wrap", "confidentialTransfer"])
  })

  it("rejects when public + private does not cover the amount, before any transaction", async () => {
    chain.publicBalance = 10n
    setPrivate(30n)
    await expect(
      makeClient().sendConfidential(TOKEN, RECIPIENT, 50n),
    ).rejects.toThrow("Not enough public G$ to shield.")
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it("rejects with BubbleLockedError, before any transaction, when the key is cleared during the balance read", async () => {
    chain.publicBalance = 100n
    chain.balanceHandle = 0n
    const client = makeClient()
    const read = mocks.publicClient.readContract.getMockImplementation()
    mocks.publicClient.readContract.mockImplementation(async (call) => {
      if (call.functionName === "confidentialBalanceOf") client.forgetKey()
      return read?.(call)
    })
    await expect(
      client.sendConfidential(TOKEN, RECIPIENT, 60n),
    ).rejects.toMatchObject({ name: "BubbleLockedError" })
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it("rejects a shortfall when autoShield is off", async () => {
    chain.publicBalance = 100n
    setPrivate(30n)
    await expect(
      makeClient().sendConfidential(TOKEN, RECIPIENT, 50n, {
        autoShield: false,
      }),
    ).rejects.toThrow("Your private G$ balance does not cover this amount.")
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it.each([
    "",
    "0x123",
    "bob.eth",
    "0xZZ22222222222222222222222222222222222222",
  ])("validates the recipient %j before onboarding or sending", async (recipient) => {
    const client = makeClient(false)
    await expect(client.sendConfidential(TOKEN, recipient, 1n)).rejects.toThrow(
      "Enter a valid recipient address.",
    )
    expect(signer.signMessage).not.toHaveBeenCalled()
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it.each([0n, -5n])("rejects amount %s", async (amount) => {
    await expect(
      makeClient().sendConfidential(TOKEN, RECIPIENT, amount),
    ).rejects.toThrow("Enter an amount above zero.")
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  it("detects a silent zero transfer (event amount decrypts to 0)", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 0n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    const { trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
    )
    await expect(trxMinedPromise).rejects.toThrow(
      "Nothing was sent: your private balance does not cover this amount.",
    )
  })

  it("detects a silent zero transfer (zero handle in the event)", async () => {
    setPrivate(100n)
    chain.receiptLogs.confidentialTransfer = [transferLog(0n)]
    const { trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
    )
    await expect(trxMinedPromise).rejects.toThrow(/Nothing was sent/)
  })

  it("ignores ConfidentialTransfer events from other contracts / parties", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    const other = getAddress("0x3333333333333333333333333333333333333333")
    chain.receiptLogs.confidentialTransfer = [
      transferLog(TRANSFER_HANDLE, {
        address: CELO_BUBBLE.tokens[1].confidential,
      }),
      transferLog(TRANSFER_HANDLE, { from: other }),
      transferLog(TRANSFER_HANDLE, { to: other }),
    ]
    const { trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
    )
    await expect(trxMinedPromise).rejects.toThrow("its event was not found")
  })

  it("rejects the mined promise when the transfer reverts", async () => {
    setPrivate(100n)
    chain.receiptStatus.confidentialTransfer = "reverted"
    const { trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
    )
    await expect(trxMinedPromise).rejects.toThrow(/failed on chain/)
  })

  it("reports the phases of a verified transfer, ending in done + verified", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    const phases: PrivateSendPhase[] = []
    const { hash, trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
      { onPhase: (phase) => phases.push(phase) },
    )
    await expect(trxMinedPromise).resolves.toMatchObject({
      status: "moved",
      sentAmount: 60n,
      hash,
    })
    expect(phases).toEqual([
      { kind: "confidentialTransfer", status: "signing" },
      { kind: "confidentialTransfer", status: "confirming", hash },
      { kind: "confidentialTransfer", status: "verifying", hash },
      {
        kind: "confidentialTransfer",
        status: "done",
        hash,
        fee: undefined,
        verified: true,
      },
    ])
  })

  it("resolves as unverified (not as a verified amount) when the read-back fails", async () => {
    setPrivate(100n)
    // The transfer handle has no plaintext: the proxy fake rejects the read-back.
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const phases: PrivateSendPhase[] = []
    const { trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
      { onPhase: (phase) => phases.push(phase) },
    )
    await expect(trxMinedPromise).resolves.toMatchObject({
      status: "unverified",
      sentAmount: null,
    })
    expect(phases.at(-1)).toMatchObject({ status: "done", verified: false })
    warn.mockRestore()
  })

  it("rejects the mined promise when another transaction replaced the transfer, despite its green receipt", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    replaceNextReceipt("replaced")
    const phases: PrivateSendPhase[] = []
    const { hash, trxMinedPromise } = await makeClient().sendConfidential(
      TOKEN,
      RECIPIENT,
      60n,
      { onPhase: (phase) => phases.push(phase) },
    )
    const error = await trxMinedPromise.catch((e) => e)
    expect(error).toBeInstanceOf(TransactionReplacedError)
    expect(error).toMatchObject({ hash, replacementHash: REPLACEMENT_HASH })
    expect(phases.map((phase) => phase.status)).toEqual([
      "signing",
      "confirming",
    ])
  })

  describe("locked / unknown private balance", () => {
    it("throws before any transaction when the key is cleared right after unlocking, instead of shielding the full amount", async () => {
      // Enough public funds for the auto-shield a `null ?? 0n` balance would trigger.
      chain.publicBalance = 100n
      chain.allowance = 100n
      setPrivate(100n)
      const client = makeClient()
      // The key is there for ensureOnboarded and gone (logout) by the time the balance is read.
      vi.spyOn(keyStore, "get")
        .mockReturnValueOnce(AES_KEY_HEX)
        .mockReturnValue(null)

      const error = await client
        .sendConfidential(TOKEN, RECIPIENT, 60n)
        .catch((e) => e)
      expect(error).toBeInstanceOf(BubbleLockedError)
      expect(error.message).toBe("Unlock your private balance first.")
      expect(mocks.sendTx).not.toHaveBeenCalled()
      expect(proxy.encryptToUser).not.toHaveBeenCalled()
    })

    it("propagates a failed balance read instead of treating it as zero and shielding", async () => {
      chain.publicBalance = 100n
      chain.allowance = 100n
      // No plaintext for the balance handle: the decrypt fails.
      await expect(
        makeClient().sendConfidential(TOKEN, RECIPIENT, 60n),
      ).rejects.toThrow(/unknown handle/)
      expect(mocks.sendTx).not.toHaveBeenCalled()
    })

    it("a real zero private balance still auto-shields the whole amount", async () => {
      chain.publicBalance = 100n
      chain.allowance = 100n
      setPrivate(0n)
      chain.plaintexts.set(TRANSFER_HANDLE, 60n)
      chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
      const result = await makeClient().sendConfidential(TOKEN, RECIPIENT, 60n)
      expect(result.shieldedAmount).toBe(60n)
      expect(sentKinds()).toEqual(["wrap", "confidentialTransfer"])
    })

    it("throws when the key is cleared during the auto-shield, without sending the transfer", async () => {
      chain.publicBalance = 100n
      chain.allowance = 100n
      setPrivate(30n)
      const client = makeClient()
      mocks.sendTx.mockImplementationOnce(async () => {
        client.forgetKey()
        const hash = pad("0x77", { size: 32 })
        chain.sent.push({
          hash,
          to: TOKEN.confidential,
          functionName: "wrap",
          args: [],
          gasLimit: 0n,
        })
        return { hash, trxMinedPromise: Promise.resolve() }
      })
      await expect(
        client.sendConfidential(TOKEN, RECIPIENT, 50n),
      ).rejects.toBeInstanceOf(BubbleLockedError)
      expect(sentKinds()).toEqual(["wrap"])
    })
  })
})

describe("confirmConfidentialTransfer (resume / Retry of a broadcast transfer)", () => {
  const TRANSFER_HASH = pad("0xfeed", { size: 32 }) as Hash

  /** The next receipt wait answers for a confidential transfer this account broadcast earlier. */
  const minedTransfer = (
    overrides: Record<string, unknown> = {},
    replaced?: "replaced" | "repriced" | "cancelled",
  ) =>
    mocks.publicClient.waitForTransactionReceipt.mockImplementationOnce(
      async ({ hash, onReplaced }) => {
        if (replaced) onReplaced?.({ reason: replaced })
        return {
          status: "success",
          logs: [transferLog(TRANSFER_HANDLE)],
          blockNumber: RECEIPT_BLOCK,
          transactionHash: replaced ? REPLACEMENT_HASH : hash,
          from: ACCOUNT.toLowerCase(),
          to: TOKEN.confidential.toLowerCase(),
          gasUsed: 50_000n,
          effectiveGasPrice: 2n,
          ...overrides,
        }
      },
    )

  it("moved: verifies the amount without signing or broadcasting anything", async () => {
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    minedTransfer()
    const phases: PrivateSendPhase[] = []
    const result = await makeClient().confirmConfidentialTransfer(
      TOKEN,
      RECIPIENT.toLowerCase(),
      TRANSFER_HASH,
      (phase) => phases.push(phase),
    )
    expect(result).toMatchObject({
      status: "moved",
      sentAmount: 60n,
      hash: TRANSFER_HASH,
      fee: 100_000n,
    })
    expect(mocks.publicClient.waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ hash: TRANSFER_HASH }),
    )
    expect(phases).toEqual([
      {
        kind: "confidentialTransfer",
        status: "verifying",
        hash: TRANSFER_HASH,
      },
      {
        kind: "confidentialTransfer",
        status: "done",
        hash: TRANSFER_HASH,
        fee: 100_000n,
        verified: true,
      },
    ])
    expect(mocks.sendTx).not.toHaveBeenCalled()
    expect(signer.signTransaction).not.toHaveBeenCalled()
    expect(signer.signMessage).not.toHaveBeenCalled()
  })

  it("zero-move: a Retry cannot turn a transfer that moved nothing into a success", async () => {
    chain.plaintexts.set(TRANSFER_HANDLE, 0n)
    minedTransfer()
    const phases: PrivateSendPhase[] = []
    await expect(
      makeClient().confirmConfidentialTransfer(
        TOKEN,
        RECIPIENT,
        TRANSFER_HASH,
        (phase) => phases.push(phase),
      ),
    ).rejects.toBeInstanceOf(NothingSentError)
    expect(phases.map((phase) => phase.status)).toEqual(["verifying"])
  })

  it("replaced: rejects even though the replacement is a green transfer to the same recipient", async () => {
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    minedTransfer({}, "replaced")
    const error = await makeClient()
      .confirmConfidentialTransfer(TOKEN, RECIPIENT, TRANSFER_HASH)
      .catch((e) => e)
    expect(error).toBeInstanceOf(TransactionReplacedError)
    expect(error).toMatchObject({
      hash: TRANSFER_HASH,
      replacementHash: REPLACEMENT_HASH,
      reason: "replaced",
    })
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("repriced: confirms the mined copy under its own hash", async () => {
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    minedTransfer({}, "repriced")
    await expect(
      makeClient().confirmConfidentialTransfer(TOKEN, RECIPIENT, TRANSFER_HASH),
    ).resolves.toMatchObject({
      status: "moved",
      sentAmount: 60n,
      hash: REPLACEMENT_HASH,
    })
  })

  it("unverified: confirmed, but the amount cannot be read back right now", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    minedTransfer()
    proxy.encryptToUser.mockRejectedValueOnce(new Error("proxy down"))
    await expect(
      makeClient().confirmConfidentialTransfer(TOKEN, RECIPIENT, TRANSFER_HASH),
    ).resolves.toMatchObject({ status: "unverified", sentAmount: null })
    warn.mockRestore()
  })

  it("unverified: confirmed while the account is locked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    minedTransfer()
    await expect(
      makeClient(false).confirmConfidentialTransfer(
        TOKEN,
        RECIPIENT,
        TRANSFER_HASH,
      ),
    ).resolves.toMatchObject({ status: "unverified", sentAmount: null })
    expect(warn.mock.calls[0][1]).toBeInstanceOf(BubbleLockedError)
    warn.mockRestore()
  })

  it.each([
    ["another account's transaction", { from: RECIPIENT }, "sender"],
    ["a transaction to another contract", { to: TOKEN.underlying }, "contract"],
    [
      "a transfer to someone else",
      { logs: [transferLog(TRANSFER_HANDLE, { to: ACCOUNT })] },
      "eventMissing",
    ],
  ])("rejects %s", async (_name, overrides, reason) => {
    minedTransfer(overrides)
    const error = await makeClient()
      .confirmConfidentialTransfer(TOKEN, RECIPIENT, TRANSFER_HASH)
      .catch((e) => e)
    expect(error).toBeInstanceOf(ConfidentialTransferMismatchError)
    expect(error.reason).toBe(reason)
    expect(proxy.encryptToUser).not.toHaveBeenCalled()
  })

  it("rejects a reverted transfer", async () => {
    minedTransfer({ status: "reverted", logs: [] })
    await expect(
      makeClient().confirmConfidentialTransfer(TOKEN, RECIPIENT, TRANSFER_HASH),
    ).rejects.toThrow(/failed on chain/)
  })

  it("validates the recipient before waiting", async () => {
    await expect(
      makeClient().confirmConfidentialTransfer(TOKEN, "bob.eth", TRANSFER_HASH),
    ).rejects.toThrow("Enter a valid recipient address.")
    expect(mocks.publicClient.waitForTransactionReceipt).not.toHaveBeenCalled()
  })
})

describe("replaced transactions in the other steps", () => {
  it("shield rejects when the wrap was replaced, and never reports it done", async () => {
    chain.publicBalance = 100n
    chain.allowance = 100n
    replaceNextReceipt("replaced")
    const phases: PrivateSendPhase[] = []
    const error = await makeClient()
      .shield(TOKEN, 40n, undefined, (phase) => phases.push(phase))
      .catch((e) => e)
    expect(error).toBeInstanceOf(TransactionReplacedError)
    expect(error).toMatchObject({
      hash: chain.sent[0].hash,
      replacementHash: REPLACEMENT_HASH,
    })
    expect(phases.map((phase) => phase.status)).toEqual([
      "signing",
      "confirming",
    ])
  })

  it("shield does not send the wrap when the approval was replaced", async () => {
    chain.publicBalance = 100n
    replaceNextReceipt("cancelled")
    await expect(makeClient().shield(TOKEN, 40n)).rejects.toMatchObject({
      name: "TransactionReplacedError",
      reason: "cancelled",
    })
    expect(sentKinds()).toEqual(["approve"])
  })

  it("shield returns the mined hash of a repriced wrap", async () => {
    chain.publicBalance = 100n
    chain.allowance = 100n
    replaceNextReceipt("repriced")
    const phases: PrivateSendPhase[] = []
    const hash = await makeClient().shield(TOKEN, 40n, undefined, (phase) =>
      phases.push(phase),
    )
    expect(hash).toBe(REPLACEMENT_HASH)
    expect(phases.at(-1)).toMatchObject({
      kind: "wrap",
      status: "done",
      hash: REPLACEMENT_HASH,
    })
    // The nonce catch-up reads the transaction that was actually mined.
    expect(mocks.publicClient.getTransaction).toHaveBeenCalledWith({
      hash: REPLACEMENT_HASH,
    })
  })

  it("claimUnwrapped rejects when the claim was replaced, so it is never reported as claimed", async () => {
    replaceNextReceipt("replaced")
    await expect(
      makeClient().claimUnwrapped(TOKEN, REQUEST_ID),
    ).rejects.toBeInstanceOf(TransactionReplacedError)
  })

  it("unshield rejects when the unwrap request was replaced", async () => {
    replaceNextReceipt("replaced")
    await expect(makeClient().unshield(TOKEN, 25n)).rejects.toBeInstanceOf(
      TransactionReplacedError,
    )
    expect(mocks.publicClient.getContractEvents).not.toHaveBeenCalled()
  })
})

describe("broadcast recovery (never sign a live transaction again)", () => {
  /** ethers leaves "already known" unmapped: UNKNOWN_ERROR with the JSON-RPC error nested. */
  const ALREADY_KNOWN = {
    code: "UNKNOWN_ERROR",
    error: { code: -32000, message: "already known" },
  }
  const signedBytes = (n: number): Hex =>
    concatHex(["0x02f8", toHex(n, { size: 4 })])
  const signTransaction = () => vi.mocked(signer.signTransaction)
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    let signedCount = 0
    signTransaction().mockImplementation(async () => signedBytes(++signedCount))
    warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
    vi.useRealTimers()
  })

  /**
   * The next `sendTx` signs like the real one and then throws `error`. With `live`, the node holds the signed
   * transaction (it is recorded as sent under its real hash, so it gets a receipt).
   */
  const failAfterSigning = (error: unknown, { live = true } = {}) =>
    mocks.sendTx.mockImplementationOnce(async (txSigner, gasLimit, req) => {
      const { functionName, args } = decodeFunctionData({
        abi: ALL_ABI,
        data: req.data,
      })
      const signed = await txSigner.signTransaction({ ...req, gasLimit })
      if (live) {
        chain.sent.push({
          hash: keccak256(signed),
          to: req.to,
          functionName,
          args: args ?? [],
          gasLimit,
        })
      }
      throw error
    })

  const notFound = () =>
    new TransactionNotFoundError({ hash: pad("0x00", { size: 32 }) })

  const readyToShield = () => {
    chain.publicBalance = 100n
    chain.allowance = 100n
  }

  it("'already known' on a confidential transfer: returns the hash of the signed bytes and sends nothing else", async () => {
    setPrivate(100n)
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    failAfterSigning(ALREADY_KNOWN)

    const result = await makeClient().sendConfidential(TOKEN, RECIPIENT, 60n)

    const recovered = keccak256(signedBytes(1))
    expect(result.hash).toBe(recovered)
    // One broadcast, one signature: the transfer is not signed again at the next nonce.
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
    expect(signTransaction()).toHaveBeenCalledTimes(1)
    expect(sentKinds()).toEqual(["confidentialTransfer"])
    // "already known" is conclusive: the node is not even asked.
    expect(mocks.publicClient.getTransaction).not.toHaveBeenCalled()

    // The recovered hash is the one that is awaited and verified.
    await expect(result.trxMinedPromise).resolves.toMatchObject({
      status: "moved",
      sentAmount: 60n,
      hash: recovered,
    })
    expect(mocks.publicClient.waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ hash: recovered }),
    )
  })

  it("'already known' on a shield step: the flow continues with the recovered hash", async () => {
    chain.publicBalance = 100n
    failAfterSigning(ALREADY_KNOWN)
    const hash = await makeClient().shield(TOKEN, 40n)
    // approve recovered from its signed bytes, then the wrap is sent normally.
    expect(sentKinds()).toEqual(["approve", "wrap"])
    expect(chain.sent[0].hash).toBe(keccak256(signedBytes(1)))
    expect(hash).toBe(chain.sent[1].hash)
    expect(mocks.sendTx).toHaveBeenCalledTimes(2)
  })

  it("'already known' raised before anything was signed cannot be recovered and is not retried", async () => {
    readyToShield()
    mocks.sendTx.mockRejectedValueOnce(ALREADY_KNOWN)
    await expect(makeClient().shield(TOKEN, 40n)).rejects.toBe(ALREADY_KNOWN)
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  })

  it("a lost broadcast response: returns the hash when the node knows the transaction", async () => {
    readyToShield()
    failAfterSigning(new TypeError("failed to fetch"))
    const hash = await makeClient().shield(TOKEN, 40n)
    expect(hash).toBe(keccak256(signedBytes(1)))
    expect(mocks.publicClient.getTransaction).toHaveBeenCalledWith({ hash })
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  })

  it("stale nonce, but the signed transaction is live: waits, finds it, and does not sign again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    readyToShield()
    failAfterSigning(new Error("nonce too low"))
    const promise = makeClient().shield(TOKEN, 40n)
    await flushUntil(() => mocks.sendTx.mock.calls.length === 1)
    // Not asked before the retry delay has passed.
    expect(mocks.publicClient.getTransaction).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)

    const hash = await promise
    expect(hash).toBe(keccak256(signedBytes(1)))
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
    expect(signTransaction()).toHaveBeenCalledTimes(1)
  })

  it("stale nonce and the node does not know the transaction: signs afresh, once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    readyToShield()
    failAfterSigning(new Error("nonce too low"), { live: false })
    mocks.publicClient.getTransaction.mockRejectedValueOnce(notFound())
    const promise = makeClient().shield(TOKEN, 40n)
    await flushUntil(() => mocks.sendTx.mock.calls.length === 1)
    await vi.advanceTimersByTimeAsync(5_000)

    const hash = await promise
    expect(mocks.sendTx).toHaveBeenCalledTimes(2)
    expect(sentKinds()).toEqual(["wrap"])
    expect(hash).toBe(chain.sent[0].hash)
    expect(hash).not.toBe(keccak256(signedBytes(1)))
  })

  // Not finding the transaction right after a failed broadcast does not prove the node rejected it.
  const outcomeUnknown = (cause: Error) => ({
    name: "BroadcastOutcomeUnknownError",
    hash: keccak256(signedBytes(1)),
    cause,
    message: cause.message,
  })

  it("a failed broadcast the node does not know is rethrown with its signed hash, not retried", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    readyToShield()
    const error = new Error("failed to fetch")
    failAfterSigning(error, { live: false })
    // Every backoff probe (`BROADCAST_PROBE_DELAYS_MS`) finds nothing.
    mocks.publicClient.getTransaction.mockRejectedValue(notFound())
    const result = expect(
      makeClient().shield(TOKEN, 40n),
    ).rejects.toMatchObject(outcomeUnknown(error))
    await vi.advanceTimersByTimeAsync(5_000)
    await result
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  })

  it("a transaction the node plainly refused is rethrown as is: nothing was sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    readyToShield()
    const error = new Error("insufficient funds for gas * price + value")
    failAfterSigning(error, { live: false })
    mocks.publicClient.getTransaction.mockRejectedValue(notFound())
    const result = expect(makeClient().shield(TOKEN, 40n)).rejects.toBe(error)
    await vi.advanceTimersByTimeAsync(5_000)
    await result
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  })

  it("a failed lookup recovers nothing: the error is rethrown with the signed hash", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    readyToShield()
    const error = new Error("request timed out")
    failAfterSigning(error, { live: false })
    mocks.publicClient.getTransaction.mockRejectedValue(
      new Error("HTTP request failed"),
    )
    const result = expect(
      makeClient().shield(TOKEN, 40n),
    ).rejects.toMatchObject(outcomeUnknown(error))
    await vi.advanceTimersByTimeAsync(5_000)
    await result
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  })

  it("signs through the wallet signer, passing the request through unchanged", async () => {
    readyToShield()
    failAfterSigning(ALREADY_KNOWN)
    await makeClient().shield(TOKEN, 40n)
    expect(signTransaction()).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 42220, to: TOKEN.confidential }),
    )
  })
})

describe("unshield", () => {
  const eventsFor = (finalized: unknown[], parked: unknown[]) =>
    mocks.publicClient.getContractEvents.mockImplementation(
      async ({ eventName, args, fromBlock, address }) => {
        expect(address).toBe(TOKEN.confidential)
        expect(args).toEqual({ unwrapRequestId: REQUEST_ID })
        expect(fromBlock).toBe(RECEIPT_BLOCK)
        return eventName === "UnwrapFinalized" ? finalized : parked
      },
    )

  beforeEach(() => {
    chain.receiptLogs.unwrap = [requestedLog()]
  })

  const PAYOUT_HASH = pad("0xfeed", { size: 32 })

  it("sends unwrap(account, account, amount, data) and returns success with the paid amount", async () => {
    eventsFor(
      [{ args: { cleartextAmount: 25n }, transactionHash: PAYOUT_HASH }],
      [],
    )
    const result = await makeClient().unshield(TOKEN, 25n)

    expect(sentKinds()).toEqual(["unwrap"])
    const [from, to, amount, data] = chain.sent[0].args as [
      Address,
      Address,
      Hex,
      Hex,
    ]
    expect(from).toBe(ACCOUNT)
    expect(to).toBe(ACCOUNT)
    expect(amount).toBe(keccak256(data))
    expect(result).toEqual({
      hash: chain.sent[0].hash,
      status: "success",
      paidAmount: 25n,
      payoutHash: PAYOUT_HASH,
      unwrapRequestId: REQUEST_ID,
    })
  })

  it("has no payout hash when the finalized log carries none", async () => {
    eventsFor([{ args: { cleartextAmount: 25n } }], [])
    const result = await makeClient().unshield(TOKEN, 25n)
    expect(result).toMatchObject({ status: "success", payoutHash: null })
  })

  it("reports the broadcast before the confirmation completes, and does not wait for the nonce", async () => {
    eventsFor([{ args: { cleartextAmount: 25n } }], [])
    let releaseReceipt = () => {}
    const receiptWait = mocks.publicClient.waitForTransactionReceipt
    const realReceipt = receiptWait.getMockImplementation()
    receiptWait.mockImplementationOnce(
      (args) =>
        new Promise((resolve) => {
          releaseReceipt = () => resolve(realReceipt?.(args))
        }),
    )
    const onBroadcast = vi.fn()
    const onRequestSubmitted = vi.fn()
    const promise = makeClient().unshield(TOKEN, 25n, {
      onBroadcast,
      onRequestSubmitted,
    })

    await flushUntil(() => onBroadcast.mock.calls.length > 0)
    expect(onBroadcast).toHaveBeenCalledWith({ hash: chain.sent[0].hash })
    expect(receiptWait).toHaveBeenCalledWith(
      expect.objectContaining({ hash: chain.sent[0].hash }),
    )
    expect(onRequestSubmitted).not.toHaveBeenCalled()

    releaseReceipt()
    await expect(promise).resolves.toMatchObject({ status: "success" })
    expect(onRequestSubmitted).toHaveBeenCalledWith({
      hash: chain.sent[0].hash,
      unwrapRequestId: REQUEST_ID,
    })
    expect(mocks.publicClient.getTransactionCount).not.toHaveBeenCalled()
    expect(mocks.ethersProvider.getTransactionCount).not.toHaveBeenCalled()
  })

  it("UnwrapFinalized with zero cleartext = failed", async () => {
    eventsFor([{ args: { cleartextAmount: 0n } }], [])
    const result = await makeClient().unshield(TOKEN, 25n)
    expect(result.status).toBe("failed")
    expect(result.paidAmount).toBe(0n)
    expect(result.payoutHash).toBeNull()
    expect(result.unwrapRequestId).toBe(REQUEST_ID)
  })

  it("UnwrapParked -> claimUnwrapped -> claimed", async () => {
    eventsFor([], [{ args: { amount: 25n } }])
    const steps: BubbleStep[] = []
    const result = await makeClient().unshield(TOKEN, 25n, (s) => steps.push(s))
    expect(sentKinds()).toEqual(["unwrap", "claimUnwrapped"])
    expect(chain.sent[1].args).toEqual([REQUEST_ID])
    expect(result).toEqual({
      hash: chain.sent[0].hash,
      status: "claimed",
      paidAmount: 25n,
      payoutHash: null,
      claimHash: chain.sent[1].hash,
      unwrapRequestId: REQUEST_ID,
    })
    expect(steps).toEqual([
      { key: "encryptAmount" },
      { key: "unshield", symbol: "G$" },
      { key: "confirmUnshield" },
      { key: "awaitRelease", symbol: "G$" },
      { key: "claim", symbol: "G$" },
      { key: "confirmClaim" },
    ])
  })

  it("UnwrapParked with a failing claim stays parked and keeps the request id", async () => {
    eventsFor([], [{ args: { amount: 25n } }])
    chain.receiptStatus.claimUnwrapped = "reverted"
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const result = await makeClient().unshield(TOKEN, 25n)
    expect(result).toMatchObject({
      status: "parked",
      paidAmount: 25n,
      payoutHash: null,
      unwrapRequestId: REQUEST_ID,
    })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("returns timeout when the receipt has no UnwrapRequested event from this wrapper", async () => {
    chain.receiptLogs.unwrap = [
      requestedLog(CELO_BUBBLE.tokens[1].confidential),
    ]
    const result = await makeClient().unshield(TOKEN, 25n)
    expect(result).toEqual({
      hash: chain.sent[0].hash,
      status: "timeout",
      paidAmount: null,
      payoutHash: null,
    })
    expect(mocks.publicClient.getContractEvents).not.toHaveBeenCalled()
  })

  it("rejects zero amount and a reverted unwrap", async () => {
    const client = makeClient()
    await expect(client.unshield(TOKEN, 0n)).rejects.toThrow("above zero")
    chain.receiptStatus.unwrap = "reverted"
    await expect(client.unshield(TOKEN, 1n)).rejects.toThrow(/failed on chain/)
  })

  it("throws when the key is cleared right after unlocking, without sending", async () => {
    const client = makeClient()
    vi.spyOn(keyStore, "get")
      .mockReturnValueOnce(AES_KEY_HEX)
      .mockReturnValue(null)
    await expect(client.unshield(TOKEN, 25n)).rejects.toBeInstanceOf(
      BubbleLockedError,
    )
    expect(mocks.sendTx).not.toHaveBeenCalled()
  })

  describe("early request report (recovery record)", () => {
    it("reports the hash at broadcast and { hash, unwrapRequestId } before waiting for the payout", async () => {
      const order: string[] = []
      const onBroadcast = vi.fn((_info: { hash: Hash }) => {
        order.push("onBroadcast")
      })
      const onRequestSubmitted = vi.fn((_info: UnwrapRequestInfo) => {
        order.push("onRequestSubmitted")
      })
      const waitForReceipt =
        mocks.publicClient.waitForTransactionReceipt.getMockImplementation()
      mocks.publicClient.waitForTransactionReceipt.mockImplementation(
        async (args) => {
          order.push("receipt")
          return waitForReceipt?.(args)
        },
      )
      // The MPC payout does not arrive until the test releases it.
      let releasePayout = () => {}
      const payout = new Promise<void>((resolve) => {
        releasePayout = resolve
      })
      mocks.publicClient.getContractEvents.mockImplementation(
        async ({ eventName }) => {
          order.push("payoutPoll")
          await payout
          return eventName === "UnwrapFinalized"
            ? [{ args: { cleartextAmount: 25n } }]
            : []
        },
      )

      let settled = false
      const promise = makeClient()
        .unshield(TOKEN, 25n, { onBroadcast, onRequestSubmitted })
        .finally(() => {
          settled = true
        })
      await flushUntil(pollingStarted)

      // Still waiting for the payout, and the caller already has everything it needs to claim it later.
      expect(settled).toBe(false)
      const hash = chain.sent[0].hash
      expect(onBroadcast).toHaveBeenCalledExactlyOnceWith({ hash })
      expect(onRequestSubmitted).toHaveBeenCalledExactlyOnceWith({
        hash,
        unwrapRequestId: REQUEST_ID,
      })
      expect(order.slice(0, 4)).toEqual([
        "onBroadcast",
        "receipt",
        "onRequestSubmitted",
        "payoutPoll",
      ])

      releasePayout()
      await expect(promise).resolves.toMatchObject({
        status: "success",
        hash,
        unwrapRequestId: REQUEST_ID,
      })
      expect(onRequestSubmitted).toHaveBeenCalledTimes(1)
    })

    it("has reported the request by the time a payout ends up parked and unclaimed", async () => {
      eventsFor([], [{ args: { amount: 25n } }])
      chain.receiptStatus.claimUnwrapped = "reverted"
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      const onRequestSubmitted = vi.fn()
      const result = await makeClient().unshield(TOKEN, 25n, {
        onRequestSubmitted,
      })
      expect(result.status).toBe("parked")
      expect(onRequestSubmitted).toHaveBeenCalledExactlyOnceWith({
        hash: chain.sent[0].hash,
        unwrapRequestId: REQUEST_ID,
      })
      warn.mockRestore()
    })

    it("reports the broadcast hash even when the confirmation then fails, and no request", async () => {
      chain.receiptStatus.unwrap = "reverted"
      const onBroadcast = vi.fn()
      const onRequestSubmitted = vi.fn()
      await expect(
        makeClient().unshield(TOKEN, 25n, { onBroadcast, onRequestSubmitted }),
      ).rejects.toThrow(/failed on chain/)
      expect(onBroadcast).toHaveBeenCalledExactlyOnceWith({
        hash: chain.sent[0].hash,
      })
      expect(onRequestSubmitted).not.toHaveBeenCalled()
    })

    it("reports no request when the receipt carries no UnwrapRequested event", async () => {
      chain.receiptLogs.unwrap = []
      const onRequestSubmitted = vi.fn()
      const result = await makeClient().unshield(TOKEN, 25n, {
        onRequestSubmitted,
      })
      expect(result.status).toBe("timeout")
      expect(onRequestSubmitted).not.toHaveBeenCalled()
    })

    it("reports the mined hash when the unwrap was repriced", async () => {
      eventsFor([{ args: { cleartextAmount: 25n } }], [])
      replaceNextReceipt("repriced", [requestedLog()])
      const onBroadcast = vi.fn()
      const onRequestSubmitted = vi.fn()
      const result = await makeClient().unshield(TOKEN, 25n, {
        onBroadcast,
        onRequestSubmitted,
      })
      expect(onBroadcast).toHaveBeenCalledWith({ hash: chain.sent[0].hash })
      expect(onRequestSubmitted).toHaveBeenCalledWith({
        hash: REPLACEMENT_HASH,
        unwrapRequestId: REQUEST_ID,
      })
      expect(result.hash).toBe(REPLACEMENT_HASH)
    })

    it("a throwing callback does not abort the unshield", async () => {
      eventsFor([{ args: { cleartextAmount: 25n } }], [])
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      const result = await makeClient().unshield(TOKEN, 25n, {
        onBroadcast: () => {
          throw new Error("storage full")
        },
        onRequestSubmitted: () => {
          throw new Error("storage full")
        },
      })
      expect(result.status).toBe("success")
      expect(warn).toHaveBeenCalledTimes(2)
      warn.mockRestore()
    })

    it("takes the step reporter from the options object as well", async () => {
      eventsFor([{ args: { cleartextAmount: 25n } }], [])
      const steps: BubbleStep[] = []
      await makeClient().unshield(TOKEN, 25n, {
        onStep: (step) => steps.push(step),
      })
      expect(steps.map((step) => step.key)).toEqual([
        "encryptAmount",
        "unshield",
        "confirmUnshield",
        "awaitRelease",
      ])
    })
  })

  describe("polling", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it("keeps polling through RPC errors and empty results until finalized", async () => {
      let calls = 0
      mocks.publicClient.getContractEvents.mockImplementation(
        async ({ eventName }) => {
          calls++
          if (calls <= 2) throw new Error("block not found")
          if (calls <= 4) return []
          return eventName === "UnwrapFinalized"
            ? [{ args: { cleartextAmount: 9n } }]
            : []
        },
      )
      const promise = makeClient().unshield(TOKEN, 9n)
      await flushUntil(pollingStarted)
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(promise).resolves.toMatchObject({
        status: "success",
        paidAmount: 9n,
      })
      expect(calls).toBe(6)
    }, 30_000)

    it("times out after ~180s and keeps the request id for a later claim", async () => {
      mocks.publicClient.getContractEvents.mockResolvedValue([])
      const promise = makeClient().unshield(TOKEN, 9n)
      let settled = false
      promise.finally(() => {
        settled = true
      })
      await flushUntil(pollingStarted)
      await vi.advanceTimersByTimeAsync(170_000)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(20_000)
      await expect(promise).resolves.toEqual({
        hash: chain.sent[0].hash,
        status: "timeout",
        paidAmount: null,
        payoutHash: null,
        unwrapRequestId: REQUEST_ID,
      })
    }, 30_000)
  })
})

describe("canClaimUnwrapped", () => {
  it("is true when the simulation succeeds", async () => {
    await expect(
      makeClient().canClaimUnwrapped(TOKEN, REQUEST_ID),
    ).resolves.toBe(true)
    expect(mocks.publicClient.simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: TOKEN.confidential,
        functionName: "claimUnwrapped",
        args: [REQUEST_ID],
        account: ACCOUNT,
      }),
    )
  })

  it("is false when the simulation reverts", async () => {
    mocks.publicClient.simulateContract.mockRejectedValue(new Error("revert"))
    await expect(
      makeClient().canClaimUnwrapped(TOKEN, REQUEST_ID),
    ).resolves.toBe(false)
  })
})

describe("nonce catch-up after confirmation", () => {
  it("waits until the RPC nonce passes the mined tx before the next send", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      chain.publicBalance = 100n
      mocks.publicClient.getTransactionCount
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(5)
        .mockResolvedValue(6)
      const promise = makeClient().shield(TOKEN, 1n)
      await vi.advanceTimersByTimeAsync(5_000)
      await promise
      expect(
        mocks.publicClient.getTransactionCount.mock.calls.length,
      ).toBeGreaterThanOrEqual(3)
      expect(sentKinds()).toEqual(["approve", "wrap"])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("broadcast recovery", () => {
  it("re-probes after a non-stale post-signing error and returns the live hash instead of signing again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const signed = "0x02f86c82a4ec0584" as Hex
      vi.mocked(signer.signTransaction).mockResolvedValue(signed)
      // The node accepted the transaction, but the follow-up read timed out.
      mocks.sendTx.mockImplementationOnce(async (txSigner: EVMSigner) => {
        await txSigner.signTransaction({})
        throw new Error("request timed out")
      })
      // A lagging node does not see it on the first probe.
      mocks.publicClient.getTransaction
        .mockRejectedValueOnce(
          Object.assign(new Error("not found"), {
            name: "TransactionNotFoundError",
          }),
        )
        .mockResolvedValue({ nonce: 5 })
      const onBroadcast = vi.fn()

      const promise = makeClient().unshield(TOKEN, 25n, { onBroadcast })
      await flushUntil(
        () => mocks.publicClient.getTransaction.mock.calls.length > 0,
      )
      expect(onBroadcast).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_500)

      await expect(promise).resolves.toMatchObject({ hash: keccak256(signed) })
      expect(onBroadcast).toHaveBeenCalledWith({ hash: keccak256(signed) })
      expect(mocks.publicClient.getTransaction).toHaveBeenCalledTimes(2)
      expect(mocks.sendTx).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  const SIGNED = "0x02f86c82a4ec0584" as Hex
  const failAfterSigning = (error: Error) => {
    vi.mocked(signer.signTransaction).mockResolvedValue(SIGNED)
    mocks.sendTx.mockImplementation(async (txSigner: EVMSigner) => {
      await txSigner.signTransaction({})
      throw error
    })
  }

  it("keeps the signed hash in a BroadcastOutcomeUnknownError when no lookup could find the transaction", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      setPrivate(100n)
      const cause = new Error("failed to fetch")
      failAfterSigning(cause)
      // The same outage fails every lookup: nothing says the node rejected the transaction.
      mocks.publicClient.getTransaction.mockRejectedValue(
        new Error("HTTP request failed"),
      )

      const result = makeClient()
        .sendConfidential(TOKEN, RECIPIENT, 60n)
        .catch((error: unknown) => error)
      await flushUntil(
        () => mocks.publicClient.getTransaction.mock.calls.length > 0,
      )
      await vi.advanceTimersByTimeAsync(4_500)

      const error = await result
      expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError)
      expect(error).toMatchObject({
        hash: keccak256(SIGNED),
        cause,
        message: "failed to fetch",
      })
      expect(mocks.sendTx).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("rethrows a stale-nonce rejection as is: the node refused those bytes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      setPrivate(100n)
      const cause = new Error("nonce too low")
      failAfterSigning(cause)
      mocks.publicClient.getTransaction.mockRejectedValue(
        Object.assign(new Error("not found"), {
          name: "TransactionNotFoundError",
        }),
      )

      const result = makeClient()
        .sendConfidential(TOKEN, RECIPIENT, 60n)
        .catch((error: unknown) => error)
      await flushUntil(() => mocks.sendTx.mock.calls.length > 0)
      await vi.advanceTimersByTimeAsync(4_500)

      expect(await result).toBe(cause)
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  it.each([
    "insufficient funds for gas * price + value",
    "intrinsic gas too low",
    "max fee per gas less than block base fee",
  ])("rethrows a definite node rejection as is, not as an unknown outcome: %s", async (message) => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      setPrivate(100n)
      const cause = new Error(message)
      failAfterSigning(cause)
      mocks.publicClient.getTransaction.mockRejectedValue(
        Object.assign(new Error("not found"), {
          name: "TransactionNotFoundError",
        }),
      )

      const result = makeClient()
        .sendConfidential(TOKEN, RECIPIENT, 60n)
        .catch((error: unknown) => error)
      await flushUntil(() => mocks.sendTx.mock.calls.length > 0)
      await vi.advanceTimersByTimeAsync(4_500)

      expect(await result).toBe(cause)
      expect(mocks.sendTx).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("rethrows an error raised before anything was signed as is", async () => {
    setPrivate(100n)
    const cause = new Error("user rejected the request")
    mocks.sendTx.mockRejectedValue(cause)
    await expect(
      makeClient().sendConfidential(TOKEN, RECIPIENT, 60n),
    ).rejects.toBe(cause)
    expect(mocks.publicClient.getTransaction).not.toHaveBeenCalled()
  })

  it("isTransactionKnown: true when found, false when not found, rejects when the lookup fails", async () => {
    const client = makeClient()
    const hash = keccak256(SIGNED)
    await expect(client.isTransactionKnown(hash)).resolves.toBe(true)
    mocks.publicClient.getTransaction.mockRejectedValueOnce(
      Object.assign(new Error("not found"), {
        name: "TransactionNotFoundError",
      }),
    )
    await expect(client.isTransactionKnown(hash)).resolves.toBe(false)
    mocks.publicClient.getTransaction.mockRejectedValueOnce(
      new Error("HTTP request failed"),
    )
    await expect(client.isTransactionKnown(hash)).rejects.toThrow(
      "HTTP request failed",
    )
  })
})

// --- Signing sendTx: the default fake never asks the signer, these tests need the signed bytes ----------------

const NOT_FOUND = () =>
  Object.assign(new Error("not found"), { name: "TransactionNotFoundError" })

/** Makes the fake `sendTx` sign through the signer it is given (as the real one does) before it broadcasts. */
const signOnSend = () => {
  const broadcast = mocks.sendTx.getMockImplementation()
  if (!broadcast) throw new Error("sendTx has no default implementation")
  let signedCount = 0
  vi.mocked(signer.signTransaction).mockImplementation(async () =>
    toHex(++signedCount, { size: 8 }),
  )
  mocks.sendTx.mockImplementation(async (txSigner: EVMSigner, ...rest) => {
    await txSigner.signTransaction({})
    return broadcast(txSigner, ...rest)
  })
}

describe("ensureBroadcast (the same signed bytes, never a second signature)", () => {
  const SIGNED = "0x02f86c82a4ec0584" as Hex
  const HASH = keccak256(SIGNED)

  /** A client whose transfer was signed and then failed to broadcast with no trace: its outcome is unknown. */
  const clientWithUnknownBroadcast = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    setPrivate(100n)
    vi.mocked(signer.signTransaction).mockResolvedValue(SIGNED)
    mocks.sendTx.mockImplementation(async (txSigner: EVMSigner) => {
      await txSigner.signTransaction({})
      throw new Error("failed to fetch")
    })
    mocks.publicClient.getTransaction.mockRejectedValue(NOT_FOUND())
    const client = makeClient()
    const result = client
      .sendConfidential(TOKEN, RECIPIENT, 60n)
      .catch((error: unknown) => error)
    await flushUntil(
      () => mocks.publicClient.getTransaction.mock.calls.length > 0,
    )
    await vi.advanceTimersByTimeAsync(4_500)
    expect(await result).toMatchObject({
      name: "BroadcastOutcomeUnknownError",
      hash: HASH,
    })
    mocks.publicClient.getTransaction.mockClear()
    return client
  }

  /** Nothing was signed or handed to `sendTx` beyond the one failed attempt. */
  const expectNoNewSignature = () => {
    expect(signer.signTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.sendTx).toHaveBeenCalledTimes(1)
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it("resolves without sending anything when the node knows the transaction", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.getTransaction.mockResolvedValue({ nonce: 5 })

    await expect(client.ensureBroadcast(HASH)).resolves.toBeUndefined()

    expect(mocks.publicClient.sendRawTransaction).not.toHaveBeenCalled()
    expectNoNewSignature()
  })

  it("hands the node the same signed bytes when it does not know the transaction", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.sendRawTransaction.mockResolvedValue(HASH)

    await expect(client.ensureBroadcast(HASH)).resolves.toBeUndefined()

    expect(mocks.publicClient.sendRawTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.publicClient.sendRawTransaction).toHaveBeenCalledWith({
      serializedTransaction: SIGNED,
    })
    expectNoNewSignature()
  })

  it("resolves when the node answers that it already has those bytes", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.sendRawTransaction.mockRejectedValue(
      new Error("already known"),
    )

    await expect(client.ensureBroadcast(HASH)).resolves.toBeUndefined()
    expectNoNewSignature()
  })

  it("resolves when the nonce is used and a node that caught up finds the transaction mined", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.sendRawTransaction.mockRejectedValue(
      new Error("nonce too low"),
    )
    // The pre-check and the first probe are answered by a lagging node.
    mocks.publicClient.getTransaction
      .mockRejectedValueOnce(NOT_FOUND())
      .mockRejectedValueOnce(NOT_FOUND())
      .mockResolvedValue({ nonce: 5 })

    const ensured = client.ensureBroadcast(HASH)
    await flushUntil(
      () => mocks.publicClient.getTransaction.mock.calls.length >= 2,
    )
    await vi.advanceTimersByTimeAsync(1_500)

    await expect(ensured).resolves.toBeUndefined()
    expectNoNewSignature()
  })

  it("stays unknown when the nonce is used and the transaction is not found: mined or replaced cannot be told apart", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.sendRawTransaction.mockRejectedValue(
      Object.assign(new Error("nonce has already been used"), {
        code: "NONCE_EXPIRED",
      }),
    )

    const ensured = client.ensureBroadcast(HASH).catch((e: unknown) => e)
    await flushUntil(
      () => mocks.publicClient.getTransaction.mock.calls.length >= 2,
    )
    await vi.advanceTimersByTimeAsync(4_500)

    const error = await ensured
    expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError)
    expect(error).toMatchObject({ hash: HASH })
    expectNoNewSignature()
  })

  it.each([
    "failed to fetch",
    "replacement transaction underpriced",
    "insufficient funds for gas * price + value",
  ])("rejects with the node's own error when the bytes are not taken: %s", async (message) => {
    const client = await clientWithUnknownBroadcast()
    const cause = new Error(message)
    mocks.publicClient.sendRawTransaction.mockRejectedValue(cause)

    await expect(client.ensureBroadcast(HASH)).rejects.toBe(cause)
    expectNoNewSignature()
  })

  it("rejects when the lookup itself fails: nothing is sent on a guess", async () => {
    const client = await clientWithUnknownBroadcast()
    mocks.publicClient.getTransaction.mockRejectedValue(
      new Error("HTTP request failed"),
    )

    await expect(client.ensureBroadcast(HASH)).rejects.toThrow(
      "HTTP request failed",
    )
    expect(mocks.publicClient.sendRawTransaction).not.toHaveBeenCalled()
  })

  it("stays unknown for a transaction this client did not sign", async () => {
    mocks.publicClient.getTransaction.mockRejectedValue(NOT_FOUND())
    const other = pad("0xdead", { size: 32 })

    const error = await makeClient()
      .ensureBroadcast(other)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError)
    expect(error).toMatchObject({ hash: other })
    expect(mocks.publicClient.sendRawTransaction).not.toHaveBeenCalled()
  })

  it("keeps the bytes of a transaction that was broadcast normally (e.g. dropped while its confirmation timed out)", async () => {
    signOnSend()
    chain.publicBalance = 100n
    chain.allowance = 100n
    const client = makeClient()
    await client.shield(TOKEN, 10n)
    const [wrap] = chain.sent
    mocks.publicClient.getTransaction.mockRejectedValue(NOT_FOUND())
    mocks.publicClient.sendRawTransaction.mockResolvedValue(wrap.hash)

    // The fake chain hands out its own hashes; the client keys the bytes by the hash of what was signed.
    const signedBytes = toHex(1, { size: 8 })
    await client.ensureBroadcast(keccak256(signedBytes))

    expect(mocks.publicClient.sendRawTransaction).toHaveBeenCalledWith({
      serializedTransaction: signedBytes,
    })
    expect(signer.signTransaction).toHaveBeenCalledTimes(1)
  })
})

describe("a stale-nonce error whose lookups all fail", () => {
  it("is an unknown outcome with the signed hash, and nothing is signed again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const SIGNED = "0x02f86c82a4ec0584" as Hex
      setPrivate(100n)
      const cause = new Error("nonce too low")
      vi.mocked(signer.signTransaction).mockResolvedValue(SIGNED)
      mocks.sendTx.mockImplementation(async (txSigner: EVMSigner) => {
        await txSigner.signTransaction({})
        throw cause
      })
      // The node that would say whether it has the transaction cannot be reached.
      mocks.publicClient.getTransaction.mockRejectedValue(
        new Error("HTTP request failed"),
      )

      const result = makeClient()
        .sendConfidential(TOKEN, RECIPIENT, 60n)
        .catch((error: unknown) => error)
      await flushUntil(() => mocks.sendTx.mock.calls.length > 0)
      await vi.advanceTimersByTimeAsync(10_000)

      const error = await result
      expect(error).toBeInstanceOf(BroadcastOutcomeUnknownError)
      expect(error).toMatchObject({ hash: keccak256(SIGNED), cause })
      expect(mocks.sendTx).toHaveBeenCalledTimes(1)
      expect(signer.signTransaction).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe("key cleared mid-send (logout during a private send)", () => {
  const forgetKey = () => keyStore.remove(42220, ACCOUNT)

  it("does not sign the shield once the key is cleared while the approval confirms", async () => {
    signOnSend()
    setPrivate(0n)
    chain.publicBalance = 100n
    const client = makeClient()
    mocks.publicClient.waitForTransactionReceipt.mockImplementationOnce(
      async ({ hash }) => {
        forgetKey()
        return {
          status: "success",
          logs: [],
          blockNumber: RECEIPT_BLOCK,
          transactionHash: hash,
          from: ACCOUNT.toLowerCase(),
          to: TOKEN.underlying,
        }
      },
    )

    await expect(
      client.sendConfidential(TOKEN, RECIPIENT, 60n),
    ).rejects.toMatchObject({ name: "BubbleLockedError" })

    expect(sentKinds()).toEqual(["approve"])
    expect(signer.signTransaction).toHaveBeenCalledTimes(1)
  })

  it("does not sign the approval once the key is cleared after the balance read", async () => {
    signOnSend()
    setPrivate(0n)
    chain.publicBalance = 100n
    const client = makeClient()
    // Cleared while the approval is being prepared (gas estimate), after the balances were read.
    mocks.estimateGasLimit.mockImplementationOnce(async () => {
      forgetKey()
      return 100_000n
    })

    await expect(
      client.sendConfidential(TOKEN, RECIPIENT, 60n),
    ).rejects.toMatchObject({ name: "BubbleLockedError" })

    expect(sentKinds()).toEqual([])
    expect(signer.signTransaction).not.toHaveBeenCalled()
  })

  it("does not sign the transfer once the key is cleared after the amount was encrypted", async () => {
    signOnSend()
    setPrivate(100n)
    const client = makeClient()
    mocks.estimateGasLimit.mockImplementationOnce(async () => {
      forgetKey()
      return 100_000n
    })

    await expect(
      client.sendConfidential(TOKEN, RECIPIENT, 60n),
    ).rejects.toMatchObject({ name: "BubbleLockedError" })

    expect(sentKinds()).toEqual([])
    expect(signer.signTransaction).not.toHaveBeenCalled()
  })

  it("a plain shield needs no key: it still signs for an account that is not unlocked", async () => {
    signOnSend()
    chain.publicBalance = 100n

    await makeClient(false).shield(TOKEN, 10n)

    expect(sentKinds()).toEqual(["approve", "wrap"])
    expect(signer.signTransaction).toHaveBeenCalledTimes(2)
  })
})

describe("writes after a transfer that is still pending", () => {
  it("wait for the transfer to be mined instead of taking its nonce", async () => {
    setPrivate(100n)
    chain.publicBalance = 100n
    chain.allowance = 100n
    chain.plaintexts.set(TRANSFER_HANDLE, 60n)
    chain.receiptLogs.confidentialTransfer = [transferLog(TRANSFER_HANDLE)]
    const receipt = mocks.publicClient.waitForTransactionReceipt
    const confirm = receipt.getMockImplementation()
    if (!confirm) throw new Error("no default receipt")
    let mine = () => {}
    receipt.mockImplementationOnce(async (args) => {
      await new Promise<void>((resolve) => {
        mine = resolve
      })
      return confirm(args)
    })
    const client = makeClient()

    const transfer = await client.sendConfidential(TOKEN, RECIPIENT, 60n)
    const shield = client.shield(TOKEN, 10n)
    // Give the shield every chance to broadcast: it must not, while the transfer is pending.
    for (let turn = 0; turn < 20; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(sentKinds()).toEqual(["confidentialTransfer"])

    mine()
    await shield
    expect(sentKinds()).toEqual(["confidentialTransfer", "wrap"])
    await expect(transfer.trxMinedPromise).resolves.toMatchObject({
      status: "moved",
    })
  })

  it("do not wait for the amount read-back, and go ahead when the transfer's confirmation fails", async () => {
    setPrivate(100n)
    chain.publicBalance = 100n
    chain.allowance = 100n
    chain.receiptStatus.confidentialTransfer = "reverted"
    const client = makeClient()

    const transfer = await client.sendConfidential(TOKEN, RECIPIENT, 60n)
    await expect(transfer.trxMinedPromise).rejects.toThrow()
    await client.shield(TOKEN, 10n)

    expect(sentKinds()).toEqual(["confidentialTransfer", "wrap"])
  })
})
