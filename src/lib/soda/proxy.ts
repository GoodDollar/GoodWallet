import type { Address } from "viem"

import { base64ToBytes, bigIntToBytes, bytesToBase64 } from "./crypto"

const RETRY_DELAY_MS = 3000
const DECRYPT_ATTEMPTS = 10
/** A single proxy request never hangs longer than this (a stalled request kept Private Send on "Confirming…"). */
export const PROXY_REQUEST_TIMEOUT_MS = 20_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The MPC network has not indexed or finished computing the handle yet; asking again later works. */
const isPendingHandleError = (message: string): boolean => {
  const text = message.toLowerCase()
  return (
    text.includes("pending") ||
    text.includes("unknown handle") ||
    text.includes("temporarily unavailable")
  )
}

export class BubbleProxyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = "BubbleProxyError"
  }
}

export type BubbleProxyClient = {
  /** Registers `address` with an RSA public key; returns the two RSA-encrypted shares of the AES user key. */
  onboard(input: {
    rsaPublicKeySpki: Uint8Array
    signature: Uint8Array
    chainId: number
    address: Address
  }): Promise<Uint8Array>
  /** Re-encrypts `handle` under `owner`'s AES user key (the owner must have rights on the handle). */
  encryptToUser(input: {
    handle: bigint
    chainId: number
    owner: Address
  }): Promise<Uint8Array>
}

export const createBubbleProxyClient = (
  baseUrl: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): BubbleProxyClient => {
  const root = baseUrl.replace(/\/+$/, "")

  const post = async <T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<T> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROXY_REQUEST_TIMEOUT_MS)
    try {
      const response = await fetchImpl(`${root}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        // The same-origin rewrite would forward GoodWallet cookies and the Referer to the Soda proxy.
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => "")
        throw new BubbleProxyError(
          text || `Bubble proxy answered ${response.status}`,
          response.status,
        )
      }
      return (await response.json()) as T
    } catch (error) {
      if (controller.signal.aborted) {
        throw new BubbleProxyError("The Bubble proxy request timed out", 504)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async onboard({ rsaPublicKeySpki, signature, chainId, address }) {
      const result = await post<{ rsa_ciphertexts: string }>("/onboard", {
        rsa_public_key: bytesToBase64(rsaPublicKeySpki),
        user_signature: bytesToBase64(signature),
        chain_id: chainId,
        address,
      })
      return base64ToBytes(result.rsa_ciphertexts)
    },

    async encryptToUser({ handle, chainId, owner }) {
      const body = {
        handle: bytesToBase64(bigIntToBytes(handle, 32)),
        chain_id: chainId,
        owner,
      }
      let lastError: unknown
      for (let attempt = 0; attempt < DECRYPT_ATTEMPTS; attempt++) {
        try {
          const result = await post<{ output?: string; outputs?: string[] }>(
            "/encrypt-to-user",
            body,
          )
          const output = result.output ?? result.outputs?.[0]
          if (!output) {
            throw new BubbleProxyError(
              "The Bubble proxy returned no output",
              502,
            )
          }
          return base64ToBytes(output)
        } catch (error) {
          lastError = error
          const message = error instanceof Error ? error.message : String(error)
          if (
            !isPendingHandleError(message) ||
            attempt === DECRYPT_ATTEMPTS - 1
          ) {
            throw error
          }
          await sleep(RETRY_DELAY_MS)
        }
      }
      throw lastError
    },
  }
}
