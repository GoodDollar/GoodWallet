import {
  AbstractSigner,
  defineProperties,
  type Provider,
  type TransactionRequest,
  type TypedDataDomain,
  type TypedDataField,
} from "ethers"

import { isSameAddress } from "@/ethers-utils/utils"
import type { EVMSigner } from "@/login"

export class WalletWrapper extends AbstractSigner {
  readonly address!: string

  readonly #signer: EVMSigner
  readonly #assertActive?: () => void

  constructor(
    signer: EVMSigner,
    provider?: null | Provider,
    assertActive?: () => void,
  ) {
    super(provider)

    this.#signer = signer
    this.#assertActive = assertActive
    const address = signer.address
    defineProperties<WalletWrapper>(this, { address })
  }

  async getAddress(): Promise<string> {
    return this.address
  }

  connect(provider: null | Provider): WalletWrapper {
    return new WalletWrapper(this.#signer, provider, this.#assertActive)
  }

  #getActiveSigner() {
    const assertActive = this.#assertActive
    if (!assertActive) return this.#signer
    assertActive()
    return this.#signer.withOperationGuard?.(assertActive) ?? this.#signer
  }

  async signTransaction(tx: TransactionRequest): Promise<string> {
    return this.#getActiveSigner().signTransaction(tx)
  }

  // External wallets broadcast themselves; local keys sign and broadcast here.
  async sendTransactionHash(tx: TransactionRequest): Promise<string> {
    const signer = this.#getActiveSigner()
    if (signer.submitTransaction) {
      // Preserve a `from` supplied by the dApp so the signer can verify it
      // matches the connected account; default to the current address only
      // when `from` is absent. Comparison is case-insensitive (EIP-55).
      if (tx.from && !isSameAddress(String(tx.from), this.address)) {
        throw new Error(
          `Transaction sender ${String(tx.from)} does not match connected account ${this.address}`,
        )
      }
      return await signer.submitTransaction({ ...tx, from: this.address })
    }
    return (await this.sendTransaction(tx)).hash
  }

  async signMessage(message: string | Uint8Array): Promise<string> {
    return this.#getActiveSigner().signMessage(message)
  }

  async signTypedData(
    domain: TypedDataDomain,
    types: Record<string, TypedDataField[]>,
    value: Record<string, unknown>,
  ): Promise<string> {
    return this.#getActiveSigner().signTypedData(domain, types, value)
  }
}
