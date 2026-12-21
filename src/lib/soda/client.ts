/**
 * Bubble ERC-7984 client bound to a GoodWallet EVM signer.
 *
 * - Onboarding signs with `signer.signMessage` (ethers v6, raw bytes => EIP-191 personal_sign, same as soda-sdk).
 * - Every write goes through GoodWallet's own `sendTx` (local signing + broadcast + nonce handling).
 * - Reads use GoodWallet's viem public client for the chain (the configured RPC URL, e.g. NEXT_PUBLIC_CELO_RPC_URL).
 *
 * No React dependency.
 */
import {
  type Address,
  concatBytes,
  encodeFunctionData,
  formatUnits,
  getAddress,
  type Hash,
  type Hex,
  hexToBytes,
  isAddress,
  type PublicClient,
  parseEventLogs,
  type TransactionReceipt,
  TransactionReceiptNotFoundError,
} from "viem"

import { getViemClient } from "@/chain/provider/EVM/viemClients"
import {
  estimateGasLimit,
  estimateTypeAndFees,
  getEthersProvider,
  sendTx,
} from "@/ethers-utils"
import type { EVMSigner } from "@/login/types"

import { CONFIDENTIAL_TOKEN_ABI, ERC20_ABI, GCACL_ABI } from "./abi"
import {
  type BubbleNetwork,
  type BubbleToken,
  CELO_BUBBLE,
  getBubbleNetwork,
  toConfidentialUnits,
  toUnderlyingUnits,
} from "./config"
import {
  buildConfidentialAmountInput,
  decryptOutput,
  generateOnboardingKeyPair,
  hexToKeyBytes,
  keyBytesToHex,
  reconstructUserKey,
} from "./crypto"
import {
  FALLBACK_GAS,
  type GasStep,
  TYPICAL_GAS,
  withGasHeadroom,
} from "./fees"
import { createSessionKeyStore, type UserKeyStore } from "./keyStore"
import { retryOnStaleNonce, waitForNonceAbove } from "./nonce"
import { type BubbleProxyClient, createBubbleProxyClient } from "./proxy"
import {
  type ConfidentialTransferInfo,
  normalizeTxHash,
  parseConfidentialTransferFromReceipt,
  ShareError,
} from "./sharing"

/**
 * Gas limits used when `eth_estimateGas` cannot simulate the call: `wrap` before the approval is mined,
 * `confidentialTransfer` before the shield is mined (or with MPC bookkeeping the node cannot simulate).
 * Defined in ./fees with the rest of the fee math.
 */
export { FALLBACK_GAS }

/** The MPC network sends each unwrap callback once; it can take a couple of minutes. */
const UNWRAP_SETTLEMENT_TIMEOUT_MS = 180_000
const UNWRAP_POLL_INTERVAL_MS = 4_000
const RECEIPT_TIMEOUT_MS = 180_000
/** Celo produces a block every second; poll receipts often so confirmed steps flip to "Done" promptly. */
const RECEIPT_POLL_INTERVAL_MS = 1_500
/**
 * Upper bound on reading back the moved amount after a confirmed transfer. The transfer is already final by then,
 * so a slow Bubble proxy must not keep the UI on "Confirming on the network…".
 */
const TRANSFER_VERIFY_TIMEOUT_MS = 45_000
const ZERO_HANDLE = 0n

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class TimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TimeoutError"
  }
}

const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/** Native units a confirmed transaction paid (`gasUsed × effectiveGasPrice`); undefined if the node omits it. */
const receiptFee = (receipt: TransactionReceipt): bigint | undefined =>
  receipt.effectiveGasPrice !== undefined
    ? receipt.gasUsed * receipt.effectiveGasPrice
    : undefined

/**
 * A progress step of a multi-step operation (onboarding, shield, private send, unshield, claim). A stable `key` plus
 * the token symbol where relevant, never user-facing text: UIs map it to their own translated copy.
 */
export type BubbleStep =
  | {
      key:
        | "prepareKey"
        | "signOnboarding"
        | "requestKey"
        | "confirmApproval"
        | "confirmShield"
        | "encryptAmount"
        | "sendTransfer"
        | "confirmUnshield"
        | "confirmClaim"
    }
  | {
      key: "approve" | "shield" | "unshield" | "awaitRelease" | "claim"
      /** Underlying ERC-20 symbol, e.g. "G$". */
      symbol: string
    }

export type BubbleStepKey = BubbleStep["key"]

export type StepReporter = (step: BubbleStep) => void

export type BubbleBalances = {
  /** Public ERC-20 balance, in underlying units. */
  publicBalance: bigint
  /** Decrypted private balance in underlying units; `null` until the account is onboarded. */
  privateBalance: bigint | null
}

export type PrivateSendStepKind = "approve" | "wrap" | "confidentialTransfer"

/**
 * Structured progress of one on-chain step, for step-by-step UIs: `signing` before the transaction is signed and
 * broadcast, `confirming` once it is broadcast (with its hash), `verifying` once a confidential transfer is
 * confirmed and its encrypted amount is being read back, `done` once it is confirmed (and verified).
 */
export type PrivateSendPhase = {
  kind: PrivateSendStepKind
  status: "signing" | "confirming" | "verifying" | "done"
  hash?: Hash
  /** With `done`: native units the step's transaction paid (`gasUsed × effectiveGasPrice`). */
  fee?: bigint
}

export type PhaseReporter = (phase: PrivateSendPhase) => void

export type PrivateSendPlan = {
  token: BubbleToken
  /** Amount to send, in underlying units. */
  amount: bigint
  publicBalance: bigint
  privateBalance: bigint | null
  /** Public tokens that must be shielded first (0 when the private balance covers the amount). */
  deficit: bigint
  needsApproval: boolean
  /** `amount > publicBalance + privateBalance`: the transfer would silently move zero. */
  insufficient: boolean
  /** Per step: `gas` is the limit it may be broadcast with, `expectedGas` what it should use (see ./fees). */
  steps: (GasStep & { kind: PrivateSendStepKind })[]
  /** Sum of the steps' gas limits (an upper bound, not a fee). */
  totalGas: bigint
  /** Sum of the steps' expected gas: what the fee preview prices. */
  expectedGas: bigint
}

export type UnshieldResult = {
  hash: Hash
  /**
   * `success` paid the underlying; `claimed` was parked and then claimed; `failed` paid nothing (the private
   * balance did not cover it); `parked` awaits a claim; `timeout` did not settle in time.
   */
  status: "success" | "claimed" | "failed" | "parked" | "timeout"
  paidAmount: bigint | null
  claimHash?: Hash
  /** Set whenever the unwrap was requested on chain; needed to claim a `parked` (or late `timeout`) payout. */
  unwrapRequestId?: Hex
}

export type SodaClientOptions = {
  signer: EVMSigner
  network?: BubbleNetwork
  proxy?: BubbleProxyClient
  keyStore?: UserKeyStore
}

const isSameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase()

export type ShareTransactionResult = ConfidentialTransferInfo & {
  viewer: Address
  /** The viewer could already decrypt the amount (e.g. the recipient): no permit was sent. */
  alreadyPermitted: boolean
  /** The `GCACL.permit` transaction, when one was sent. */
  permitTxHash?: Hash
}

export type VerifySharedTransactionResult = ConfidentialTransferInfo & {
  /** The account the permission was checked for (this client's account). */
  viewer: Address
} & (
    | { permitted: false }
    | { permitted: true; needsUnlock: true }
    | {
        permitted: true
        needsUnlock: false
        /** Decrypted amount, in underlying ERC-20 units. */
        amountUnits: bigint
        /** `amountUnits` formatted with the underlying decimals. */
        formattedAmount: string
      }
  )

/** A confirmed confidential transfer moved zero (the private balance did not cover it): sending again is safe. */
export class NothingSentError extends Error {
  constructor() {
    super("Nothing was sent: your private balance does not cover this amount.")
    this.name = "NothingSentError"
  }
}

export class SodaClient {
  readonly account: Address
  readonly network: BubbleNetwork
  readonly #signer: EVMSigner
  readonly #proxy: BubbleProxyClient
  readonly #keyStore: UserKeyStore

  constructor({ signer, network, proxy, keyStore }: SodaClientOptions) {
    this.network = network ?? CELO_BUBBLE
    this.account = getAddress(signer.address)
    this.#signer = signer
    this.#proxy = proxy ?? createBubbleProxyClient(this.network.proxyUrl)
    this.#keyStore =
      keyStore ?? createSessionKeyStore(this.network.keyEnvironment)
  }

  get publicClient(): PublicClient {
    return getViemClient(this.network.chainId)
  }

  // ---------------------------------------------------------------------------
  // Onboarding
  // ---------------------------------------------------------------------------

  isOnboarded(): boolean {
    return this.#keyStore.get(this.network.chainId, this.account) !== null
  }

  /**
   * Gets the account's AES user key from the Bubble proxy: the wallet signs a fresh RSA public key together with the
   * address (one personal_sign), the proxy returns the key as two RSA-encrypted shares, combined locally. The same
   * account always gets the same key from the same proxy, so this is idempotent.
   */
  async ensureOnboarded(onStep?: StepReporter): Promise<void> {
    if (this.isOnboarded()) return
    onStep?.({ key: "prepareKey" })
    const { publicKeySpki, privateKey } = await generateOnboardingKeyPair()
    const message = concatBytes([publicKeySpki, hexToBytes(this.account)])

    onStep?.({ key: "signOnboarding" })
    const signature = await this.#signer.signMessage(message)

    onStep?.({ key: "requestKey" })
    const shares = await this.#proxy.onboard({
      rsaPublicKeySpki: publicKeySpki,
      signature: hexToBytes(signature as Hex),
      chainId: this.network.chainId,
      address: this.account,
    })
    const aesKey = await reconstructUserKey(privateKey, shares)
    this.#keyStore.set(
      this.network.chainId,
      this.account,
      keyBytesToHex(aesKey),
    )
  }

  forgetKey(): void {
    this.#keyStore.remove(this.network.chainId, this.account)
  }

  #requireKey(): Uint8Array {
    const keyHex = this.#keyStore.get(this.network.chainId, this.account)
    if (!keyHex) throw new Error("Unlock your private balance first.")
    return hexToKeyBytes(keyHex)
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  async decryptHandle(handle: bigint): Promise<bigint> {
    if (handle === ZERO_HANDLE) return 0n
    const key = this.#requireKey()
    const output = await this.#proxy.encryptToUser({
      handle,
      chainId: this.network.chainId,
      owner: this.account,
    })
    return decryptOutput(output, key)
  }

  async readPublicBalance(token: BubbleToken): Promise<bigint> {
    return this.publicClient.readContract({
      address: token.underlying,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [this.account],
    })
  }

  /** Decrypted private balance in underlying units, or `null` when not onboarded. */
  async readPrivateBalance(token: BubbleToken): Promise<bigint | null> {
    if (!this.isOnboarded()) return null
    const handle = await this.publicClient.readContract({
      address: token.confidential,
      abi: CONFIDENTIAL_TOKEN_ABI,
      functionName: "confidentialBalanceOf",
      args: [this.account],
    })
    return toUnderlyingUnits(token, await this.decryptHandle(BigInt(handle)))
  }

  async readBalances(token: BubbleToken): Promise<BubbleBalances> {
    const [publicBalance, privateBalance] = await Promise.all([
      this.readPublicBalance(token),
      this.readPrivateBalance(token),
    ])
    return { publicBalance, privateBalance }
  }

  async readAllowance(token: BubbleToken): Promise<bigint> {
    return this.publicClient.readContract({
      address: token.underlying,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [this.account, token.confidential],
    })
  }

  // ---------------------------------------------------------------------------
  // Planning (gas + auto-shield)
  // ---------------------------------------------------------------------------

  /** Raw `eth_estimateGas` (no headroom); null when the node cannot simulate the call. */
  async #estimateRaw(to: Address, data: Hex): Promise<bigint | null> {
    return estimateGasLimit(this.account, {
      chainId: this.network.chainId,
      to,
      data,
      value: 0n,
    })
  }

  /** Gas limit to broadcast with: the estimate plus headroom; null when the node cannot simulate the call. */
  async #estimate(to: Address, data: Hex): Promise<bigint | null> {
    const gas = await this.#estimateRaw(to, data)
    return gas === null ? null : withGasHeadroom(gas)
  }

  /** A plan step from an optional raw estimate: estimate + headroom / raw estimate, else fallback / typical gas. */
  static #step(
    kind: PrivateSendStepKind,
    raw: bigint | null,
  ): PrivateSendPlan["steps"][number] {
    return raw === null
      ? { kind, gas: FALLBACK_GAS[kind], expectedGas: TYPICAL_GAS[kind] }
      : { kind, gas: withGasHeadroom(raw), expectedGas: raw }
  }

  /**
   * What a private send of `amount` (underlying units) to `recipient` takes: the auto-shield deficit, whether an
   * approval is needed, and per-step gas: a gas limit (estimate + headroom, FALLBACK_GAS when the node cannot
   * simulate the step yet) and the gas it is expected to use (the estimate, TYPICAL_GAS otherwise).
   */
  async planPrivateSend(
    token: BubbleToken,
    recipient: string | undefined,
    amount: bigint,
  ): Promise<PrivateSendPlan> {
    const [publicBalance, privateBalance, allowance] = await Promise.all([
      this.readPublicBalance(token),
      this.readPrivateBalance(token),
      this.readAllowance(token),
    ])
    const available = privateBalance ?? 0n
    const deficit = amount > available ? amount - available : 0n
    const needsApproval = deficit > 0n && allowance < deficit
    const insufficient = amount > publicBalance + available

    const steps: PrivateSendPlan["steps"] = []
    if (deficit > 0n) {
      if (needsApproval) {
        const approveGas = await this.#estimateRaw(
          token.underlying,
          encodeFunctionData({
            abi: ERC20_ABI,
            functionName: "approve",
            args: [token.confidential, deficit],
          }),
        )
        steps.push(SodaClient.#step("approve", approveGas))
      }
      // `wrap` only simulates once the allowance is in place.
      const wrapGas = needsApproval
        ? null
        : await this.#estimateRaw(
            token.confidential,
            encodeFunctionData({
              abi: CONFIDENTIAL_TOKEN_ABI,
              functionName: "wrap",
              args: [this.account, deficit],
            }),
          )
      steps.push(SodaClient.#step("wrap", wrapGas))
    }

    // An uncovered confidential transfer moves zero instead of reverting, so it can be simulated for the fee preview
    // even while a shield is still pending (it needs the user key for a real encrypted input).
    let transferGas: bigint | null = null
    if (
      amount > 0n &&
      this.isOnboarded() &&
      recipient &&
      isAddress(recipient)
    ) {
      try {
        const input = await buildConfidentialAmountInput({
          value: toConfidentialUnits(token, amount),
          owner: this.account,
          aesKey: this.#requireKey(),
        })
        transferGas = await this.#estimateRaw(
          token.confidential,
          encodeFunctionData({
            abi: CONFIDENTIAL_TOKEN_ABI,
            functionName: "confidentialTransfer",
            args: [getAddress(recipient), input.amount, input.data],
          }),
        )
      } catch {
        transferGas = null
      }
    }
    const transferStep = SodaClient.#step("confidentialTransfer", transferGas)
    // Simulated before the shield, the estimate prices the preview but is no safe broadcast limit: keep the
    // fallback limit for the balance check (`#send` re-estimates once the shield is mined).
    if (deficit > 0n) transferStep.gas = FALLBACK_GAS.confidentialTransfer
    steps.push(transferStep)

    return {
      token,
      amount,
      publicBalance,
      privateBalance,
      deficit,
      needsApproval,
      insufficient,
      steps,
      totalGas: steps.reduce((total, step) => total + step.gas, 0n),
      expectedGas: steps.reduce((total, step) => total + step.expectedGas, 0n),
    }
  }

  // ---------------------------------------------------------------------------
  // Writes (through GoodWallet's sendTx)
  // ---------------------------------------------------------------------------

  /**
   * Signs and broadcasts `data` to `to` with GoodWallet's signer; returns the hash once broadcast.
   *
   * A load-balanced RPC can answer the nonce read with a node still behind the previous step's block, so the
   * broadcast is retried (signed afresh, see ./nonce) after a stale-nonce error.
   */
  async #send(to: Address, data: Hex, fallbackGas: bigint): Promise<Hash> {
    const chainId = this.network.chainId
    const gasLimit = (await this.#estimate(to, data)) ?? fallbackGas
    const { hash, trxMinedPromise } = await retryOnStaleNonce(
      async () => {
        // Fresh per attempt: `sendTx` scales the fees in place when it decides to replace a pending transaction.
        const broadcastOptions = await estimateTypeAndFees(chainId)
        return sendTx(
          this.#signer,
          gasLimit,
          { chainId, to, data, value: 0n },
          broadcastOptions,
        )
      },
      {
        onRetry: (error, attempt) =>
          console.warn(
            `Bubble: stale nonce on broadcast, retrying (${attempt})`,
            error,
          ),
      },
    )
    // Confirmation is tracked through the viem client below; keep a revert from surfacing as unhandled.
    trxMinedPromise.catch(() => {})
    return hash as Hash
  }

  /**
   * Waits for the receipt and, unless `waitForNonce` is false (last transaction of a flow), for the RPC's nonce to
   * catch up so the next `sendTx` picks a fresh nonce: both the `latest` and `pending` counts, on both the viem client
   * and the ethers provider `sendTx` reads its nonce from (separate connections, possibly different backend nodes).
   */
  async #confirm(
    hash: Hash,
    { waitForNonce = true }: { waitForNonce?: boolean } = {},
  ): Promise<TransactionReceipt> {
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash,
      timeout: RECEIPT_TIMEOUT_MS,
      pollingInterval: RECEIPT_POLL_INTERVAL_MS,
    })
    if (receipt.status !== "success") {
      throw new Error(`The transaction failed on chain (${hash}).`)
    }
    if (!waitForNonce) return receipt
    try {
      const tx = await this.publicClient.getTransaction({ hash })
      const ethersProvider = getEthersProvider(this.network.chainId)
      const caughtUp = await waitForNonceAbove(
        [
          () =>
            this.publicClient.getTransactionCount({
              address: this.account,
              blockTag: "latest",
            }),
          () =>
            this.publicClient.getTransactionCount({
              address: this.account,
              blockTag: "pending",
            }),
          () => ethersProvider.getTransactionCount(this.account, "latest"),
          () => ethersProvider.getTransactionCount(this.account, "pending"),
        ],
        tx.nonce,
      )
      if (!caughtUp) {
        console.warn(
          `Bubble: RPC nonce did not advance past ${tx.nonce} after ${hash}`,
        )
      }
    } catch {
      // Best effort: a lagging node only makes the next send slower (`#send` retries stale-nonce errors).
    }
    return receipt
  }

  /**
   * Waits for an already-broadcast transaction (e.g. to resume a private send whose confirmation timed out, instead
   * of sending it again). Rejects when it reverted.
   */
  async confirmTransaction(
    hash: Hash,
  ): Promise<{ receipt: TransactionReceipt; fee: bigint | undefined }> {
    const receipt = await this.#confirm(hash, { waitForNonce: false })
    return { receipt, fee: receiptFee(receipt) }
  }

  /** Moves public tokens into the private balance: `approve` when needed, then `wrap`. The amount stays public. */
  async shield(
    token: BubbleToken,
    amount: bigint,
    onStep?: StepReporter,
    onPhase?: PhaseReporter,
  ): Promise<Hash> {
    if (amount <= 0n) throw new Error("Enter an amount above zero.")
    const publicBalance = await this.readPublicBalance(token)
    if (publicBalance < amount) {
      throw new Error(`Not enough public ${token.underlyingSymbol} to shield.`)
    }
    const allowance = await this.readAllowance(token)
    if (allowance < amount) {
      onStep?.({ key: "approve", symbol: token.underlyingSymbol })
      onPhase?.({ kind: "approve", status: "signing" })
      const approveHash = await this.#send(
        token.underlying,
        encodeFunctionData({
          abi: ERC20_ABI,
          functionName: "approve",
          args: [token.confidential, amount],
        }),
        FALLBACK_GAS.approve,
      )
      onStep?.({ key: "confirmApproval" })
      onPhase?.({ kind: "approve", status: "confirming", hash: approveHash })
      const approveReceipt = await this.#confirm(approveHash)
      onPhase?.({
        kind: "approve",
        status: "done",
        hash: approveHash,
        fee: receiptFee(approveReceipt),
      })
    }

    onStep?.({ key: "shield", symbol: token.underlyingSymbol })
    onPhase?.({ kind: "wrap", status: "signing" })
    const hash = await this.#send(
      token.confidential,
      encodeFunctionData({
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "wrap",
        args: [this.account, amount],
      }),
      FALLBACK_GAS.wrap,
    )
    onStep?.({ key: "confirmShield" })
    onPhase?.({ kind: "wrap", status: "confirming", hash })
    const receipt = await this.#confirm(hash)
    onPhase?.({ kind: "wrap", status: "done", hash, fee: receiptFee(receipt) })
    return hash
  }

  /**
   * ERC-7984 `confidentialTransfer` with an encrypted amount, auto-shielding any shortfall first.
   *
   * Resolves once the transfer is broadcast; `trxMinedPromise` resolves after it is mined and the moved amount has
   * been decrypted. A transfer the private balance does not cover does not revert on chain, it moves zero, so the
   * promise rejects in that case.
   */
  async sendConfidential(
    token: BubbleToken,
    recipient: string,
    amount: bigint,
    options: {
      autoShield?: boolean
      onStep?: StepReporter
      onPhase?: PhaseReporter
    } = {},
  ): Promise<{
    hash: Hash
    shieldedAmount: bigint
    trxMinedPromise: Promise<{
      receipt: TransactionReceipt
      /** Decrypted moved amount; `null` when it could not be read back in time (the transfer is confirmed). */
      sentAmount: bigint | null
    }>
  }> {
    const { autoShield = true, onStep, onPhase } = options
    if (!isAddress(recipient))
      throw new Error("Enter a valid recipient address.")
    if (amount <= 0n) throw new Error("Enter an amount above zero.")
    const to = getAddress(recipient)

    await this.ensureOnboarded(onStep)

    const privateBalance = (await this.readPrivateBalance(token)) ?? 0n
    let shieldedAmount = 0n
    if (privateBalance < amount) {
      const deficit = amount - privateBalance
      if (!autoShield) {
        throw new Error(
          `Your private ${token.underlyingSymbol} balance does not cover this amount.`,
        )
      }
      await this.shield(token, deficit, onStep, onPhase)
      shieldedAmount = deficit
    }

    onPhase?.({ kind: "confidentialTransfer", status: "signing" })
    onStep?.({ key: "encryptAmount" })
    const input = await buildConfidentialAmountInput({
      value: toConfidentialUnits(token, amount),
      owner: this.account,
      aesKey: this.#requireKey(),
    })

    onStep?.({ key: "sendTransfer" })
    const hash = await this.#send(
      token.confidential,
      encodeFunctionData({
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "confidentialTransfer",
        args: [to, input.amount, input.data],
      }),
      FALLBACK_GAS.confidentialTransfer,
    )
    onPhase?.({ kind: "confidentialTransfer", status: "confirming", hash })

    const trxMinedPromise = (async () => {
      // Last transaction of the flow: no need to wait for the RPC nonce to catch up.
      const receipt = await this.#confirm(hash, { waitForNonce: false })
      const fee = receiptFee(receipt)
      const moved = parseEventLogs({
        abi: CONFIDENTIAL_TOKEN_ABI,
        eventName: "ConfidentialTransfer",
        logs: receipt.logs,
      }).find(
        (log) =>
          isSameAddress(log.address, token.confidential) &&
          isSameAddress(log.args.from, this.account) &&
          isSameAddress(log.args.to, to),
      )
      if (!moved) {
        throw new Error("The transfer confirmed, but its event was not found.")
      }

      // Confirmed on chain; an uncovered transfer moves zero instead of reverting, so read the amount back.
      onPhase?.({ kind: "confidentialTransfer", status: "verifying", hash })
      let sentAmount: bigint | null
      try {
        sentAmount = toUnderlyingUnits(
          token,
          await withTimeout(
            this.decryptHandle(BigInt(moved.args.amount)),
            TRANSFER_VERIFY_TIMEOUT_MS,
            "Reading back the transferred amount timed out",
          ),
        )
      } catch (e) {
        // The private balance was read (and topped up by the shield) right before sending, so a zero move is not
        // expected here; a slow / unreachable Bubble proxy must not turn a confirmed transfer into a failure.
        console.warn("Bubble: could not verify the confidential transfer", e)
        sentAmount = null
      }
      if (sentAmount === 0n) throw new NothingSentError()
      onPhase?.({ kind: "confidentialTransfer", status: "done", hash, fee })
      return { receipt, sentAmount }
    })()

    return { hash, shieldedAmount, trxMinedPromise }
  }

  /**
   * ERC-7984 `unwrap` with an encrypted amount, then waits for the MPC callback: `UnwrapFinalized` pays the
   * underlying (zero when the balance did not cover it); `UnwrapParked` holds the payout, which is then claimed with
   * `claimUnwrapped`.
   */
  async unshield(
    token: BubbleToken,
    amount: bigint,
    onStep?: StepReporter,
  ): Promise<UnshieldResult> {
    if (amount <= 0n) throw new Error("Enter an amount above zero.")
    await this.ensureOnboarded(onStep)

    onStep?.({ key: "encryptAmount" })
    const input = await buildConfidentialAmountInput({
      value: toConfidentialUnits(token, amount),
      owner: this.account,
      aesKey: this.#requireKey(),
    })

    onStep?.({ key: "unshield", symbol: token.underlyingSymbol })
    const hash = await this.#send(
      token.confidential,
      encodeFunctionData({
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "unwrap",
        args: [this.account, this.account, input.amount, input.data],
      }),
      FALLBACK_GAS.unwrap,
    )
    onStep?.({ key: "confirmUnshield" })
    const receipt = await this.#confirm(hash)

    const requested = parseEventLogs({
      abi: CONFIDENTIAL_TOKEN_ABI,
      eventName: "UnwrapRequested",
      logs: receipt.logs,
    }).find((log) => isSameAddress(log.address, token.confidential))
    if (!requested) return { hash, status: "timeout", paidAmount: null }
    const { unwrapRequestId } = requested.args

    onStep?.({ key: "awaitRelease", symbol: token.underlyingSymbol })
    const settled = await this.#waitForUnwrap(
      token,
      unwrapRequestId,
      receipt.blockNumber,
    )
    if (settled.status !== "parked") {
      return { hash, ...settled, unwrapRequestId }
    }

    try {
      const claimHash = await this.claimUnwrapped(
        token,
        unwrapRequestId,
        onStep,
      )
      return {
        hash,
        status: "claimed",
        paidAmount: settled.paidAmount,
        claimHash,
        unwrapRequestId,
      }
    } catch (e) {
      // The payout stays parked on chain; the caller keeps the request id so it can be claimed later.
      console.warn("Bubble: claimUnwrapped failed, payout stays parked", e)
      return { hash, ...settled, unwrapRequestId }
    }
  }

  /** Whether `claimUnwrapped(unwrapRequestId)` would succeed now (the payout is parked and not yet claimed). */
  async canClaimUnwrapped(
    token: BubbleToken,
    unwrapRequestId: Hex,
  ): Promise<boolean> {
    try {
      await this.publicClient.simulateContract({
        address: token.confidential,
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "claimUnwrapped",
        args: [unwrapRequestId],
        account: this.account,
      })
      return true
    } catch {
      return false
    }
  }

  /** Claims a parked unwrap payout (`UnwrapParked`) into the public balance. */
  async claimUnwrapped(
    token: BubbleToken,
    unwrapRequestId: Hex,
    onStep?: StepReporter,
  ): Promise<Hash> {
    onStep?.({ key: "claim", symbol: token.underlyingSymbol })
    const claimHash = await this.#send(
      token.confidential,
      encodeFunctionData({
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "claimUnwrapped",
        args: [unwrapRequestId],
      }),
      FALLBACK_GAS.claimUnwrapped,
    )
    onStep?.({ key: "confirmClaim" })
    await this.#confirm(claimHash)
    return claimHash
  }

  async #waitForUnwrap(
    token: BubbleToken,
    unwrapRequestId: Hex,
    fromBlock: bigint,
  ): Promise<Omit<UnshieldResult, "hash">> {
    const deadline = Date.now() + UNWRAP_SETTLEMENT_TIMEOUT_MS
    while (Date.now() < deadline) {
      try {
        const [finalized, parked] = await Promise.all([
          this.publicClient.getContractEvents({
            address: token.confidential,
            abi: CONFIDENTIAL_TOKEN_ABI,
            eventName: "UnwrapFinalized",
            args: { unwrapRequestId },
            fromBlock,
          }),
          this.publicClient.getContractEvents({
            address: token.confidential,
            abi: CONFIDENTIAL_TOKEN_ABI,
            eventName: "UnwrapParked",
            args: { unwrapRequestId },
            fromBlock,
          }),
        ])
        if (finalized[0]) {
          const paid = finalized[0].args.cleartextAmount ?? 0n
          return { status: paid > 0n ? "success" : "failed", paidAmount: paid }
        }
        if (parked[0]) {
          return { status: "parked", paidAmount: parked[0].args.amount ?? null }
        }
      } catch {
        // The unwrap is already on chain, so a failed poll is not a failed unshield. Load-balanced RPCs (forno) can
        // answer from a node still behind the receipt's block; the next poll catches up.
      }
      await sleep(UNWRAP_POLL_INTERVAL_MS)
    }
    return { status: "timeout", paidAmount: null }
  }

  // ---------------------------------------------------------------------------
  // Direct on-chain sharing (GCACL)
  // ---------------------------------------------------------------------------

  /** The confidential transfer `txHash` made on this network, with its block time. */
  async inspectConfidentialTransfer(
    txHash: Hash,
  ): Promise<ConfidentialTransferInfo> {
    const hash = normalizeTxHash(txHash)
    if (!hash) {
      throw new ShareError("invalidHash", "Enter a valid transaction hash.")
    }
    let receipt: TransactionReceipt
    try {
      receipt = await this.publicClient.getTransactionReceipt({ hash })
    } catch (e) {
      if (
        e instanceof TransactionReceiptNotFoundError ||
        (e instanceof Error && e.name === "TransactionReceiptNotFoundError")
      ) {
        throw new ShareError(
          "txNotFound",
          `Transaction ${hash} was not found on ${this.network.chainName}.`,
        )
      }
      throw e
    }
    const transfer = parseConfidentialTransferFromReceipt(receipt, this.network)
    if (!transfer) {
      throw new ShareError(
        "notConfidentialTransfer",
        "This transaction is not a Bubble private transfer.",
      )
    }
    const block = await this.publicClient.getBlock({
      blockNumber: transfer.blockNumber,
    })
    return { ...transfer, timestamp: Number(block.timestamp) }
  }

  /** `GCACL.isPermitted(handle, viewer)`: whether `viewer` may decrypt the encrypted value behind `handle`. */
  async isHandlePermitted(
    handle: bigint | Hex,
    viewer: Address,
  ): Promise<boolean> {
    return this.publicClient.readContract({
      address: this.network.gcAcl,
      abi: GCACL_ABI,
      functionName: "isPermitted",
      args: [BigInt(handle), getAddress(viewer)],
    })
  }

  /**
   * Grants `viewer` read access to the amount of the private transfer `txHash` (that one handle only) with
   * `GCACL.permit`. Skips the transaction when the viewer already has access (e.g. the recipient).
   */
  async shareTransaction(
    txHash: Hash,
    viewer: Address | string,
  ): Promise<ShareTransactionResult> {
    if (!isAddress(viewer)) {
      throw new ShareError("invalidViewer", "Enter a valid wallet address.")
    }
    const viewerAddress = getAddress(viewer)
    const info = await this.inspectConfidentialTransfer(txHash)
    if (await this.isHandlePermitted(info.handleBigInt, viewerAddress)) {
      return { ...info, viewer: viewerAddress, alreadyPermitted: true }
    }
    if (!(await this.isHandlePermitted(info.handleBigInt, this.account))) {
      throw new ShareError(
        "notAllowedToShare",
        "Only the sender or recipient of this transfer can share it.",
      )
    }
    const permitTxHash = await this.#send(
      this.network.gcAcl,
      encodeFunctionData({
        abi: GCACL_ABI,
        functionName: "permit",
        args: [info.handleBigInt, viewerAddress],
      }),
      FALLBACK_GAS.permit,
    )
    await this.#confirm(permitTxHash, { waitForNonce: false })
    return {
      ...info,
      viewer: viewerAddress,
      permitTxHash,
      alreadyPermitted: false,
    }
  }

  /**
   * Checks on chain whether this account may read the private transfer `txHash` and, when it may and the private
   * key is unlocked (or `autoUnlock` onboards it), decrypts the exact amount through the Bubble proxy.
   */
  async verifySharedTransaction(
    txHash: Hash,
    options: { autoUnlock?: boolean; onStep?: StepReporter } = {},
  ): Promise<VerifySharedTransactionResult> {
    const info = await this.inspectConfidentialTransfer(txHash)
    const viewer = this.account
    const permitted = await this.isHandlePermitted(info.handleBigInt, viewer)
    if (!permitted) return { ...info, viewer, permitted: false }
    if (!this.isOnboarded()) {
      if (!options.autoUnlock) {
        return { ...info, viewer, permitted: true, needsUnlock: true }
      }
      await this.ensureOnboarded(options.onStep)
    }
    const amountUnits = toUnderlyingUnits(
      info.token,
      await this.decryptHandle(info.handleBigInt),
    )
    return {
      ...info,
      viewer,
      permitted: true,
      needsUnlock: false,
      amountUnits,
      formattedAmount: formatUnits(amountUnits, info.token.underlyingDecimals),
    }
  }

  explorerTxUrl(hash: Hash): string {
    return `${this.network.explorerUrl.replace(/\/+$/, "")}/tx/${hash}`
  }
}

const clients = new WeakMap<EVMSigner, Map<number, SodaClient>>()

/** One client per signer + chain (shares the proxy client and session key store). */
export const getSodaClient = (
  signer: EVMSigner,
  chainId: number = CELO_BUBBLE.chainId,
): SodaClient => {
  const network = getBubbleNetwork(chainId)
  if (!network) throw new Error(`Bubble is not available on chain ${chainId}`)
  let perChain = clients.get(signer)
  if (!perChain) {
    perChain = new Map()
    clients.set(signer, perChain)
  }
  let client = perChain.get(chainId)
  if (!client) {
    client = new SodaClient({ signer, network })
    perChain.set(chainId, client)
  }
  return client
}
