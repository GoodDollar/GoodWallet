// LiFi SDK will be dynamically imported to reduce initial bundle size

import type { Config, CreateConnectorFn } from "@bigmi/client"
import {
  createConfig as createConfigBigmi,
  getConnectorClient,
} from "@bigmi/client"
import {
  bitcoin,
  createClient as createBigmiClient,
  http as HttpBigmi,
} from "@bigmi/core"
import type { SDKClient, SDKProvider } from "@lifi/sdk"
import { proxy, ref } from "valtio"
import { subscribeKey } from "valtio/utils"
import { createWalletClient, custom, type Hex } from "viem"
import {
  base,
  bsc,
  celo,
  fuse,
  mainnet,
  optimism,
  polygon,
  xdc,
} from "viem/chains"

import { getWalletRpcUrls } from "@/chain/provider/EVM/rpcConfiguration"
import {
  getViemWalletClient,
  requestWalletRpc,
} from "@/chain/provider/EVM/viemClients"
import { config } from "@/config"
import { sessionState } from "@/login/context/SessionContext/storage"
import { getReownEip1193Provider } from "@/login/reown"
import type { EVMSigner, ISignerSession } from "@/login/types"

import { bitcoinAdapter } from "./adapters/bitcoinWalletAdapter"
import { createSolanaWallet } from "./adapters/solanaWalletAdapter"
import { getViemAccount } from "./adapters/viemWalletAdapter"

type LifiState =
  | {
      isInitialized: true
      client: SDKClient
      error: null
    }
  | {
      isInitialized: false
      client: null
      error: null | string
    }

export const lifiState = proxy<LifiState>({
  isInitialized: false,
  client: null,
  error: null,
})

const chains = [celo, mainnet, fuse, polygon, bsc, optimism, base, xdc]
const getLifiRpcUrls = () => {
  // LI.FI does its own balance reads during execution, so use the same
  // configured RPCs as the rest of the app instead of public defaults.
  const rpcUrls: Record<number, string[]> = {}
  for (const chain of chains) {
    rpcUrls[chain.id] = getWalletRpcUrls(chain.id)
  }
  for (const [chainId, rpcUrl] of Object.entries(config.solanaRpcsUrls)) {
    if (rpcUrl) rpcUrls[Number(chainId)] = [rpcUrl]
  }
  return rpcUrls
}

// External wallets sign and broadcast through their own provider.
const getExternalWalletClient = async (signer: EVMSigner, chainId?: number) => {
  const assertSessionActive = () => {
    if (sessionState.session?.signer.EVM !== signer) {
      throw new Error("Session changed during swap execution")
    }
  }
  const { provider, chainId: activeChainId } = await getReownEip1193Provider(
    signer.address,
    chainId,
    assertSessionActive,
    requestWalletRpc,
  )
  return createWalletClient({
    account: signer.address as Hex,
    chain: chains.find((chain) => chain.id === activeChainId),
    transport: custom(provider, { retryCount: 0 }),
  })
}

const getEvmProviderOptions = async (signer: EVMSigner) => {
  if (signer.submitTransaction) {
    return {
      getWalletClient: () => getExternalWalletClient(signer),
      switchChain: (chainId: number) =>
        getExternalWalletClient(signer, chainId),
    }
  }

  const account = getViemAccount(signer)
  const walletClient = await getViemWalletClient({
    account,
    chainId: mainnet.id,
  })
  return {
    getWalletClient: async () => walletClient,
    switchChain: async (chainId: number) =>
      getViemWalletClient({ account, chainId }),
  }
}

let initialization = 0
const initializeLifi = async (session: ISignerSession | null) => {
  const generation = ++initialization
  const isCurrent = () =>
    generation === initialization && sessionState.session === session

  lifiState.isInitialized = false
  lifiState.client = null
  lifiState.error = null
  if (!session) return

  const { signer } = session
  try {
    // Dynamically import LiFi SDK to reduce initial bundle size
    const [
      { createClient },
      { EthereumProvider },
      { SolanaProvider },
      { BitcoinProvider },
    ] = await Promise.all([
      import("@lifi/sdk"),
      import("@lifi/sdk-provider-ethereum"),
      import("@lifi/sdk-provider-solana"),
      import("@lifi/sdk-provider-bitcoin"),
    ])
    if (!isCurrent()) return

    const evmProviderOptions = await getEvmProviderOptions(signer.EVM)
    if (!isCurrent()) return
    const providers: SDKProvider[] = [EthereumProvider(evmProviderOptions)]
    if (signer.SOLANA) {
      const wallet = createSolanaWallet(signer.SOLANA)
      providers.push(
        SolanaProvider({
          getWallet: async () => wallet,
        }),
      )
    }
    if (signer.BTC) {
      const connectors: CreateConnectorFn[] = [bitcoinAdapter(signer.BTC)]
      const bigmiConfig = createConfigBigmi({
        chains: [bitcoin],
        connectors,
        ssr: true,
        client({ chain }) {
          return createBigmiClient({
            chain,
            transport: HttpBigmi(),
          })
        },
      }) as Config

      const connector = bigmiConfig.connectors[0]
      if (connector) {
        try {
          await connector.connect()
        } catch (error) {
          if (!isCurrent()) return
          console.error("Failed to connect Bitcoin connector:", error)
        }
        if (!isCurrent()) return
      }

      providers.push(
        BitcoinProvider({
          async getWalletClient() {
            return getConnectorClient(bigmiConfig)
          },
        }),
      )
    }

    const client = createClient({
      apiUrl: config.lifiConfig.apiUrl,
      integrator: "GoodDollar-GoodWallet",
      rpcUrls: getLifiRpcUrls(),
      providers,
    })
    if (!isCurrent()) return

    // ref() prevents valtio from proxying the client (which would break
    // identity checks and mutation of internal SDK state).
    lifiState.client = ref(client)
    lifiState.isInitialized = true
    lifiState.error = null
  } catch (error) {
    if (!isCurrent()) return
    lifiState.client = null
    lifiState.isInitialized = false
    lifiState.error = error instanceof Error ? error.message : "Unknown error"
    return
  }
}

initializeLifi(sessionState.session)
subscribeKey(sessionState, "session", initializeLifi, true)
