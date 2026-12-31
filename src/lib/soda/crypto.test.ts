import { decodeAbiParameters, getAddress, keccak256 } from "viem"
import { describe, expect, it } from "vitest"

import {
  base64ToBytes,
  bigIntToBytes,
  buildConfidentialAmountInput,
  bytesToBase64,
  bytesToBigInt,
  decryptBlock,
  decryptOutput,
  encryptBlock,
  encryptUint256,
  generateOnboardingKeyPair,
  hexToKeyBytes,
  keyBytesToHex,
  randomBytes,
  reconstructUserKey,
  xorBytes,
} from "./crypto"

const KEY = hexToKeyBytes("000102030405060708090a0b0c0d0e0f")
const OTHER_KEY = hexToKeyBytes("ffeeddccbbaa99887766554433221100")
const OWNER = getAddress("0x1111111111111111111111111111111111111111")

const pack = ({
  ciphertextHigh,
  ciphertextLow,
}: {
  ciphertextHigh: bigint
  ciphertextLow: bigint
}) => {
  const out = new Uint8Array(64)
  out.set(bigIntToBytes(ciphertextHigh, 32), 0)
  out.set(bigIntToBytes(ciphertextLow, 32), 32)
  return out
}

const VALUES = [
  ["0", 0n],
  ["small", 12_345n],
  ["2^64-1", 2n ** 64n - 1n],
  ["2^128-1", 2n ** 128n - 1n],
  ["2^128", 2n ** 128n],
  ["2^256-1", 2n ** 256n - 1n],
] as const

describe("encryptUint256 / decryptOutput", () => {
  it.each(VALUES)("round trips %s", async (_, value) => {
    const encrypted = await encryptUint256(value, KEY)
    expect(await decryptOutput(pack(encrypted), KEY)).toBe(value)
  })

  it("is randomized (fresh r per encryption)", async () => {
    const a = await encryptUint256(7n, KEY)
    const b = await encryptUint256(7n, KEY)
    expect(a).not.toEqual(b)
    expect(await decryptOutput(pack(a), KEY)).toBe(7n)
    expect(await decryptOutput(pack(b), KEY)).toBe(7n)
  })

  it.each(VALUES)("does not decrypt %s with a wrong key", async (_, value) => {
    const encrypted = await encryptUint256(value, KEY)
    expect(await decryptOutput(pack(encrypted), OTHER_KEY)).not.toBe(value)
  })

  it("decrypts a 32-byte (single block) output", async () => {
    const { ciphertext, r } = await encryptBlock(KEY, bigIntToBytes(999n, 8))
    const output = new Uint8Array(32)
    output.set(ciphertext, 0)
    output.set(r, 16)
    expect(await decryptOutput(output, KEY)).toBe(999n)
    expect(bytesToBigInt(await decryptBlock(KEY, r, ciphertext))).toBe(999n)
  })

  it("rejects outputs of other lengths", async () => {
    await expect(decryptOutput(new Uint8Array(48), KEY)).rejects.toThrow(
      RangeError,
    )
    await expect(decryptOutput(new Uint8Array(0), KEY)).rejects.toThrow(
      /expected 32 or 64/,
    )
  })

  it("rejects bad key / block sizes and out-of-range values", async () => {
    await expect(encryptUint256(1n, new Uint8Array(15))).rejects.toThrow(
      /128 bits/,
    )
    await expect(encryptBlock(KEY, new Uint8Array(17))).rejects.toThrow(
      RangeError,
    )
    await expect(encryptUint256(2n ** 256n, KEY)).rejects.toThrow(RangeError)
    await expect(encryptUint256(-1n, KEY)).rejects.toThrow(RangeError)
  })

  it("matches the AES-ECB(key, r) XOR plaintext construction (FIPS-197 vector)", async () => {
    // FIPS-197 C.1: AES-128(000102..0f, 00112233..ff) = 69c4e0d86a7b0430d8cdb78070b4c55a
    const r = Uint8Array.from(
      "00112233445566778899aabbccddeeff".match(/../g) ?? [],
      (h) => parseInt(h, 16),
    )
    const plain = await decryptBlock(KEY, r, new Uint8Array(16))
    expect(keyBytesToHex(plain)).toBe("69c4e0d86a7b0430d8cdb78070b4c55a")
  })
})

describe("buildConfidentialAmountInput", () => {
  const PARAMS = [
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

  it("returns amount = keccak256(data) and data = abi.encode(itUint256)", async () => {
    const value = 1_000_000_000_000_000_000n
    const { amount, data } = await buildConfidentialAmountInput({
      value,
      owner: OWNER,
      aesKey: KEY,
    })
    expect(amount).toMatch(/^0x[0-9a-f]{64}$/)
    expect(amount).toBe(keccak256(data))
    // tuple(address, tuple(uint256, uint256)) is static: 3 words.
    expect((data.length - 2) / 2).toBe(96)

    const [decoded] = decodeAbiParameters(PARAMS, data)
    expect(decoded.userAddress).toBe(OWNER)
    expect(await decryptOutput(pack(decoded.ciphertext), KEY)).toBe(value)
  })

  it("produces a fresh handle each time for the same value", async () => {
    const a = await buildConfidentialAmountInput({
      value: 5n,
      owner: OWNER,
      aesKey: KEY,
    })
    const b = await buildConfidentialAmountInput({
      value: 5n,
      owner: OWNER,
      aesKey: KEY,
    })
    expect(a.amount).not.toBe(b.amount)
  })
})

describe("RSA-OAEP onboarding", () => {
  const encryptShare = async (spki: Uint8Array, share: Uint8Array) => {
    const publicKey = await crypto.subtle.importKey(
      "spki",
      spki.slice().buffer as ArrayBuffer,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    )
    return new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "RSA-OAEP" },
        publicKey,
        share.slice().buffer as ArrayBuffer,
      ),
    )
  }

  it("generates a 2048-bit key pair with a non-extractable private key and reconstructs the AES key", async () => {
    const { publicKeySpki, privateKey } = await generateOnboardingKeyPair()
    expect(publicKeySpki.length).toBeGreaterThan(256)
    expect(privateKey.extractable).toBe(false)
    expect(privateKey.algorithm).toMatchObject({
      name: "RSA-OAEP",
      modulusLength: 2048,
    })

    const aesKey = randomBytes(16)
    const share0 = randomBytes(16)
    const share1 = xorBytes(aesKey, share0)
    const ct0 = await encryptShare(publicKeySpki, share0)
    const ct1 = await encryptShare(publicKeySpki, share1)
    expect(ct0.length).toBe(256)

    const joined = new Uint8Array(512)
    joined.set(ct0, 0)
    joined.set(ct1, 256)
    const reconstructed = await reconstructUserKey(privateKey, joined)
    expect(keyBytesToHex(reconstructed)).toBe(keyBytesToHex(aesKey))

    // Wrong length is refused before any decryption.
    await expect(
      reconstructUserKey(privateKey, joined.slice(0, 511)),
    ).rejects.toThrow(/two 256-byte key shares/)

    // Shares of the wrong size are refused.
    const ctBig = await encryptShare(publicKeySpki, randomBytes(32))
    const bad = new Uint8Array(512)
    bad.set(ctBig, 0)
    bad.set(await encryptShare(publicKeySpki, randomBytes(32)), 256)
    await expect(reconstructUserKey(privateKey, bad)).rejects.toThrow(/not 16/)
  }, 30_000)
})

describe("byte helpers", () => {
  it("base64 round trips arbitrary bytes", () => {
    for (const len of [0, 1, 2, 3, 31, 32, 64, 255]) {
      const bytes = randomBytes(len)
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes)
    }
    expect(bytesToBase64(new Uint8Array([0xff, 0x00, 0x10]))).toBe("/wAQ")
    expect(bytesToBase64(new Uint8Array(Buffer.from("hello")))).toBe(
      Buffer.from("hello").toString("base64"),
    )
  })

  it("hex key helpers round trip and validate", () => {
    const hex = "00ff10a0b0c0d0e0f00112233445566a"
    expect(keyBytesToHex(hexToKeyBytes(hex))).toBe(hex)
    expect(keyBytesToHex(hexToKeyBytes(`0x${hex}`))).toBe(hex)
    expect(keyBytesToHex(hexToKeyBytes(hex.toUpperCase()))).toBe(hex)
    expect(() => hexToKeyBytes("abcd")).toThrow(TypeError)
    expect(() => hexToKeyBytes(`${hex}00`)).toThrow(TypeError)
    expect(() => hexToKeyBytes("zz".repeat(16))).toThrow(TypeError)
  })

  it("bigint <-> bytes is big-endian and bounds-checked", () => {
    expect(Array.from(bigIntToBytes(0x0102n, 4))).toEqual([0, 0, 1, 2])
    expect(bytesToBigInt(new Uint8Array([0, 0, 1, 2]))).toBe(0x0102n)
    expect(bytesToBigInt(bigIntToBytes(2n ** 256n - 1n, 32))).toBe(
      2n ** 256n - 1n,
    )
    expect(() => bigIntToBytes(256n, 1)).toThrow(RangeError)
    expect(() => bigIntToBytes(-1n, 1)).toThrow(RangeError)
  })

  it("xorBytes requires equal lengths", () => {
    expect(
      Array.from(xorBytes(new Uint8Array([1, 2]), new Uint8Array([3, 2]))),
    ).toEqual([2, 0])
    expect(() => xorBytes(new Uint8Array(1), new Uint8Array(2))).toThrow(
      RangeError,
    )
  })
})
