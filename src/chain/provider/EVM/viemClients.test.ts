import { Contract, Interface } from "ethers"
import { MulticallWrapper } from "ethers-multicall-provider"
import type { Address } from "viem"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/analytics/useAnalytics", () => ({ captureEvent: vi.fn() }))

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_INCLUDE_TESTNET_TOKENS = "true"
})

import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import { getChainProvider } from "@/chain/provider/provider"
import { getFailedTokenAddresses } from "@/chain/types"
import { config } from "@/config"
import { rpcUrls } from "@/ethers-utils/config"
import { ZERO_ADDRESS } from "@/ethers-utils/constants"
import { getEthersProvider } from "@/ethers-utils/ethersProviders"
import type { TokensOfChain } from "@/hooks/useTokenBalances/stores/amountsStore"

import * as alchemy from "./alchemy"
import { getAmounts } from "./multicall"
import {
  DEFAULT_EVM_RPC_FALLBACKS,
  getWalletRpcUrls,
  isAlchemyRpcUrl,
  parseRpcFallbackOverrides,
  resolveRpcUrls,
} from "./rpcConfiguration"
import {
  getTransactionGasFee,
  getViemClient,
  getViemWalletClient,
  requestWalletRpc,
} from "./viemClients"

const account: Address = "0x1111111111111111111111111111111111111111"
const token: Address = "0x2222222222222222222222222222222222222222"
const failingToken = "0x3333333333333333333333333333333333333333"
const identityAddress = "0x4444444444444444444444444444444444444444"
const ubiAddress = "0x5555555555555555555555555555555555555555"
const ABI = new Interface([
  "function tryBlockAndAggregate(bool requireSuccess, (address target, bytes callData)[] calls) view returns (uint256 blockNumber, bytes32 blockHash, (bool success, bytes returnData)[] returnData)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls) view returns ((bool success, bytes returnData)[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
  "function balanceOf(address who) view returns (uint256 balance)",
  "function getWhitelistedRoot(address who) view returns (address)",
  "function getWhitelistedOnChainId(address who) view returns (uint256)",
  "function checkEntitlement(address who) view returns (uint256)",
  "function paused() view returns (bool)",
])
const chainIds = Object.keys(DEFAULT_EVM_RPC_FALLBACKS).map(Number)
const chainByUrl = new Map<string, number>()
const requests: {
  url: string
  chainId: number
  method: string
  data?: string
}[] = []
let failure: "nethermind" | "drpc" | "ok" | "revert" | "all" = "nethermind"
let omitResult = false
let alchemyWorks = false
let alchemyTrackedError = false
let nonceFailsOnce = false
let receiptMissing = false

function mockEthCall(data: string): string {
  const decoded = ABI.parseTransaction({ data })
  if (!decoded) throw new Error("Unexpected call selector")
  switch (decoded.name) {
    case "tryAggregate":
    case "tryBlockAndAggregate": {
      const calls = Array.from(decoded.args[1]) as unknown as {
        target: string
        callData: string
      }[]
      const results = calls.map(({ target, callData }) =>
        target.toLowerCase() === failingToken
          ? [false, "0x"]
          : [true, mockEthCall(callData)],
      )
      if (omitResult) results.pop()
      return ABI.encodeFunctionResult(
        decoded.name,
        decoded.name === "tryBlockAndAggregate"
          ? [BigInt(10), `0x${"0".repeat(64)}`, results]
          : [results],
      )
    }
    case "getEthBalance":
      return ABI.encodeFunctionResult(decoded.name, [
        BigInt("2000000000000000000"),
      ])
    case "balanceOf":
      return ABI.encodeFunctionResult(decoded.name, [BigInt(12345)])
    case "getWhitelistedRoot":
      return ABI.encodeFunctionResult(decoded.name, [account])
    case "getWhitelistedOnChainId":
      return ABI.encodeFunctionResult(decoded.name, [BigInt(122)])
    case "checkEntitlement":
      return ABI.encodeFunctionResult(decoded.name, [BigInt(241)])
    case "paused":
      return ABI.encodeFunctionResult(decoded.name, [false])
    default:
      throw new Error("Unexpected decoded call")
  }
}

beforeAll(() => {
  for (const chainId of chainIds) {
    const primary = `https://chain-${chainId}.primary.test`
    rpcUrls[String(chainId)] = primary
    chainByUrl.set(new URL(primary).href, chainId)
    for (const url of DEFAULT_EVM_RPC_FALLBACKS[chainId]) {
      chainByUrl.set(new URL(url).href, chainId)
    }
  }
  chainByUrl.set("https://eth-mainnet.g.alchemy.com/v2/test", 1)
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init)
      const chainId = chainByUrl.get(req.url)
      if (chainId === undefined) throw new Error(`Unapproved RPC: ${req.url}`)
      const { id, method, params } = await req.json()
      const data = method === "eth_call" ? params[0].data : undefined
      requests.push({ url: req.url, chainId, method, data })
      const primary = new URL(req.url).hostname.endsWith(".primary.test")
      if (method === "alchemy_getTokenBalances") {
        return alchemyWorks
          ? Response.json({
              jsonrpc: "2.0",
              id,
              result: {
                tokenBalances: [
                  {
                    contractAddress: token,
                    tokenBalance: alchemyTrackedError ? null : "0x3039",
                  },
                  {
                    contractAddress: failingToken,
                    tokenBalance: null,
                    error: "Untracked token failed",
                  },
                ],
              },
            })
          : Response.json(
              {
                jsonrpc: "2.0",
                id,
                error: { code: -32603, message: "Internal error" },
              },
              { status: 500 },
            )
      }
      if (method === "eth_sendRawTransaction") {
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: "Ambiguous broadcast error" },
          },
          { status: 500 },
        )
      }
      if (failure === "revert" && method === "eth_call") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: 3, message: "execution reverted", data: "0xdeadbeef" },
        })
      }
      if (nonceFailsOnce && method === "eth_getTransactionCount") {
        nonceFailsOnce = false
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "Transient nonce RPC error" },
        })
      }
      const isAlchemyUrl = isAlchemyRpcUrl(req.url)
      if (
        (primary && failure === "nethermind") ||
        (failure === "all" && !(isAlchemyUrl && alchemyWorks))
      ) {
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: "Internal error",
            data: "System.Reflection.TargetInvocationException: Previous overridable world scope was not closed",
          },
        })
      }
      if (primary && failure === "drpc") {
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: {
              code: 19,
              message: "Temporary internal error. Please retry, trace-id: test",
            },
          },
          { status: 500 },
        )
      }
      if (method === "eth_getTransactionReceipt") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: receiptMissing
            ? null
            : {
                gasUsed: "0x5208",
                effectiveGasPrice: "0x3b9aca00",
              },
        })
      }
      let result: string
      switch (method) {
        case "eth_chainId":
          result = `0x${chainId.toString(16)}`
          break
        case "eth_blockNumber":
          result = "0x10"
          break
        case "eth_getBalance":
          result = "0x2a"
          break
        case "eth_getTransactionCount":
          result = "0x5"
          break
        case "eth_estimateGas":
          result = "0x5208"
          break
        case "eth_call":
          result = mockEthCall(data)
          break
        default:
          throw new Error(`Unexpected method: ${method}`)
      }
      return Response.json({ jsonrpc: "2.0", id, result })
    }),
  )
})

beforeEach(() => {
  requests.length = 0
  failure = "nethermind"
  omitResult = false
  receiptMissing = false
  alchemyWorks = false
  alchemyTrackedError = false
  nonceFailsOnce = false
})

describe("curated EVM fallback", () => {
  it("supports every enabled EVM chain with correct ordered defaults", () => {
    expect([...AVAILABLE_EVM_CHAINS.keys()].sort()).toEqual(chainIds.sort())
    for (const chainId of chainIds) {
      expect(resolveRpcUrls(chainId, undefined)).toEqual(
        DEFAULT_EVM_RPC_FALLBACKS[chainId],
      )
      expect(getWalletRpcUrls(chainId)[0]).toBe(
        `https://chain-${chainId}.primary.test`,
      )
      expect(getWalletRpcUrls(chainId).slice(1)).toEqual(
        DEFAULT_EVM_RPC_FALLBACKS[chainId],
      )
    }
  })

  it("deduplicates, preserves overrides, rejects invalid lists and unknown chains", () => {
    const overrides = parseRpcFallbackOverrides(
      JSON.stringify({
        122: [
          "https://custom.rpc.test",
          "https://custom.rpc.test",
          "http://insecure",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal provider placeholder must be rejected
          "https://bad.invalid/${KEY}",
        ],
        1: [],
        999: ["https://unknown.test"],
        50: "not an array",
      }),
    )
    expect(overrides).toEqual({ 122: ["https://custom.rpc.test"] })
    expect(resolveRpcUrls(122, "https://other.rpc.test", overrides)).toEqual([
      "https://other.rpc.test",
      "https://custom.rpc.test",
    ])
    expect(resolveRpcUrls(122, "https://custom.rpc.test", overrides)).toEqual([
      "https://custom.rpc.test",
    ])
    expect(resolveRpcUrls(122, undefined, overrides)).toEqual([
      DEFAULT_EVM_RPC_FALLBACKS[122][0],
      "https://custom.rpc.test",
    ])
    expect(resolveRpcUrls(50, undefined, overrides)).toEqual(
      DEFAULT_EVM_RPC_FALLBACKS[50],
    )
    expect(parseRpcFallbackOverrides("invalid JSON")).toEqual({})
    expect(() => getWalletRpcUrls(999)).toThrow("not supported")
  })

  it.each(
    chainIds,
  )("fails over on chain %i without crossing chain boundaries", async (chainId) => {
    const client = await getViemClient(chainId)
    expect(await getViemClient(chainId)).toBe(client)
    expect(await client.getChainId()).toBe(chainId)
    expect(await client.getBlockNumber()).toBe(BigInt(16))
    expect(await client.getBalance({ address: account })).toBe(BigInt(42))
    expect(requests.every((r) => r.chainId === chainId)).toBe(true)
    for (const method of ["eth_chainId", "eth_blockNumber", "eth_getBalance"]) {
      const urls = requests.filter((r) => r.method === method).map((r) => r.url)
      expect(urls).toEqual(
        getWalletRpcUrls(chainId)
          .slice(0, 2)
          .map((url) => new URL(url).href),
      )
    }
  })

  it("fails over from the exact dRPC HTTP 500/code 19 error", async () => {
    failure = "drpc"
    const client = await getViemClient(122)
    expect(await client.estimateGas({ account, to: token })).toBe(BigInt(21000))
    expect(requests.map((r) => r.url)).toEqual(
      getWalletRpcUrls(122)
        .slice(0, 2)
        .map((url) => new URL(url).href),
    )
  })

  it("preserves native/ERC-20 amounts and tolerates a failed token subcall", async () => {
    const tokens = new Map([
      [ZERO_ADDRESS, { decimals: 18 }],
      [token, { decimals: 2 }],
      [failingToken, { decimals: 6 }],
    ])
    for (const chainId of [122, 50, 42220, 1, 8453]) {
      const amounts = await getAmounts(chainId, tokens, account)
      expect(Number(amounts.get(ZERO_ADDRESS)?.toString())).toBe(2)
      expect(Number(amounts.get(token)?.toString())).toBe(123.45)
      expect(amounts.has(failingToken)).toBe(false)
    }
  })

  it("uses public multicall first and falls back to Alchemy only when multicall fails", async () => {
    const original = config.rpcUrls[1]
    const originalEthersRpc = rpcUrls["1"]
    const alchemyUrl = "https://eth-mainnet.g.alchemy.com/v2/test"
    config.rpcUrls[1] = alchemyUrl
    rpcUrls["1"] = alchemyUrl
    const native = {
      address: ZERO_ADDRESS,
      chainId: 1,
      decimals: 18,
      name: "Ether",
      symbol: "ETH",
      isEqual: () => false,
    }
    const erc20 = {
      address: token,
      chainId: 1,
      decimals: 2,
      name: "Test token",
      symbol: "TST",
      isEqual: () => false,
    }
    const tokens: TokensOfChain = Object.assign(
      new Map([
        [ZERO_ADDRESS, native],
        [token, erc20],
      ]),
      { native },
    )
    try {
      // Even when ethers-utils rpcUrls["1"] is Alchemy, multicall hits public RPCs first.
      failure = "ok"
      requests.length = 0
      const amounts = await getChainProvider(1).getAmounts(1, tokens, account)
      expect(Number(amounts.get(ZERO_ADDRESS)?.toString())).toBe(2)
      expect(Number(amounts.get(token)?.toString())).toBe(123.45)
      expect(requests.some((r) => r.method === "eth_call")).toBe(true)
      expect(requests.some((r) => r.url === alchemyUrl)).toBe(false)
      expect(
        requests.some((r) => r.method === "alchemy_getTokenBalances"),
      ).toBe(false)
      expect(getFailedTokenAddresses(amounts)).toEqual([])

      // When public multicall fails on all RPCs, fall back to Alchemy.
      failure = "all"
      alchemyWorks = true
      requests.length = 0
      const fallback = await getChainProvider(1).getAmounts(1, tokens, account)
      expect(Number(fallback.get(ZERO_ADDRESS)?.toString())).toBe(4.2e-17)
      expect(Number(fallback.get(token)?.toString())).toBe(123.45)
      expect(
        requests.some((r) => r.method === "alchemy_getTokenBalances"),
      ).toBe(true)
      expect(requests.some((r) => r.method === "eth_getBalance")).toBe(true)
      expect(getFailedTokenAddresses(fallback)).toEqual([])

      // A null/errored tracked token in Alchemy fallback is skipped and recorded as failed.
      alchemyTrackedError = true
      requests.length = 0
      const partialFallback = await getChainProvider(1).getAmounts(
        1,
        tokens,
        account,
      )
      expect(Number(partialFallback.get(ZERO_ADDRESS)?.toString())).toBe(
        4.2e-17,
      )
      expect(partialFallback.has(token)).toBe(false)
      expect(getFailedTokenAddresses(partialFallback)).toEqual([token])
    } finally {
      config.rpcUrls[1] = original
      rpcUrls["1"] = originalEthersRpc
    }
  })

  it("falls back to standard multicall on the configured Alchemy RPC when alchemy_getTokenBalances rejects", async () => {
    const original = config.rpcUrls[1]
    const originalEthersRpc = rpcUrls["1"]
    const alchemyUrl = "https://eth-mainnet.g.alchemy.com/v2/test"
    config.rpcUrls[1] = alchemyUrl
    rpcUrls["1"] = alchemyUrl
    failure = "all"
    alchemyWorks = true
    const native = {
      address: ZERO_ADDRESS,
      chainId: 1,
      decimals: 18,
      name: "Ether",
      symbol: "ETH",
      isEqual: () => false,
    }
    const erc20 = {
      address: token,
      chainId: 1,
      decimals: 2,
      name: "Test token",
      symbol: "TST",
      isEqual: () => false,
    }
    const tokens: TokensOfChain = Object.assign(
      new Map([
        [ZERO_ADDRESS, native],
        [token, erc20],
      ]),
      { native },
    )
    const alchemySpy = vi
      .spyOn(alchemy, "getTokenBalancesWithFailures")
      .mockRejectedValueOnce(new Error("proprietary method unavailable"))
    try {
      requests.length = 0
      const amounts = await getChainProvider(1).getAmounts(1, tokens, account)
      expect(Number(amounts.get(ZERO_ADDRESS)?.toString())).toBe(2)
      expect(Number(amounts.get(token)?.toString())).toBe(123.45)
      expect(
        requests.some((r) => r.url === alchemyUrl && r.method === "eth_call"),
      ).toBe(true)
    } finally {
      alchemySpy.mockRestore()
      config.rpcUrls[1] = original
      rpcUrls["1"] = originalEthersRpc
    }
  })

  it("keeps omitted tokens unresolved during partial Alchemy recovery", async () => {
    const original = config.rpcUrls[1]
    const originalEthersRpc = rpcUrls["1"]
    const alchemyUrl = "https://eth-mainnet.g.alchemy.com/v2/test"
    config.rpcUrls[1] = alchemyUrl
    rpcUrls["1"] = alchemyUrl
    failure = "ok"
    const erc20 = {
      address: token,
      chainId: 1,
      decimals: 2,
      name: "Test token",
      symbol: "TST",
      isEqual: () => false,
    }
    const failingErc20 = {
      address: failingToken,
      chainId: 1,
      decimals: 6,
      name: "Failing token",
      symbol: "FAIL",
      isEqual: () => false,
    }
    const tokens: TokensOfChain = Object.assign(
      new Map([
        [token, erc20],
        [failingToken, failingErc20],
      ]),
      { native: undefined },
    )
    const alchemySpy = vi
      .spyOn(alchemy, "getTokenBalancesWithFailures")
      .mockResolvedValueOnce({
        balances: new Map(),
        failedTokens: [],
        resolvedTokens: [],
      })
    try {
      const amounts = await getChainProvider(1).getAmounts(1, tokens, account)
      expect(Number(amounts.get(token)?.toString())).toBe(123.45)
      expect(getFailedTokenAddresses(amounts)).toEqual([failingToken])
    } finally {
      alchemySpy.mockRestore()
      config.rpcUrls[1] = original
      rpcUrls["1"] = originalEthersRpc
    }
  })

  it("rejects a truncated aggregate instead of misattributing balances", async () => {
    omitResult = true
    await expect(
      getAmounts(122, new Map([[token, { decimals: 2 }]]), account),
    ).rejects.toThrow("Incomplete multicall")
  })

  it("rejects an entirely failed token aggregate", async () => {
    await expect(
      getAmounts(122, new Map([[failingToken, { decimals: 2 }]]), account),
    ).rejects.toThrow("No successful balance reads")
  })

  it("routes real ethers Identity and UBI multicalls through the same fallback", async () => {
    failure = "drpc"
    const provider = MulticallWrapper.wrap(getEthersProvider(122))
    const identity = new Contract(identityAddress, ABI, provider)
    const ubi = new Contract(ubiAddress, ABI, provider)
    const [root, chain, entitlement, paused, native] = await Promise.all([
      identity.getWhitelistedRoot(account),
      identity.getWhitelistedOnChainId(account),
      ubi.checkEntitlement(account),
      ubi.paused(),
      provider.getBalance(account),
    ])
    expect([root, chain, entitlement, paused, native]).toEqual([
      account,
      BigInt(122),
      BigInt(241),
      false,
      BigInt(42),
    ])
    const calls = requests.filter((r) => r.method === "eth_call")
    expect(calls.length).toBeGreaterThan(1)
    expect(
      calls.some((r) => new URL(r.url).hostname === "122.rpc.thirdweb.com"),
    ).toBe(true)
    expect(
      calls.some((r) =>
        r.data?.startsWith(
          ABI.getFunction("tryAggregate")?.selector ?? "invalid",
        ),
      ),
    ).toBe(true)
  })

  it("routes signed broadcasts through viem's default fallback transport", async () => {
    await expect(
      requestWalletRpc(122, {
        method: "eth_sendRawTransaction",
        params: ["0x1234"],
      }),
    ).rejects.toThrow()
    expect(new Set(requests.map((r) => r.url))).toEqual(
      new Set(getWalletRpcUrls(122).map((url) => new URL(url).href)),
    )
    expect(
      requests.every(
        (r) => r.method === "eth_sendRawTransaction" && r.chainId === 122,
      ),
    ).toBe(true)
  })

  it("fails over latest and pending nonces through viem's default fallback transport", async () => {
    const client = await getViemClient(122)
    for (const blockTag of ["latest", "pending"] as const) {
      requests.length = 0
      expect(
        await client.getTransactionCount({ address: account, blockTag }),
      ).toBe(5)
      expect(requests.map((r) => r.url)).toEqual(
        getWalletRpcUrls(122)
          .slice(0, 2)
          .map((url) => new URL(url).href),
      )
      requests.length = 0
      failure = "ok"
      nonceFailsOnce = true
      expect(
        await client.getTransactionCount({ address: account, blockTag }),
      ).toBe(5)
      expect(requests.length).toBeGreaterThanOrEqual(2)
      expect(
        requests.every((r) => r.method === "eth_getTransactionCount"),
      ).toBe(true)
      failure = "nethermind"
    }
  })

  it("preserves 100 successful tokens when the final single-token chunk reverts", async () => {
    const tokens = new Map<string, { decimals: number }>()
    for (let i = 1; i <= 100; i++)
      tokens.set(`0x${i.toString(16).padStart(40, "0")}`, { decimals: 2 })
    tokens.set(failingToken, { decimals: 2 })
    expect((await getAmounts(122, tokens, account)).size).toBe(100)
  })

  it("reads the actual receipt fee and handles unavailable receipts on additional EVM networks", async () => {
    const hash = `0x${"1".repeat(64)}`
    expect(await getTransactionGasFee([hash, 8453])).toBe(
      BigInt(21000000000000),
    )
    receiptMissing = true
    expect(await getTransactionGasFee([hash, 8453])).toBeNull()
  })

  it("preserves revert data through the ethers provider boundary", async () => {
    failure = "revert"
    await expect(
      getEthersProvider(122).call({ to: identityAddress, data: "0x1234" }),
    ).rejects.toMatchObject({ code: "CALL_EXCEPTION", data: "0xdeadbeef" })
    expect(requests.filter((r) => r.method === "eth_call")).toHaveLength(1)
  })

  it("preserves an explicitly configured HTTP primary without public fallback and rejects malformed primaries", () => {
    expect(resolveRpcUrls(122, "http://127.0.0.1:8545")).toEqual([
      "http://127.0.0.1:8545",
    ])
    expect(() => resolveRpcUrls(122, "not an RPC")).toThrow(
      "Invalid primary RPC",
    )
    expect(() => resolveRpcUrls(122, "https://user:pass@rpc.test")).toThrow(
      "Invalid primary RPC",
    )
  })

  it("preserves an explicit caller override rather than switching endpoints", async () => {
    const client = await getViemClient(122, getWalletRpcUrls(122)[0])
    await expect(
      client.getBalance({
        address: account,
      }),
    ).rejects.toThrow()
    expect(requests).toHaveLength(1)
  })

  it("does not attempt other RPCs on an actual contract revert", async () => {
    failure = "revert"
    await expect(
      getAmounts(122, new Map([[token, { decimals: 2 }]]), account),
    ).rejects.toThrow()
    expect(requests).toHaveLength(1)
  })

  it("recovers after all endpoints temporarily fail", async () => {
    failure = "all"
    const client = await getViemClient(122)
    await expect(client.getBalance({ address: account })).rejects.toThrow()
    expect(new Set(requests.map((r) => r.url)).size).toBe(
      getWalletRpcUrls(122).length,
    )
    failure = "ok"
    expect(await client.getBalance({ address: account })).toBe(BigInt(42))
  })

  it("creates wallet clients via viemFallbackClient with default fallback transport", async () => {
    const walletClient = await getViemWalletClient({ account, chainId: 122 })
    expect(await walletClient.getChainId()).toBe(122)
    expect(requests.map((r) => r.url)).toEqual(
      getWalletRpcUrls(122)
        .slice(0, 2)
        .map((url) => new URL(url).href),
    )

    requests.length = 0
    await expect(
      walletClient.request({
        method: "eth_sendRawTransaction",
        params: ["0x1234"],
      }),
    ).rejects.toThrow()
    expect(new Set(requests.map((r) => r.url))).toEqual(
      new Set(getWalletRpcUrls(122).map((url) => new URL(url).href)),
    )
    expect(
      requests.every(
        (r) => r.method === "eth_sendRawTransaction" && r.chainId === 122,
      ),
    ).toBe(true)
  })
})
