import { expect, test } from "@playwright/test"
import { Interface } from "ethers"

const ZERO = "0x0000000000000000000000000000000000000000"
const TOKEN = "0x2222222222222222222222222222222222222222"
const chainIds = { fuse: 122, celo: 42220, xdc: 50 } as const
type Chain = keyof typeof chainIds
const fixtureChainNames: Record<Chain, string> = {
  fuse: "Fuse",
  celo: "Celo",
  xdc: "XDC Network",
}
const ABI = new Interface([
  "function tryBlockAndAggregate(bool requireSuccess, (address target, bytes callData)[] calls) view returns (uint256 blockNumber, bytes32 blockHash, (bool success, bytes returnData)[] returnData)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls) view returns ((bool success, bytes returnData)[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
  "function balanceOf(address who) view returns (uint256 balance)",
  "function getWhitelistedRoot(address who) view returns (address)",
  "function getWhitelistedOnChainId(address who) view returns (uint256)",
  "function checkEntitlement(address who) view returns (uint256)",
  "function paused() view returns (bool)",
  "function currentDay() view returns (uint256)",
  "function periodStart() view returns (uint256)",
  "function getDailyStats() view returns (uint256, uint256)",
  "function dailyCyclePool() view returns (uint256)",
])
const hash = "0x" + "1".repeat(64)
const zeroHash = "0x" + "0".repeat(64)
const native = BigInt("2000000000000000000")
const periodStart = Math.floor(Date.now() / 1000) - 3600

function mockContractRead(chain: Chain, data: string): string {
  const decoded = ABI.parseTransaction({ data })
  if (!decoded) throw new Error("Unknown read selector")
  switch (decoded.name) {
    case "tryAggregate":
    case "tryBlockAndAggregate": {
      const calls = Array.from(decoded.args[1]) as unknown as {
        callData: string
      }[]
      const results = calls.map(({ callData }) => {
        try {
          return [true, mockContractRead(chain, callData)]
        } catch {
          return [false, "0x"]
        }
      })
      return ABI.encodeFunctionResult(
        decoded.name,
        decoded.name === "tryAggregate" ? [results] : [1, zeroHash, results],
      )
    }
    case "getEthBalance":
      return ABI.encodeFunctionResult(decoded.name, [native])
    case "balanceOf":
      return ABI.encodeFunctionResult(decoded.name, [12345])
    case "getWhitelistedRoot":
      return ABI.encodeFunctionResult(decoded.name, [decoded.args[0]])
    case "getWhitelistedOnChainId":
      return ABI.encodeFunctionResult(decoded.name, [122])
    case "checkEntitlement":
      return ABI.encodeFunctionResult(decoded.name, [
        chain === "fuse" ? 241 : BigInt("3000000000000000000"),
      ])
    case "paused":
      return ABI.encodeFunctionResult(decoded.name, [false])
    case "currentDay":
      return ABI.encodeFunctionResult(decoded.name, [0])
    case "periodStart":
      return ABI.encodeFunctionResult(decoded.name, [periodStart])
    case "getDailyStats":
      return ABI.encodeFunctionResult(decoded.name, [10, 5])
    case "dailyCyclePool":
      return ABI.encodeFunctionResult(decoded.name, [1000])
    default:
      throw new Error("Unexpected method")
  }
}

test("real wallet home and claim availability recover from failed primary RPCs", async ({
  page,
}, testInfo) => {
  const seen = new Map<string, Set<string>>()
  const forbidden: string[] = []
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "POST, OPTIONS",
  }
  await page.context().route("**/*", async (route) => {
    const req = route.request()
    const { hostname, pathname } = new URL(req.url())
    // All third-party traffic is intercepted. No real chain, faucet, or auth
    // service sees the test account, and no transaction can be submitted.
    if (/topWallet|syncWhitelist/i.test(pathname)) {
      forbidden.push(pathname)
      return route.abort()
    }
    if (hostname === "localhost") {
      if (pathname === "/api/tokens") {
        const tokens = Object.fromEntries(
          Object.entries(chainIds).map(([chain, chainId]) => [
            chainId,
            [
              {
                address: ZERO,
                name: fixtureChainNames[chain as Chain],
                symbol: chain.toUpperCase(),
                decimals: 18,
                priceUSD: "1",
              },
              {
                address: TOKEN,
                name: `${chain} fixture token`,
                symbol: `T${chain.toUpperCase()}`,
                decimals: 2,
                priceUSD: "1",
              },
            ],
          ]),
        )
        return route.fulfill({ json: { tokens } })
      }
      // The rest of the app can render without invoking real backend services.
      if (pathname.startsWith("/api/")) return route.fulfill({ json: [] })
      return route.continue()
    }
    if (hostname === "fonts.googleapis.com") {
      return route.fulfill({
        contentType: "text/css",
        body: '@font-face { font-family: "Inter"; src: local("Arial"); }',
      })
    }
    const match = /^(fuse|celo|xdc)-(primary|fallback)\.rpc\.test$/.exec(
      hostname,
    )
    if (!match) return route.abort()
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors })
    const chain = match[1] as Chain
    const mode = match[2]
    const { id, method, params } = req.postDataJSON()
    const key = `${chain}-${mode}`
    const methods = seen.get(key) ?? new Set<string>()
    methods.add(method)
    seen.set(key, methods)
    if (method.startsWith("eth_send") || method.includes("sign")) {
      forbidden.push(method)
      return route.abort()
    }
    if (mode === "primary") {
      return route.fulfill({
        status: chain === "fuse" ? 500 : 200,
        headers: cors,
        json: {
          jsonrpc: "2.0",
          id,
          error:
            chain === "fuse"
              ? { code: 19, message: "Temporary internal error. Please retry" }
              : {
                  code: -32603,
                  message: "Internal error",
                  data: "Previous overridable world scope was not closed",
                },
        },
      })
    }
    let result: unknown
    switch (method) {
      case "eth_chainId":
        result = `0x${chainIds[chain].toString(16)}`
        break
      case "eth_getBalance":
        result = `0x${native.toString(16)}`
        break
      case "eth_blockNumber":
        result = "0x1234"
        break
      case "eth_estimateGas":
        result = "0x5208"
        break
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        result = "0x3b9aca00"
        break
      case "eth_getBlockByNumber":
        result = {
          hash,
          parentHash: zeroHash,
          number: "0x1234",
          timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`,
          gasLimit: "0x1c9c380",
          gasUsed: "0x0",
          baseFeePerGas: "0x3b9aca00",
          difficulty: "0x0",
          totalDifficulty: "0x0",
          extraData: "0x",
          size: "0x100",
          logsBloom: "0x" + "0".repeat(512),
          miner: ZERO,
          nonce: "0x0000000000000000",
          receiptsRoot: zeroHash,
          stateRoot: zeroHash,
          transactionsRoot: zeroHash,
          sha3Uncles: zeroHash,
          transactions: [],
          uncles: [],
        }
        break
      case "eth_call":
        try {
          result = mockContractRead(chain, params[0].data)
        } catch {
          return route.fulfill({
            headers: cors,
            json: {
              jsonrpc: "2.0",
              id,
              error: { code: 3, message: "execution reverted", data: "0x" },
            },
          })
        }
        break
      default:
        return route.fulfill({
          headers: cors,
          json: {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Unimplemented fixture read" },
          },
        })
    }
    return route.fulfill({
      headers: cors,
      json: { jsonrpc: "2.0", id, result },
    })
  })

  await page.addInitScript(() => {
    localStorage.setItem("ShowWelcomeDialog", "false")
    localStorage.setItem("defaultLoginMethod", JSON.stringify("testlogin"))
    localStorage.setItem("Tracking_Sentry", "denied")
    localStorage.setItem("Tracking_Amplitude", "denied")
    sessionStorage.setItem("gd-claim-view-seen", "true")
    // The app normally attempts an automatic faucet top-up on claim view.
    // Suppress by simulating its ordinary per-chain cooldown.
    for (const chainId of [122, 42220, 50]) {
      localStorage.setItem(
        `goodDollarFaucetLastToppedUtcMs_${chainId}`,
        Date.now().toString(),
      )
    }
  })
  await page.goto("/en?login=master_seed")
  await page.getByRole("button", { name: "Playwright test wallet" }).click()
  await expect(page.getByTestId("wallet-actions")).toBeVisible()
  for (const chain of Object.keys(chainIds)) {
    await expect(
      page.getByText(`${chain} fixture token`, { exact: true }),
    ).toBeVisible()
  }
  await page.screenshot({
    path: testInfo.outputPath("wallet-balances.png"),
    fullPage: true,
  })
  await page.getByRole("link", { name: "GoodDollar" }).click()
  await page.waitForURL(/\/en\/gooddollar/)
  await expect(page.getByText("Ready to claim", { exact: false })).toBeVisible()
  await expect(page.getByText("2.41 G$", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Claim", exact: true }),
  ).toBeEnabled()
  await page.screenshot({
    path: testInfo.outputPath("claim-availability.png"),
    fullPage: true,
  })
  for (const chain of Object.keys(chainIds)) {
    expect(seen.get(`${chain}-primary`)?.has("eth_call")).toBe(true)
    expect(seen.get(`${chain}-fallback`)?.has("eth_call")).toBe(true)
    expect(seen.get(`${chain}-fallback`)?.has("eth_estimateGas")).toBe(true)
  }
  expect(forbidden).toEqual([])
})
