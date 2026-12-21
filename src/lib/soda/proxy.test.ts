import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { base64ToBytes, bigIntToBytes, bytesToBase64 } from "./crypto"
import { BubbleProxyError, createBubbleProxyClient } from "./proxy"

const ADDRESS = "0x1111111111111111111111111111111111111111" as const

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
const textResponse = (text: string, status: number) =>
  new Response(text, { status })

const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, call = 0) =>
  JSON.parse((fetchMock.mock.calls[call][1] as RequestInit).body as string)

describe("onboard", () => {
  it("POSTs base64 key + signature with chain_id and address", async () => {
    const shares = new Uint8Array(512).fill(7)
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ rsa_ciphertexts: bytesToBase64(shares) }),
      )
    const client = createBubbleProxyClient("/bubble-celo/", fetchMock)
    const spki = new Uint8Array([1, 2, 3, 250])
    const signature = new Uint8Array(65).fill(9)

    const result = await client.onboard({
      rsaPublicKeySpki: spki,
      signature,
      chainId: 42220,
      address: ADDRESS,
    })

    expect(result).toEqual(shares)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/bubble-celo/onboard")
    expect(init.method).toBe("POST")
    expect(init.headers).toEqual({ "Content-Type": "application/json" })
    expect(init.credentials).toBe("omit")
    expect(init.referrerPolicy).toBe("no-referrer")
    const body = bodyOf(fetchMock)
    expect(body).toEqual({
      rsa_public_key: bytesToBase64(spki),
      user_signature: bytesToBase64(signature),
      chain_id: 42220,
      address: ADDRESS,
    })
    expect(base64ToBytes(body.rsa_public_key)).toEqual(spki)
    expect(base64ToBytes(body.user_signature)).toEqual(signature)
  })

  it("maps HTTP errors to BubbleProxyError with status and body text", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(textResponse("invalid signature", 400))
    const client = createBubbleProxyClient("https://x", fetchMock)
    const promise = client.onboard({
      rsaPublicKeySpki: new Uint8Array(1),
      signature: new Uint8Array(1),
      chainId: 42220,
      address: ADDRESS,
    })
    await expect(promise).rejects.toBeInstanceOf(BubbleProxyError)
    await expect(promise).rejects.toMatchObject({
      message: "invalid signature",
      status: 400,
      name: "BubbleProxyError",
    })
  })

  it("uses a generic message when the error body is empty", async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse("", 502))
    const client = createBubbleProxyClient("https://x", fetchMock)
    await expect(
      client.onboard({
        rsaPublicKeySpki: new Uint8Array(1),
        signature: new Uint8Array(1),
        chainId: 42220,
        address: ADDRESS,
      }),
    ).rejects.toMatchObject({
      message: "Bubble proxy answered 502",
      status: 502,
    })
  })
})

describe("encryptToUser", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("sends the handle as 32 big-endian bytes in base64", async () => {
    const output = new Uint8Array(64).fill(3)
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ output: bytesToBase64(output) }))
    const client = createBubbleProxyClient("https://p.example", fetchMock)
    const handle = 0x1234n

    const result = await client.encryptToUser({
      handle,
      chainId: 42220,
      owner: ADDRESS,
    })

    expect(result).toEqual(output)
    expect(fetchMock.mock.calls[0][0]).toBe("https://p.example/encrypt-to-user")
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.credentials).toBe("omit")
    expect(init.referrerPolicy).toBe("no-referrer")
    const body = bodyOf(fetchMock)
    expect(body).toEqual({
      handle: bytesToBase64(bigIntToBytes(handle, 32)),
      chain_id: 42220,
      owner: ADDRESS,
    })
    expect(base64ToBytes(body.handle)).toHaveLength(32)
  })

  it("accepts the `outputs` array form", async () => {
    const output = new Uint8Array(32).fill(1)
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ outputs: [bytesToBase64(output)] }))
    const client = createBubbleProxyClient("https://p", fetchMock)
    await expect(
      client.encryptToUser({ handle: 1n, chainId: 42220, owner: ADDRESS }),
    ).resolves.toEqual(output)
  })

  it("throws (without retrying) when the proxy returns no output", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}))
    const client = createBubbleProxyClient("https://p", fetchMock)
    await expect(
      client.encryptToUser({ handle: 1n, chainId: 42220, owner: ADDRESS }),
    ).rejects.toMatchObject({
      message: "The Bubble proxy returned no output",
      status: 502,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    "handle is pending",
    "Unknown handle 0x01",
    "Service temporarily unavailable",
  ])("retries after a pending-handle error: %s", async (message) => {
    const output = new Uint8Array(32).fill(5)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(textResponse(message, 500))
      .mockResolvedValueOnce(textResponse(message, 500))
      .mockResolvedValueOnce(jsonResponse({ output: bytesToBase64(output) }))
    const client = createBubbleProxyClient("https://p", fetchMock)
    const promise = client.encryptToUser({
      handle: 9n,
      chainId: 42220,
      owner: ADDRESS,
    })
    await vi.advanceTimersByTimeAsync(2999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(promise).resolves.toEqual(output)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("gives up after 10 pending attempts and surfaces the last error", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => textResponse("still pending", 503))
    const client = createBubbleProxyClient("https://p", fetchMock)
    const promise = client.encryptToUser({
      handle: 9n,
      chainId: 42220,
      owner: ADDRESS,
    })
    const assertion = expect(promise).rejects.toMatchObject({
      message: "still pending",
      status: 503,
    })
    await vi.advanceTimersByTimeAsync(60_000)
    await assertion
    expect(fetchMock).toHaveBeenCalledTimes(10)
  })

  it("does not retry non-pending errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(textResponse("not authorized for handle", 403))
    const client = createBubbleProxyClient("https://p", fetchMock)
    await expect(
      client.encryptToUser({ handle: 9n, chainId: 42220, owner: ADDRESS }),
    ).rejects.toMatchObject({ status: 403 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("retries network errors whose message says pending", async () => {
    const output = new Uint8Array(32).fill(2)
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("request pending"))
      .mockResolvedValueOnce(jsonResponse({ output: bytesToBase64(output) }))
    const client = createBubbleProxyClient("https://p", fetchMock)
    const promise = client.encryptToUser({
      handle: 9n,
      chainId: 42220,
      owner: ADDRESS,
    })
    await vi.advanceTimersByTimeAsync(3000)
    await expect(promise).resolves.toEqual(output)
  })

  it("rejects handles wider than 256 bits before calling the proxy", async () => {
    const fetchMock = vi.fn()
    const client = createBubbleProxyClient("https://p", fetchMock)
    await expect(
      client.encryptToUser({
        handle: 2n ** 256n,
        chainId: 42220,
        owner: ADDRESS,
      }),
    ).rejects.toThrow(RangeError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
