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
  type ConfidentialTransferConfirmation,
  confirmConfidentialTransfer,
  receiptFee,
  waitForReceipt,
} from "./confirmTransfer"
import {
  buildConfidentialAmountInput,
  decryptOutput,
  generateOnboardingKeyPair,
  hexToKeyBytes,
  keyBytesToHex,
  reconstructUserKey,
} from "./crypto"
import {
  BroadcastOutcomeUnknownError,
  BubbleKeyClearedError,
  BubbleLockedError,
} from "./errors"
import {
  FALLBACK_GAS,
  type GasStep,
  TYPICAL_GAS,
  withGasHeadroom,
} from "./fees"
import {
  createSessionKeyStore,
  getBubbleKeyEpoch,
  type UserKeyStore,
} from "./keyStore"
import {
  BROADCAST_PROBE_DELAYS_MS,
  isAlreadyKnownError,
  isDefiniteRejectionError,
  isNonceUsedError,
  isStaleNonceError,
  recoverBroadcastHash,
  retryOnStaleNonce,
  signedTransactionHash,
  waitForNonceAbove,
} from "./nonce"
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
const ZERO_HANDLE = 0n
/** How many signed transactions a client keeps for `ensureBroadcast`; a flow signs a handful. */
const KEPT_SIGNED_TXS = 32

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
 * confirmed and its encrypted amount is being read back, `done` once it is confirmed.
 */
export type PrivateSendPhase = {
  kind: PrivateSendStepKind
  status: "signing" | "confirming" | "verifying" | "done"
  hash?: Hash
  /** With `done`: native units the step's transaction paid (`gasUsed × effectiveGasPrice`). */
  fee?: bigint
  /**
   * With `done` of a `confidentialTransfer`: whether the moved amount was read back. `false` means the transfer is
   * confirmed but its amount is unverified (see `ConfidentialTransferConfirmation`).
   */
  verified?: boolean
}

export type PhaseReporter = (phase: PrivateSendPhase) => void

export type PrivateSendPlan = {
  token: BubbleToken
  /** Amount to send, in underlying units. */
  amount: bigint
  publicBalance: bigint
  /** `null` while the account is locked (not onboarded): unknown, not zero. */
  privateBalance: bigint | null
  /**
   * Public tokens that must be shielded first (0 when the private balance covers the amount). For a locked account
   * (`privateBalance === null`) this is the whole amount: a preview only, `sendConfidential` reads the real balance
   * after unlocking and refuses to send without it.
   */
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
  /** Transaction of the MPC callback that emitted `UnwrapFinalized` and paid out; null unless `success`. */
  payoutHash: Hash | null
  claimHash?: Hash
  /** Set whenever the unwrap was requested on chain; needed to claim a `parked` (or late `timeout`) payout. */
  unwrapRequestId?: Hex
}

/** An unwrap request that is confirmed on chain; enough to find and claim its payout later. */
export type UnwrapRequestInfo = {
  /** Hash of the mined `unwrap` transaction. */
  hash: Hash
  unwrapRequestId: Hex
}

export type UnshieldOptions = {
  onStep?: StepReporter
  /**
   * Called as soon as the `unwrap` transaction is broadcast, before its receipt. Keep the hash: if the confirmation
   * wait then fails or the page reloads, it is the only trace of the request.
   */
  onBroadcast?: (info: { hash: Hash }) => void
  /**
   * Called once the unwrap request is confirmed and its id is known, before the wait for the MPC payout (which can
   * take minutes and may end parked). Save the recovery record here so a reload cannot lose a parked payout.
   */
  onRequestSubmitted?: (info: UnwrapRequestInfo) => void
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

export type {
  ConfidentialTransferConfirmation,
  ConfirmConfidentialTransferParams,
} from "./confirmTransfer"
export {
  BroadcastOutcomeUnknownError,
  BubbleKeyClearedError,
  BubbleLockedError,
  ConfidentialTransferMismatchError,
  NothingSentError,
  TransactionReplacedError,
  TransactionRevertedError,
} from "./errors"

/** Runs a caller's notification callback; a throwing callback must not abort the on-chain flow it observes. */
const notifyCaller = <T>(
  callback: ((info: T) => void) | undefined,
  info: T,
) => {
  try {
    callback?.(info)
  } catch (e) {
    console.warn("Bubble: a progress callback threw", e)
  }
}

/**
 * `signer`, reporting every transaction it signs. `sendTx` signs internally and returns nothing when the broadcast
 * call fails, so this is how `#send` learns the signed bytes (and with them the hash) of a failed attempt.
 *
 * `beforeSign` runs right before each signature, after everything `sendTx` awaits first; when it throws, nothing is
 * signed.
 */
const recordingSigner = (
  signer: EVMSigner,
  onSigned: (signedTx: Hex) => void,
  beforeSign?: () => void,
): EVMSigner => ({
  address: signer.address,
  signMessage: (message) => signer.signMessage(message),
  signTypedData: (domain, types, value) =>
    signer.signTypedData(domain, types, value),
  signTransaction: async (tx) => {
    beforeSign?.()
    const signedTx = await signer.signTransaction(tx)
    onSigned(signedTx as Hex)
    return signedTx
  },
})

export class SodaClient {
  readonly account: Address
  readonly network: BubbleNetwork
  readonly #signer: EVMSigner
  readonly #proxy: BubbleProxyClient
  readonly #keyStore: UserKeyStore
  /** Bumped by `forgetKey`; with the key store's epoch it tells an in-flight unlock that the key was cleared. */
  #forgets = 0
  /** The bytes of the transactions this client signed, by hash, oldest first: what `ensureBroadcast` sends again. */
  readonly #signedTxs = new Map<Hash, Hex>()
  /**
   * Settles once the last transfer `sendConfidential` handed back is mined (or its wait ended). `sendConfidential`
   * returns at broadcast, and `sendTx` replaces a transaction that is still pending, so the next write waits here.
   */
  #transferMined: Promise<void> = Promise.resolve()

  constructor({ signer, network, proxy, keyStore }: SodaClientOptions) {
    this.network = network ?? CELO_BUBBLE
    this.account = getAddress(signer.address)
    this.#signer = signer
    this.#proxy = proxy ?? createBubbleProxyClient(this.network.proxyUrl)
    this.#keyStore =
      keyStore ?? createSessionKeyStore(this.network.keyEnvironment)
  }

  /** The wallet's fallback-RPC viem client for this network (`getViemClient` caches it per chain). */
  get publicClient(): Promise<PublicClient> {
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
   *
   * Rejects with `BubbleKeyClearedError` when the keys are cleared (logout, `forgetKey`) while it runs: the fetched
   * key is dropped, never stored after the clear, and the call does not resolve as if the account were unlocked.
   */
  async ensureOnboarded(onStep?: StepReporter): Promise<void> {
    if (this.isOnboarded()) return
    const epoch = this.#keyEpoch()
    const assertNotCleared = () => {
      if (epoch !== this.#keyEpoch()) throw new BubbleKeyClearedError()
    }
    onStep?.({ key: "prepareKey" })
    const { publicKeySpki, privateKey } = await generateOnboardingKeyPair()
    const message = concatBytes([publicKeySpki, hexToBytes(this.account)])

    onStep?.({ key: "signOnboarding" })
    const signature = await this.#signer.signMessage(message)
    // Do not send the signature to the proxy for a session that has ended.
    assertNotCleared()

    onStep?.({ key: "requestKey" })
    const shares = await this.#proxy.onboard({
      rsaPublicKeySpki: publicKeySpki,
      signature: hexToBytes(signature as Hex),
      chainId: this.network.chainId,
      address: this.account,
    })
    const aesKey = await reconstructUserKey(privateKey, shares)
    assertNotCleared()
    this.#keyStore.set(
      this.network.chainId,
      this.account,
      keyBytesToHex(aesKey),
    )
  }

  forgetKey(): void {
    this.#forgets++
    this.#keyStore.remove(this.network.chainId, this.account)
  }

  /** Changes whenever this account's key may have been cleared: session keys cleared / removed, or `forgetKey`. */
  #keyEpoch(): number {
    return getBubbleKeyEpoch() + this.#forgets
  }

  /** The AES user key; throws `BubbleLockedError` when it is not available (locked, or cleared by a logout). */
  #requireKey(): Uint8Array {
    const keyHex = this.#keyStore.get(this.network.chainId, this.account)
    if (!keyHex) throw new BubbleLockedError()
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
    return (await this.publicClient).readContract({
      address: token.underlying,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [this.account],
    })
  }

  /**
   * Decrypted private balance in underlying units. `null` means locked (not onboarded), i.e. unknown: it must never
   * be treated as zero. Rejects when the handle cannot be read or decrypted, and with `BubbleLockedError` when the
   * key is cleared (logout) during the read.
   */
  async readPrivateBalance(token: BubbleToken): Promise<bigint | null> {
    if (!this.isOnboarded()) return null
    const handle = await (await this.publicClient).readContract({
      address: token.confidential,
      abi: CONFIDENTIAL_TOKEN_ABI,
      functionName: "confidentialBalanceOf",
      args: [this.account],
    })
    // `decryptHandle` answers the zero handle without the key, so check here that the key outlived the read: the
    // balance of an account locked meanwhile is unknown, never zero.
    if (!this.isOnboarded()) throw new BubbleLockedError()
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
    return (await this.publicClient).readContract({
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
   *
   * A transaction that was already signed and reached the node is never signed again at a higher nonce: when the
   * node answers "already known", or knows the hash of the bytes just signed, that hash is returned as the broadcast
   * result instead of an error or a retry (a second `confidentialTransfer` would be a second payment).
   *
   * When a signed transaction failed to broadcast and could not be found either, its fate is unknown (the node may
   * have accepted it while the lookups failed or lagged): the error is rethrown as `BroadcastOutcomeUnknownError`
   * carrying the signed hash, so the caller can settle it (`ensureBroadcast`) instead of sending the call again.
   * An error in which the node plainly refused the bytes (stale nonce, insufficient funds for gas, fee cap, intrinsic
   * gas) is rethrown as is: nothing was sent.
   *
   * With `requireKey` (the steps of an operation that needs the user key) nothing is signed once the key is gone:
   * a logout mid-flow rejects with `BubbleLockedError` instead of sending the former session's next transaction.
   */
  async #send(
    to: Address,
    data: Hex,
    fallbackGas: bigint,
    { requireKey = false }: { requireKey?: boolean } = {},
  ): Promise<Hash> {
    const chainId = this.network.chainId
    // A transfer still pending would be replaced by this transaction (same nonce, higher fees).
    await this.#transferMined
    const gasLimit = (await this.#estimate(to, data)) ?? fallbackGas
    // What the current attempt signed; undefined until it signs, so an error before signing recovers nothing.
    let signedTx: Hex | undefined
    const signer = recordingSigner(
      this.#signer,
      (signed) => {
        signedTx = signed
        this.#keepSignedTx(signed)
      },
      requireKey ? () => void this.#requireKey() : undefined,
    )
    const { hash, trxMinedPromise } = await retryOnStaleNonce<{
      hash: string
      trxMinedPromise?: Promise<unknown>
    }>(
      async () => {
        signedTx = undefined
        // Fresh per attempt: `sendTx` scales the fees in place when it decides to replace a pending transaction.
        const broadcastOptions = await estimateTypeAndFees(chainId)
        return sendTx(
          signer,
          gasLimit,
          { chainId, to, data, value: 0n },
          broadcastOptions,
        )
      },
      {
        recover: async (error) => {
          const recovered = await recoverBroadcastHash(
            signedTx,
            error,
            (signedHash) => this.isTransactionKnown(signedHash),
          )
          if (!recovered) return undefined
          console.warn(
            `Bubble: broadcast reported an error but ${recovered} is live; not sending again`,
            error,
          )
          return { hash: recovered }
        },
        onRetry: (error, attempt) =>
          console.warn(
            `Bubble: stale nonce on broadcast, retrying (${attempt})`,
            error,
          ),
      },
    ).catch((error) => {
      // Already settled as unknown: a stale-nonce error whose lookups all failed (see `recoverBroadcastHash`).
      if (error instanceof BroadcastOutcomeUnknownError) throw error
      // A stale-nonce error or a plain refusal (e.g. insufficient funds for gas) means the node rejected these
      // bytes; any other error after signing settles nothing.
      if (
        signedTx &&
        !isStaleNonceError(error) &&
        !isDefiniteRejectionError(error)
      ) {
        throw new BroadcastOutcomeUnknownError(
          signedTransactionHash(signedTx),
          error,
        )
      }
      throw error
    })
    // Confirmation is tracked through the viem client below; keep a revert from surfacing as unhandled.
    trxMinedPromise?.catch(() => {})
    return hash as Hash
  }

  #keepSignedTx(signedTx: Hex): void {
    this.#signedTxs.set(signedTransactionHash(signedTx), signedTx)
    if (this.#signedTxs.size > KEPT_SIGNED_TXS) {
      const [oldest] = this.#signedTxs.keys()
      this.#signedTxs.delete(oldest)
    }
  }

  /**
   * Whether the node knows `hash`, pending or mined. A failed lookup rejects: that is "unknown", not "not known".
   * `false` from a load-balanced RPC right after a broadcast is not final either (see `recoverBroadcastHash`).
   */
  async isTransactionKnown(hash: Hash): Promise<boolean> {
    try {
      await (await this.publicClient).getTransaction({ hash })
      return true
    } catch (e) {
      if (e instanceof Error && e.name === "TransactionNotFoundError") {
        return false
      }
      throw e
    }
  }

  /**
   * Makes sure the transaction this client signed as `hash` is with the network, without signing anything. Use it
   * before giving up on a transaction whose broadcast outcome is unknown or that the node no longer reports: "not
   * known" from one backend of a load-balanced RPC does not show the transaction was rejected, and signing the call
   * again while it can still be mined runs the call twice.
   *
   * Resolves when the node knows the transaction, takes the same signed bytes again, or answers "already known".
   * Sending the same bytes is harmless: same hash, same nonce, so the call can run at most once. Wait for `hash`
   * next (`confirmTransaction` / `confirmConfidentialTransfer`), which also tells when another transaction took
   * its nonce.
   *
   * Rejects when that cannot be established, with `BroadcastOutcomeUnknownError` when:
   *
   * - the node reports the nonce as used and still does not know `hash`: the transaction was mined and the answering
   *   node lags, or another transaction took its nonce. The two cannot be told apart from here;
   * - the bytes are not kept (signed by another client instance, or too long ago).
   *
   * Any other rejection is the node's or the network's own error. Never sign the call again on a rejection.
   */
  async ensureBroadcast(hash: Hash): Promise<void> {
    if (await this.isTransactionKnown(hash)) return
    const signedTx = this.#signedTxs.get(hash)
    if (!signedTx) throw new BroadcastOutcomeUnknownError(hash, undefined)
    try {
      await (await this.publicClient).sendRawTransaction({
        serializedTransaction: signedTx,
      })
      return
    } catch (error) {
      if (isAlreadyKnownError(error)) return
      if (!isNonceUsedError(error)) throw error
      // The nonce is used: when this transaction is the one that was mined, a node that has caught up finds it.
      for (const delay of BROADCAST_PROBE_DELAYS_MS) {
        if (delay > 0) await sleep(delay)
        if (await this.isTransactionKnown(hash)) return
      }
      throw new BroadcastOutcomeUnknownError(hash, undefined)
    }
  }

  /**
   * Waits for the receipt of the transaction that ran this call (see `waitForReceipt`: a replaced or cancelled
   * transaction rejects instead of passing off the replacement's receipt) and, unless `waitForNonce` is false (last
   * transaction of a flow), for the RPC's nonce to catch up so the next `sendTx` picks a fresh nonce: both the
   * `latest` and `pending` counts, on both the viem client and the ethers provider `sendTx` reads its nonce from
   * (separate connections, possibly different backend nodes).
   *
   * `receipt.transactionHash` is the mined hash; it differs from `hash` when the transaction was repriced.
   */
  async #confirm(
    hash: Hash,
    { waitForNonce = true }: { waitForNonce?: boolean } = {},
  ): Promise<TransactionReceipt> {
    const publicClient = await this.publicClient
    const receipt = await waitForReceipt(publicClient, hash)
    if (!waitForNonce) return receipt
    const minedHash = receipt.transactionHash
    try {
      const tx = await publicClient.getTransaction({ hash: minedHash })
      const ethersProvider = getEthersProvider(this.network.chainId)
      const caughtUp = await waitForNonceAbove(
        [
          () =>
            publicClient.getTransactionCount({
              address: this.account,
              blockTag: "latest",
            }),
          () =>
            publicClient.getTransactionCount({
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
          `Bubble: RPC nonce did not advance past ${tx.nonce} after ${minedHash}`,
        )
      }
    } catch {
      // Best effort: a lagging node only makes the next send slower (`#send` retries stale-nonce errors).
    }
    return receipt
  }

  /**
   * Waits for an already-broadcast transaction (e.g. to resume an approval or shield whose confirmation timed out,
   * instead of sending it again). Rejects when it reverted or was replaced by another transaction.
   *
   * It only proves the transaction was mined. For a confidential transfer use `confirmConfidentialTransfer`: a
   * transfer can confirm and still move nothing.
   */
  async confirmTransaction(
    hash: Hash,
  ): Promise<{ receipt: TransactionReceipt; fee: bigint | undefined }> {
    const receipt = await this.#confirm(hash, { waitForNonce: false })
    return { receipt, fee: receiptFee(receipt) }
  }

  /**
   * Waits for the confidential transfer `hash` from this account to `recipient` and verifies what it did: resolves
   * with `status: "moved"` (amount read back) or `"unverified"` (confirmed, amount not readable right now); rejects
   * when it was replaced, reverted, is not this transfer, or moved zero (`NothingSentError`). See
   * `confirmConfidentialTransfer` in ./confirmTransfer for the full contract.
   *
   * Signs nothing, so it is the safe way to resume ("Retry") a transfer that was already broadcast.
   */
  async confirmConfidentialTransfer(
    token: BubbleToken,
    recipient: string,
    hash: Hash,
    onPhase?: PhaseReporter,
  ): Promise<ConfidentialTransferConfirmation> {
    if (!isAddress(recipient))
      throw new Error("Enter a valid recipient address.")
    return confirmConfidentialTransfer({
      publicClient: await this.publicClient,
      token,
      from: this.account,
      to: getAddress(recipient),
      hash,
      decryptHandle: (handle) => this.decryptHandle(handle),
      onPhase,
    })
  }

  /** Moves public tokens into the private balance: `approve` when needed, then `wrap`. The amount stays public. */
  async shield(
    token: BubbleToken,
    amount: bigint,
    onStep?: StepReporter,
    onPhase?: PhaseReporter,
  ): Promise<Hash> {
    return this.#shield(token, amount, { onStep, onPhase })
  }

  /**
   * `shield`, optionally bound to the user key: with `requireKey` (the auto-shield of a private send) neither the
   * approval nor the wrap is signed once the key is cleared, so a logout mid-send cannot leave funds shielded for a
   * transfer that can no longer follow.
   */
  async #shield(
    token: BubbleToken,
    amount: bigint,
    {
      onStep,
      onPhase,
      requireKey,
    }: { onStep?: StepReporter; onPhase?: PhaseReporter; requireKey?: boolean },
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
        { requireKey },
      )
      onStep?.({ key: "confirmApproval" })
      onPhase?.({ kind: "approve", status: "confirming", hash: approveHash })
      const approveReceipt = await this.#confirm(approveHash)
      onPhase?.({
        kind: "approve",
        status: "done",
        hash: approveReceipt.transactionHash,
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
      { requireKey },
    )
    onStep?.({ key: "confirmShield" })
    onPhase?.({ kind: "wrap", status: "confirming", hash })
    const receipt = await this.#confirm(hash)
    const minedHash = receipt.transactionHash
    onPhase?.({
      kind: "wrap",
      status: "done",
      hash: minedHash,
      fee: receiptFee(receipt),
    })
    return minedHash
  }

  /**
   * ERC-7984 `confidentialTransfer` with an encrypted amount, auto-shielding any shortfall first.
   *
   * Resolves once the transfer is broadcast; `trxMinedPromise` is `confirmConfidentialTransfer(hash)`: it resolves
   * after the transfer is mined and verified (`status: "moved"`, or `"unverified"` when the amount could not be read
   * back) and rejects when it was replaced, reverted, or moved zero. A transfer the private balance does not cover
   * does not revert on chain, it moves zero.
   *
   * Rejects with `BubbleLockedError`, before any transaction, when the private balance cannot be read because the
   * key is gone (cleared by a logout mid-flow): an unknown balance is never treated as zero, which would shield the
   * whole amount from the public balance. The key is checked again right before each signature (approval, shield,
   * transfer): once it is cleared, the flow signs nothing more and rejects the same way.
   *
   * A later write on this client waits until this transfer is mined (or its confirmation wait ends) before it signs,
   * so it does not take the pending transfer's nonce.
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
    /** `sentAmount` is `null` when it could not be read back in time (`status: "unverified"`). */
    trxMinedPromise: Promise<ConfidentialTransferConfirmation>
  }> {
    const { autoShield = true, onStep, onPhase } = options
    if (!isAddress(recipient))
      throw new Error("Enter a valid recipient address.")
    if (amount <= 0n) throw new Error("Enter an amount above zero.")
    const to = getAddress(recipient)

    await this.ensureOnboarded(onStep)

    const privateBalance = await this.readPrivateBalance(token)
    // Locked again right after onboarding (keys cleared): the balance is unknown, not zero.
    if (privateBalance === null) throw new BubbleLockedError()
    let shieldedAmount = 0n
    if (privateBalance < amount) {
      const deficit = amount - privateBalance
      if (!autoShield) {
        throw new Error(
          `Your private ${token.underlyingSymbol} balance does not cover this amount.`,
        )
      }
      await this.#shield(token, deficit, { onStep, onPhase, requireKey: true })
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
      { requireKey: true },
    )
    onPhase?.({ kind: "confidentialTransfer", status: "confirming", hash })

    // Last transaction of the flow: no need to wait for the RPC nonce to catch up.
    let markMined = () => {}
    this.#transferMined = new Promise((resolve) => {
      markMined = resolve
    })
    const trxMinedPromise = this.confirmConfidentialTransfer(
      token,
      to,
      hash,
      (phase) => {
        // `verifying` is the first phase after the receipt: mined, whatever the read-back says later.
        markMined()
        onPhase?.(phase)
      },
    )
    trxMinedPromise.then(markMined, markMined)

    return { hash, shieldedAmount, trxMinedPromise }
  }

  /**
   * ERC-7984 `unwrap` with an encrypted amount, then waits for the MPC callback: `UnwrapFinalized` pays the
   * underlying (zero when the balance did not cover it); `UnwrapParked` holds the payout, which is then claimed with
   * `claimUnwrapped`.
   *
   * The full wait can take minutes, so the request is reported early through `options` (a bare `StepReporter` is
   * still accepted): `onBroadcast` with the hash once the transaction is sent, `onRequestSubmitted` with the hash and
   * `unwrapRequestId` once the request is confirmed, before the payout wait. A caller that saves that record can
   * still claim a parked payout after a reload or a failed wait.
   */
  async unshield(
    token: BubbleToken,
    amount: bigint,
    options: StepReporter | UnshieldOptions = {},
  ): Promise<UnshieldResult> {
    const { onStep, onBroadcast, onRequestSubmitted } =
      typeof options === "function" ? { onStep: options } : options
    if (amount <= 0n) throw new Error("Enter an amount above zero.")
    await this.ensureOnboarded(onStep)

    onStep?.({ key: "encryptAmount" })
    const input = await buildConfidentialAmountInput({
      value: toConfidentialUnits(token, amount),
      owner: this.account,
      aesKey: this.#requireKey(),
    })

    onStep?.({ key: "unshield", symbol: token.underlyingSymbol })
    const broadcastHash = await this.#send(
      token.confidential,
      encodeFunctionData({
        abi: CONFIDENTIAL_TOKEN_ABI,
        functionName: "unwrap",
        args: [this.account, this.account, input.amount, input.data],
      }),
      FALLBACK_GAS.unwrap,
    )
    notifyCaller(onBroadcast, { hash: broadcastHash })
    onStep?.({ key: "confirmUnshield" })
    // No nonce catch-up: it would hold back `onRequestSubmitted`; a later `claimUnwrapped` retries a stale nonce.
    const receipt = await this.#confirm(broadcastHash, { waitForNonce: false })
    const hash = receipt.transactionHash

    const requested = parseEventLogs({
      abi: CONFIDENTIAL_TOKEN_ABI,
      eventName: "UnwrapRequested",
      logs: receipt.logs,
    }).find((log) => isSameAddress(log.address, token.confidential))
    if (!requested) {
      return { hash, status: "timeout", paidAmount: null, payoutHash: null }
    }
    const { unwrapRequestId } = requested.args
    // Before the payout wait: from here on the payout can end up parked, and only this id can claim it.
    notifyCaller(onRequestSubmitted, { hash, unwrapRequestId })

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
        payoutHash: null,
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
      await (await this.publicClient).simulateContract({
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
    const receipt = await this.#confirm(claimHash)
    return receipt.transactionHash
  }

  async #waitForUnwrap(
    token: BubbleToken,
    unwrapRequestId: Hex,
    fromBlock: bigint,
  ): Promise<Omit<UnshieldResult, "hash">> {
    const deadline = Date.now() + UNWRAP_SETTLEMENT_TIMEOUT_MS
    while (Date.now() < deadline) {
      try {
        const publicClient = await this.publicClient
        const [finalized, parked] = await Promise.all([
          publicClient.getContractEvents({
            address: token.confidential,
            abi: CONFIDENTIAL_TOKEN_ABI,
            eventName: "UnwrapFinalized",
            args: { unwrapRequestId },
            fromBlock,
          }),
          publicClient.getContractEvents({
            address: token.confidential,
            abi: CONFIDENTIAL_TOKEN_ABI,
            eventName: "UnwrapParked",
            args: { unwrapRequestId },
            fromBlock,
          }),
        ])
        if (finalized[0]) {
          const paid = finalized[0].args.cleartextAmount ?? 0n
          return paid > 0n
            ? {
                status: "success",
                paidAmount: paid,
                payoutHash: finalized[0].transactionHash ?? null,
              }
            : { status: "failed", paidAmount: paid, payoutHash: null }
        }
        if (parked[0]) {
          return {
            status: "parked",
            paidAmount: parked[0].args.amount ?? null,
            payoutHash: null,
          }
        }
      } catch {
        // The unwrap is already on chain, so a failed poll is not a failed unshield. Load-balanced RPCs (forno) can
        // answer from a node still behind the receipt's block; the next poll catches up.
      }
      await sleep(UNWRAP_POLL_INTERVAL_MS)
    }
    return { status: "timeout", paidAmount: null, payoutHash: null }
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
      receipt = await (await this.publicClient).getTransactionReceipt({ hash })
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
    const block = await (await this.publicClient).getBlock({
      blockNumber: transfer.blockNumber,
    })
    return { ...transfer, timestamp: Number(block.timestamp) }
  }

  /** `GCACL.isPermitted(handle, viewer)`: whether `viewer` may decrypt the encrypted value behind `handle`. */
  async isHandlePermitted(
    handle: bigint | Hex,
    viewer: Address,
  ): Promise<boolean> {
    return (await this.publicClient).readContract({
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
    const permitReceipt = await this.#confirm(permitTxHash, {
      waitForNonce: false,
    })
    return {
      ...info,
      viewer: viewerAddress,
      permitTxHash: permitReceipt.transactionHash,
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
