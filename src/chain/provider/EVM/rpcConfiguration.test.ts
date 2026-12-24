import { expect, it, vi } from "vitest"

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FUSE_RPC_URL = "https://server-rpc.example.test"
})

// Import directly as a server route does; no separate config import/init.
import { getWalletRpcUrls } from "./rpcConfiguration"

it("initializes the configured primary when imported directly on the server", () => {
  expect(getWalletRpcUrls(122)[0]).toBe("https://server-rpc.example.test")
})

it("keeps a configured HTTP primary pinned even on failed reads", async () => {
  const { rpcUrls } = await import("@/ethers-utils/config")
  const original = rpcUrls["122"]
  rpcUrls["122"] = "http://127.0.0.1:8545"
  const calls: string[] = []
  let nonceAttempts = 0
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push(request.url)
      const { id, method } = await request.json()
      if (method === "eth_getTransactionCount") {
        nonceAttempts += 1
        if (nonceAttempts === 1) {
          return Response.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: "Transient nonce failure" },
          })
        }
        return Response.json({ jsonrpc: "2.0", id, result: "0x5" })
      }
      return Response.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: "Local RPC failure" },
      })
    }),
  )
  try {
    const { getViemClient } = await import("./viemClients")
    const client = await getViemClient(122)
    await expect(
      client.getBalance({
        address: "0x1111111111111111111111111111111111111111",
      }),
    ).rejects.toThrow()
    expect(
      await client.getTransactionCount({
        address: "0x1111111111111111111111111111111111111111",
      }),
    ).toBe(5)
    expect(calls).toEqual([
      "http://127.0.0.1:8545/",
      "http://127.0.0.1:8545/",
      "http://127.0.0.1:8545/",
    ])
    expect(nonceAttempts).toBe(2)
  } finally {
    rpcUrls["122"] = original
    vi.unstubAllGlobals()
  }
})
