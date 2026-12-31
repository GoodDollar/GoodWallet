import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  useBroadcastOptions: vi.fn(),
  isPrivateActive: false,
  family: "evm",
}))

vi.mock("@/chain/types", () => ({ EVM_FAMILY: "evm" }))
vi.mock("@/chain/provider/provider", () => ({
  getChainProvider: () => ({ family: mocks.family }),
}))
vi.mock("@/components/Utils/tokenFormat", () => ({
  formatTokenAmount: (amount: string, symbol: string) => `${amount} ${symbol}`,
  formatTokenPrice: (usd: number) => `${usd} USD`,
}))
vi.mock("@/hooks/useTokenBalances", () => ({
  useTokenBalances: () => ({ balances: {}, prices: undefined }),
}))
vi.mock("@/lib/soda/flags", () => ({ BUBBLE_PRIVACY_ENABLED: true }))
vi.mock("@/stores/currencyStore", () => ({
  useSelectedCurrency: () => ({ usdExchangeRate: 1 }),
}))
vi.mock("./evmTransaction", () => ({
  useBroadcastOptions: mocks.useBroadcastOptions,
  useNetworkGasPrice: () => ({ data: undefined }),
  usePrivateSendPlan: () => ({ data: undefined }),
}))
vi.mock("./transaction", () => ({
  useSelectedTokens: () => ({
    selectedToken: { chainId: 1, symbol: "T", decimals: 18 },
    selectedNativeToken: { chainId: 1, symbol: "NAT", decimals: 18 },
    selectedNativeTokenBalance: { amount: "1" },
  }),
  usePrivateSendState: () => ({ isPrivateActive: mocks.isPrivateActive }),
}))

import { useNetworkFee } from "./networkFee"

beforeEach(() => {
  mocks.useBroadcastOptions.mockReset().mockReturnValue({ data: undefined })
  mocks.isPrivateActive = false
  mocks.family = "evm"
})

describe("useNetworkFee: EVM fee estimation", () => {
  it("stays off for a non-EVM send, which has no EVM fees to estimate", () => {
    mocks.family = "bitcoin"

    expect(useNetworkFee()).toMatchObject({ isEvm: false, isLow: false })
    expect(mocks.useBroadcastOptions).toHaveBeenCalledWith(false)
  })

  it("stays off for a public EVM send, whose fee is not priced here", () => {
    expect(useNetworkFee()).toMatchObject({ isEvm: true, feeText: undefined })
    expect(mocks.useBroadcastOptions).toHaveBeenCalledWith(false)
  })

  it("runs for a private send and prices its steps", () => {
    mocks.isPrivateActive = true
    mocks.useBroadcastOptions.mockReturnValue({
      data: { type: 2, maxFeePerGas: 10n ** 9n },
    })

    const fee = useNetworkFee()

    expect(mocks.useBroadcastOptions).toHaveBeenCalledWith(true)
    expect(fee.expectedFee).toBeGreaterThan(0n)
    expect(fee.feeText).toMatch(/^≈ .+ NAT$/)
  })
})
