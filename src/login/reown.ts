import { type CreateAppKit, createAppKit } from "@reown/appkit"
import { EthersAdapter } from "@reown/appkit-adapter-ethers"
import { Lock } from "async-await-mutex-lock"
import {
  BrowserProvider,
  type Eip1193Provider,
  type JsonRpcSigner,
  type TransactionRequest,
} from "ethers"

import manifest from "@/app/manifest"
import { CELO_CHAIN_ID } from "@/chain/chain-ids"
import { AVAILABLE_EVM_CHAINS } from "@/chain/chains"
import type { Chain } from "@/chain/types"
import { config } from "@/config"

import { sessionState } from "./context/SessionContext/state"
import type { EVMSigner, ISignerSession } from "./types"

type GetReownSessionOptions = {
  interactive?: boolean
  expectedAddress?: string
}

type AppKit = ReturnType<typeof createAppKit>

export class ReownConnectionCancelledError extends Error {
  constructor() {
    super("Wallet connection was cancelled")
    this.name = "ReownConnectionCancelledError"
  }
}

let appKitPromise: Promise<AppKit> | undefined
let appKitInstance: AppKit | undefined
// Logout disconnects without being awaited; a new connection must wait for it,
// otherwise the late "disconnected" event would end the freshly created session.
let pendingDisconnect: Promise<void> | undefined
// A hung disconnect (relay offline, unresponsive wallet) must not block login forever.
const DISCONNECT_WAIT_TIMEOUT_MS = 3000

// A wallet-operation lock serialises the ensureChain → sign/submit sequence so
// concurrent operations (e.g. parallel claims) cannot interleave chain switches.
// The lock key is a constant string because there is only one connected wallet
// at a time and all signing shares a single EIP-1193 provider.
const CHAIN_OP_LOCK_KEY = "reown"
const chainOpLock = new Lock<string>()

const getMetadata = () => {
  const { name, description, icons } = manifest()
  const url =
    typeof window !== "undefined" ? window.location.origin : "http://localhost"

  return {
    name: name ?? "GoodWallet",
    description:
      description ?? "Claim UBI and exchange cryptocurrencies with GoodWallet",
    url,
    icons: (icons ?? []).map((icon) => `${url}${icon.src}`),
  }
}

type AppKitNetwork = CreateAppKit["networks"][number]

// Plain fields only: AppKit bundles its own viem, so fee/formatter types differ.
const toAppKitNetwork = ({
  id,
  name,
  nativeCurrency,
  rpcUrls,
  blockExplorers,
  testnet,
}: Chain): AppKitNetwork => ({
  id,
  name,
  nativeCurrency,
  rpcUrls,
  blockExplorers,
  testnet,
})

const getNetworks = () => {
  const [first, ...rest] = Array.from(AVAILABLE_EVM_CHAINS.values()).map(
    toAppKitNetwork,
  )
  if (!first) {
    throw new Error("No EVM networks available")
  }
  const networks: CreateAppKit["networks"] = [first, ...rest]
  return {
    networks,
    defaultNetwork:
      networks.find((network) => network.id === CELO_CHAIN_ID) ?? first,
  }
}

// Connect Wallet login needs both its feature flag and a configured Reown project.
export const isExistingWalletLoginEnabled = () =>
  config.enabledLoginOptions.existingWallet && config.walletConnectEnabled

const getAppKit = async (): Promise<AppKit> => {
  if (typeof window === "undefined") {
    throw new Error("Reown login is only available in browser")
  }

  // Gate every entry point (login and stored-session restore), not just the button.
  if (!isExistingWalletLoginEnabled()) {
    throw new Error("Connect Wallet login is not enabled")
  }

  appKitPromise ??= (async () => {
    appKitInstance ??= createAppKit({
      adapters: [new EthersAdapter()],
      projectId: config.walletConnectProjectId,
      metadata: getMetadata(),
      ...getNetworks(),
    })
    await appKitInstance.ready()
    return appKitInstance
  })().catch((error) => {
    // AppKit caches its init promise on the instance, so a failed instance would
    // keep rejecting. Drop both so a later attempt builds a fresh instance.
    appKitPromise = undefined
    appKitInstance = undefined
    throw error
  })

  return appKitPromise
}

type WaitOptions = {
  timeoutMs: number
  cancelOnModalClose?: boolean
  signal?: AbortSignal
}

const MODAL_CLOSE_GRACE_MS = 1500

const waitForConnectedAddress = (
  appKit: AppKit,
  { timeoutMs, cancelOnModalClose = false, signal }: WaitOptions,
): Promise<string | null> => {
  const currentAddress = appKit.getAddress("eip155")
  if (currentAddress) {
    return Promise.resolve(currentAddress)
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const cleanups: Array<() => void> = []
    const track = (cleanup: () => void) => {
      if (settled) cleanup()
      else cleanups.push(cleanup)
    }
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      for (const cleanup of cleanups) cleanup()
      settle()
    }

    const timeout = setTimeout(() => finish(() => resolve(null)), timeoutMs)
    track(() => clearTimeout(timeout))

    track(
      appKit.subscribeAccount((state) => {
        const address = state.address
        if (state.isConnected && address) {
          finish(() => resolve(address))
        }
      }, "eip155"),
    )

    if (cancelOnModalClose) {
      let wasOpen = false
      track(
        appKit.subscribeState((state) => {
          if (state.open) {
            wasOpen = true
            return
          }
          if (!wasOpen) return
          // The account update can land shortly after the modal closes.
          const grace = setTimeout(() => {
            const address = appKit.getAddress("eip155")
            finish(() =>
              address
                ? resolve(address)
                : reject(new ReownConnectionCancelledError()),
            )
          }, MODAL_CLOSE_GRACE_MS)
          track(() => clearTimeout(grace))
        }),
      )
    }

    if (signal) {
      const onAbort = () => finish(() => reject(signal.reason))
      signal.addEventListener("abort", onAbort, { once: true })
      track(() => signal.removeEventListener("abort", onAbort))
    }
  })
}

const connectAddress = async (appKit: AppKit, interactive: boolean) => {
  const restoredAddress = await waitForConnectedAddress(appKit, {
    timeoutMs: interactive ? 1000 : 15000,
  })
  if (restoredAddress || !interactive) {
    return restoredAddress
  }

  const controller = new AbortController()
  const connected = waitForConnectedAddress(appKit, {
    timeoutMs: 120000,
    cancelOnModalClose: true,
    signal: controller.signal,
  })
  try {
    await appKit.open({ view: "Connect", namespace: "eip155" })
  } catch (error) {
    connected.catch(() => undefined)
    controller.abort(error)
    throw error
  }
  return await connected
}

const isSameAddress = (a?: string, b?: string) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

const getWalletSigner = async (
  appKit: AppKit,
  address: string,
  assertActive: () => void,
) => {
  if (!isSameAddress(appKit.getAddress("eip155"), address)) {
    throw new Error("Connected wallet account changed. Please reconnect.")
  }
  const walletProvider = appKit.getProvider<Eip1193Provider>("eip155")
  if (!walletProvider) {
    throw new Error("Connected provider not available")
  }
  // A fresh provider avoids ethers "network changed" errors after switching.
  return await new BrowserProvider(
    {
      request(args) {
        // Ethers can await gas estimates or other preparation before sending.
        if (
          walletSigningMethods.has(args.method) ||
          args.method === "eth_requestAccounts"
        ) {
          assertActive()
        }
        return walletProvider.request(args)
      },
    },
    "any",
  ).getSigner(address)
}

const ensureChain = async (
  appKit: AppKit,
  chainId: bigint | number | string | null | undefined,
) => {
  if (chainId === null || chainId === undefined) return
  const targetChainId = Number(chainId)
  if (Number(appKit.getChainId()) === targetChainId) return

  const chain = AVAILABLE_EVM_CHAINS.get(targetChainId)
  if (!chain) {
    throw new Error(`Chain ${targetChainId} is not supported`)
  }
  await appKit.switchNetwork(toAppKitNetwork(chain), { throwOnFailure: true })
  if (Number(appKit.getChainId()) !== targetChainId) {
    throw new Error(`Please switch your wallet to ${chain.name}`)
  }
}

const waitForPendingDisconnect = async (): Promise<void> => {
  if (!pendingDisconnect) return
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const disconnectTimeout = new Promise<void>((resolve) => {
    timeoutId = setTimeout(resolve, DISCONNECT_WAIT_TIMEOUT_MS)
  })
  try {
    await Promise.race([pendingDisconnect, disconnectTimeout])
  } finally {
    clearTimeout(timeoutId)
  }
}

export const getReownSession = async (
  sessionOrigin: string,
  authProvider: string,
  options: GetReownSessionOptions = {},
): Promise<ISignerSession> => {
  const { interactive = true, expectedAddress } = options
  await waitForPendingDisconnect()
  const appKit = await getAppKit()
  const connectedAddress = await connectAddress(appKit, interactive)

  if (!connectedAddress) {
    throw new Error("Wallet connection was not completed")
  }

  if (expectedAddress && !isSameAddress(connectedAddress, expectedAddress)) {
    throw new Error("Connected wallet does not match the previous session")
  }

  if (!appKit.getProvider<Eip1193Provider>("eip155")) {
    throw new Error("Connected provider not available")
  }

  const assertSessionActive = () => {
    if (sessionState.session !== session) {
      throw new Error("GoodWallet session changed. Please reconnect.")
    }
  }

  const withWalletSigner = async <T>(
    assertActive: () => void,
    run: (signer: JsonRpcSigner) => Promise<T>,
    chainId?: TransactionRequest["chainId"],
  ): Promise<T> => {
    // Hold the lock through the full switch → sign/submit sequence.
    await chainOpLock.acquire(CHAIN_OP_LOCK_KEY)
    try {
      assertActive()
      if (chainId != null) {
        await ensureChain(appKit, chainId)
        assertActive()
      }
      const signer = await getWalletSigner(
        appKit,
        connectedAddress,
        assertActive,
      )
      assertActive()
      return await run(signer)
    } finally {
      chainOpLock.release(CHAIN_OP_LOCK_KEY)
    }
  }

  const createSigner = (assertActive: () => void): EVMSigner => ({
    address: connectedAddress,
    signMessage: (message) =>
      withWalletSigner(assertActive, (signer) => signer.signMessage(message)),
    signTypedData: (domain, types, value) =>
      withWalletSigner(
        assertActive,
        (signer) => signer.signTypedData(domain, types, value),
        domain.chainId,
      ),
    signTransaction: async () => {
      throw new Error("Connected wallets cannot sign raw transactions")
    },
    submitTransaction: (request) =>
      // The request is forwarded as-is: callers that want the wallet to own the
      // nonce omit it, while a dApp-chosen nonce (replace/cancel) is preserved.
      withWalletSigner(
        assertActive,
        (signer) => signer.sendUncheckedTransaction(request),
        request.chainId,
      ),
    withOperationGuard: (assertOperationActive) =>
      createSigner(() => {
        assertActive()
        assertOperationActive()
      }),
  })

  const session: ISignerSession = {
    type: "REOWN",
    sessionOrigin,
    authProvider,
    address: connectedAddress,
    userName: connectedAddress,
    signer: { EVM: createSigner(assertSessionActive) },
  }
  return session
}

// Wallet RPCs that can sign or broadcast, including LI.FI approvals,
// permits, batches, and viem's wallet_sendTransaction fallback.
const walletSigningMethods = new Set([
  "eth_sendTransaction",
  "wallet_sendTransaction",
  "wallet_sendCalls",
  "eth_signTypedData_v4",
  "personal_sign",
])

// Return a chain-bound provider for LiFi. Acquiring a client does not reserve
// the wallet until submission; each signing RPC must switch again under lock.
export const getReownEip1193Provider = async (
  address: string,
  chainId: number | undefined,
  assertSessionActive: () => void,
  chainRequest: (
    chainId: number,
    args: Parameters<Eip1193Provider["request"]>[0],
  ) => Promise<unknown>,
) => {
  const appKit = await getAppKit()
  const getProvider = () => {
    assertSessionActive()
    if (!isSameAddress(appKit.getAddress("eip155"), address)) {
      throw new Error("Connected wallet account changed. Please reconnect.")
    }
    const provider = appKit.getProvider<Eip1193Provider>("eip155")
    if (!provider) {
      throw new Error("Connected provider not available")
    }
    return provider
  }

  let targetChainId: number
  await chainOpLock.acquire(CHAIN_OP_LOCK_KEY)
  try {
    assertSessionActive()
    await ensureChain(appKit, chainId)
    getProvider()
    targetChainId = Number(appKit.getChainId())
  } finally {
    chainOpLock.release(CHAIN_OP_LOCK_KEY)
  }

  const provider: Eip1193Provider = {
    async request(args) {
      if (walletSigningMethods.has(args.method)) {
        await chainOpLock.acquire(CHAIN_OP_LOCK_KEY)
        try {
          assertSessionActive()
          await ensureChain(appKit, targetChainId)
          return await getProvider().request(args)
        } finally {
          chainOpLock.release(CHAIN_OP_LOCK_KEY)
        }
      }
      switch (args.method) {
        case "eth_chainId":
          return `0x${targetChainId.toString(16)}`
        case "eth_accounts":
        case "wallet_getCapabilities":
        case "wallet_getCallsStatus":
          return await getProvider().request(args)
        default:
          // Chain reads go to the intended RPC even if the wallet has moved.
          return await chainRequest(targetChainId, args)
      }
    },
  }
  return { provider, chainId: targetChainId }
}

// Calls onChange when the wallet switches account or disconnects.
// onAccountChanged is invoked when a different account is connected.
// onDisconnected is invoked when the wallet is explicitly disconnected.
export const watchReownAccount = (
  address: string,
  onAccountChanged: () => void,
  onDisconnected: () => void,
): (() => void) => {
  if (!appKitInstance) {
    return () => undefined
  }
  return appKitInstance.subscribeAccount((state) => {
    if (state.status === "connecting" || state.status === "reconnecting") {
      return
    }
    if (state.isConnected) {
      if (!isSameAddress(state.address, address)) {
        onAccountChanged()
      }
    } else if (state.status === "disconnected") {
      onDisconnected()
    }
  }, "eip155")
}

export const disconnectReown = async (): Promise<void> => {
  if (!appKitInstance) {
    return
  }

  const disconnecting = appKitInstance.disconnect("eip155")
  // Failures are reported to the caller below; waiters only need it to settle.
  pendingDisconnect = disconnecting.then(
    () => undefined,
    () => undefined,
  )
  await disconnecting
}
