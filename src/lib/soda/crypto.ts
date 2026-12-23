/**
 * Bubble MPC client-side cryptography on WebCrypto only (wire-compatible with soda-sdk / sodawallet).
 *
 * - A ciphertext block is `AES-ECB(userKey, r) XOR plaintext`, sent with the random `r`. A 256-bit value is two such
 *   blocks: `[ct_high, r_high, ct_low, r_low]` (64 bytes).
 * - Onboarding uses a 2048-bit RSA-OAEP / SHA-256 key pair; the proxy returns the user key as two RSA-encrypted shares
 *   that XOR to the 16-byte AES user key.
 *
 * WebCrypto has no AES-ECB, but ECB of one block equals the first block of AES-CBC with a zero IV.
 */
import { type Address, encodeAbiParameters, type Hex, keccak256 } from "viem"

export const BLOCK_SIZE = 16
const RSA_CIPHERTEXT_SIZE = 256

const subtle = (): SubtleCrypto => {
  const subtleCrypto = globalThis.crypto?.subtle
  if (!subtleCrypto) {
    throw new Error("WebCrypto is not available in this environment")
  }
  return subtleCrypto
}

/** Copies into a fresh ArrayBuffer-backed view, which every WebCrypto call accepts. */
const toBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.slice().buffer as ArrayBuffer

export const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

export const xorBytes = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  if (left.length !== right.length) {
    throw new RangeError("XOR operands differ in length")
  }
  return left.map((byte, index) => byte ^ right[index])
}

export const bytesToBigInt = (bytes: Uint8Array): bigint =>
  bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n)

export const bigIntToBytes = (value: bigint, length: number): Uint8Array => {
  if (value < 0n || value >= 1n << BigInt(length * 8)) {
    throw new RangeError(`Value does not fit in ${length} bytes`)
  }
  const bytes = new Uint8Array(length)
  let rest = value
  for (let index = length - 1; index >= 0; index--) {
    bytes[index] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return bytes
}

export const hexToKeyBytes = (aesKeyHex: string): Uint8Array => {
  const clean = aesKeyHex.startsWith("0x") ? aesKeyHex.slice(2) : aesKeyHex
  if (!/^[0-9a-fA-F]{32}$/.test(clean)) {
    throw new TypeError("The AES user key must be 16 bytes of hex")
  }
  return Uint8Array.from(clean.match(/../g) ?? [], (pair) => parseInt(pair, 16))
}

export const keyBytesToHex = (key: Uint8Array): string =>
  Array.from(key, (byte) => byte.toString(16).padStart(2, "0")).join("")

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export const base64ToBytes = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))

/** AES-128 of one block (ECB), via AES-CBC with a zero IV. */
const aesEncryptBlock = async (
  key: Uint8Array,
  block: Uint8Array,
): Promise<Uint8Array> => {
  if (key.length !== BLOCK_SIZE) {
    throw new RangeError("The AES key must be 128 bits")
  }
  if (block.length !== BLOCK_SIZE) {
    throw new RangeError("The AES block must be 128 bits")
  }
  const cryptoKey = await subtle().importKey(
    "raw",
    toBuffer(key),
    { name: "AES-CBC" },
    false,
    ["encrypt"],
  )
  const output = await subtle().encrypt(
    { name: "AES-CBC", iv: new Uint8Array(BLOCK_SIZE) },
    cryptoKey,
    toBuffer(block),
  )
  return new Uint8Array(output).slice(0, BLOCK_SIZE)
}

/** Encrypts one block (plaintext of at most 16 bytes, left-padded with zeros). */
export const encryptBlock = async (
  key: Uint8Array,
  plaintext: Uint8Array,
): Promise<{ ciphertext: Uint8Array; r: Uint8Array }> => {
  if (plaintext.length > BLOCK_SIZE) {
    throw new RangeError("The plaintext must be 128 bits or smaller")
  }
  const padded = new Uint8Array(BLOCK_SIZE)
  padded.set(plaintext, BLOCK_SIZE - plaintext.length)
  const r = randomBytes(BLOCK_SIZE)
  return { ciphertext: xorBytes(await aesEncryptBlock(key, r), padded), r }
}

export const decryptBlock = async (
  key: Uint8Array,
  r: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> => xorBytes(await aesEncryptBlock(key, r), ciphertext)

/** Encrypts a uint256 as two blocks; returns the two 256-bit words `ciphertextHigh`, `ciphertextLow`. */
export const encryptUint256 = async (
  value: bigint,
  key: Uint8Array,
): Promise<{ ciphertextHigh: bigint; ciphertextLow: bigint }> => {
  const plaintext = bigIntToBytes(value, 32)
  const high = await encryptBlock(key, plaintext.slice(0, BLOCK_SIZE))
  const low = await encryptBlock(key, plaintext.slice(BLOCK_SIZE))
  const packed = new Uint8Array(64)
  packed.set(high.ciphertext, 0)
  packed.set(high.r, 16)
  packed.set(low.ciphertext, 32)
  packed.set(low.r, 48)
  return {
    ciphertextHigh: bytesToBigInt(packed.slice(0, 32)),
    ciphertextLow: bytesToBigInt(packed.slice(32)),
  }
}

/** Decrypts what the proxy returns for a handle: 32 bytes (`ct, r`) or 64 bytes (`ct1, r1, ct2, r2`). */
export const decryptOutput = async (
  output: Uint8Array,
  key: Uint8Array,
): Promise<bigint> => {
  if (output.length === 32) {
    return bytesToBigInt(
      await decryptBlock(key, output.slice(16, 32), output.slice(0, 16)),
    )
  }
  if (output.length === 64) {
    const high = await decryptBlock(
      key,
      output.slice(16, 32),
      output.slice(0, 16),
    )
    const low = await decryptBlock(
      key,
      output.slice(48, 64),
      output.slice(32, 48),
    )
    const joined = new Uint8Array(32)
    joined.set(high, 0)
    joined.set(low, 16)
    return bytesToBigInt(joined)
  }
  throw new RangeError(
    `Unexpected encrypted output length ${output.length}; expected 32 or 64 bytes`,
  )
}

const IT_UINT256_PARAMETERS = [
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
] as const

/**
 * The encrypted amount for the ERC-7984 `(bytes32 amount, bytes data)` overloads (`confidentialTransfer`, `unwrap`):
 * `data = abi.encode(itUint256)` and `amount = keccak256(data)`. `owner` must be the account that sends the call.
 */
export const buildConfidentialAmountInput = async ({
  value,
  owner,
  aesKey,
}: {
  value: bigint
  owner: Address
  aesKey: Uint8Array
}): Promise<{ amount: Hex; data: Hex }> => {
  const ciphertext = await encryptUint256(value, aesKey)
  const data = encodeAbiParameters(IT_UINT256_PARAMETERS, [
    { userAddress: owner, ciphertext },
  ])
  return { amount: keccak256(data), data }
}

/** A fresh RSA-OAEP key pair for onboarding. The private key is non-extractable and never leaves WebCrypto. */
export const generateOnboardingKeyPair = async (): Promise<{
  publicKeySpki: Uint8Array
  privateKey: CryptoKey
}> => {
  const keyPair = await subtle().generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    false,
    ["encrypt", "decrypt"],
  )
  const publicKeySpki = new Uint8Array(
    await subtle().exportKey("spki", keyPair.publicKey),
  )
  return { publicKeySpki, privateKey: keyPair.privateKey }
}

/** XORs the two RSA-encrypted key shares the proxy returns into the 16-byte AES user key. */
export const reconstructUserKey = async (
  privateKey: CryptoKey,
  rsaCiphertexts: Uint8Array,
): Promise<Uint8Array> => {
  if (rsaCiphertexts.length !== RSA_CIPHERTEXT_SIZE * 2) {
    throw new RangeError(
      `Expected two ${RSA_CIPHERTEXT_SIZE}-byte key shares, got ${rsaCiphertexts.length} bytes`,
    )
  }
  const decryptShare = async (share: Uint8Array) =>
    new Uint8Array(
      await subtle().decrypt({ name: "RSA-OAEP" }, privateKey, toBuffer(share)),
    )
  const share0 = await decryptShare(
    rsaCiphertexts.slice(0, RSA_CIPHERTEXT_SIZE),
  )
  const share1 = await decryptShare(rsaCiphertexts.slice(RSA_CIPHERTEXT_SIZE))
  const key = xorBytes(share0, share1)
  if (key.length !== BLOCK_SIZE) {
    throw new RangeError(
      `The reconstructed user key is ${key.length} bytes, not 16`,
    )
  }
  return key
}
