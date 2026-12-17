import WalletKit from "@reown/walletkit"
import { Core } from "@walletconnect/core"
import type { SessionTypes } from "@walletconnect/types"
import { getSdkError } from "@walletconnect/utils"
import { proxy, ref } from "valtio"

import manifest from "@/app/manifest"
import { config } from "@/config"
import type { ISigner } from "@/login"
import { getWCUri } from "@/utils/reownAppKitWrapper"

import { setupListeners } from "../requests/RequestHandler"
import { isSessionCompatibleWithSigner } from "../utils/sessionValidation"
import {
  clearPendingLogoutCleanup,
  getWalletConnectLogoutGeneration,
  hasPendingLogoutCleanup,
  waitForWalletConnectApprovals,
} from "./walletConnectLogout"

export { isSessionCompatibleWithSigner }

export const INITIALIZE_WALLET_CONNECT_KEY = "INITIALIZE_WALLET_CONNECT"

type WalletConnectState = {
  walletConnectInstance: WalletKit | "initializing" | undefined
  sessions: SessionTypes.Struct[]
  initializeWalletConnect: (signer: ISigner) => Promise<void>
  refreshSessions: () => void
}

// Listeners resolve the signer per request so a reconnected session is used.
let activeSigner: ISigner | undefined
export const getActiveSigner = () => {
  if (!activeSigner || hasPendingLogoutCleanup()) {
    throw new Error("No active wallet session")
  }
  return activeSigner
}

export const disconnectIncompatibleSessions = async (
  wallet: WalletKit,
  signer: ISigner,
) => {
  const sessions = Object.values(wallet.getActiveSessions())
  const incompatible = sessions.filter(
    (session) => !isSessionCompatibleWithSigner(session, signer),
  )
  if (incompatible.length > 0) {
    await Promise.allSettled(
      incompatible.map((session) =>
        wallet.disconnectSession({
          topic: session.topic,
          reason: getSdkError("USER_DISCONNECTED"),
        }),
      ),
    )
  }
}

let walletKitInitPromise: Promise<WalletKit> | undefined
let initGeneration = 0
let logoutCleanupPromise: Promise<void> | undefined

export const _resetWalletConnectForTesting = () => {
  walletKitInitPromise = undefined
  logoutCleanupPromise = undefined
  initGeneration = 0
  activeSigner = undefined
  clearPendingLogoutCleanup()
}

const disconnectAllSessions = async (wallet: WalletKit) => {
  // An SDK approval may not have published its topic yet. With the logout
  // marker set no new approvals can start, so drain after these settle.
  const approvals = waitForWalletConnectApprovals()
  if (approvals) await approvals

  const attempted = new Set<string>()
  while (true) {
    const topics = Object.keys(wallet.getActiveSessions())
    if (!topics.length) {
      clearPendingLogoutCleanup()
      return
    }

    // Re-read after each pass in case more sessions appeared while disconnecting.
    // If a topic remains after an attempt, keep cleanup pending for the next init.
    const newTopics = topics.filter((topic) => !attempted.has(topic))
    if (!newTopics.length) return
    await Promise.allSettled(
      newTopics.map(async (topic) => {
        attempted.add(topic)
        await wallet.disconnectSession({
          topic,
          reason: getSdkError("USER_DISCONNECTED"),
        })
      }),
    )
  }
}

const initializeWalletConnect = async (signer: ISigner) => {
  if (!config.walletConnectEnabled) {
    return
  }
  const generation = ++initGeneration
  const logoutGeneration = getWalletConnectLogoutGeneration()
  const isCurrent = () =>
    generation === initGeneration &&
    logoutGeneration === getWalletConnectLogoutGeneration() &&
    !hasPendingLogoutCleanup()
  activeSigner = undefined

  if (!walletConnectState.walletConnectInstance) {
    walletKitInitPromise = undefined
  }

  let wallet: WalletKit | undefined
  if (
    walletConnectState.walletConnectInstance &&
    walletConnectState.walletConnectInstance !== "initializing"
  ) {
    wallet = walletConnectState.walletConnectInstance
  } else {
    if (!walletKitInitPromise) {
      walletConnectState.walletConnectInstance = "initializing"
      if (typeof window !== "undefined") {
        sessionStorage.setItem(INITIALIZE_WALLET_CONNECT_KEY, "true")
      }
      walletKitInitPromise = (async () => {
        const core = new Core({
          projectId: config.walletConnectProjectId,
        })

        const { name, description, icons } = manifest()
        if (!name || !icons || !description) {
          throw new Error(
            "manifest is missing required fields for WalletConnect metadata",
          )
        }
        const url = window.location.origin
        const iconUrls = icons.map((icon) => `${url}${icon.src}`)
        const metadata = {
          name,
          description,
          icons: iconUrls,
          url,
        }
        const instance = await WalletKit.init({
          core,
          metadata,
        })
        setupListeners(getActiveSigner, instance, refreshSessions)
        const wcUri = getWCUri()

        if (wcUri) {
          instance.pair({ uri: wcUri })
        }
        walletConnectState.walletConnectInstance = ref(instance)
        return instance
      })()
    }
    try {
      wallet = await walletKitInitPromise
    } catch (e) {
      walletKitInitPromise = undefined
      walletConnectState.walletConnectInstance = undefined
      throw e
    }
  }

  // A newer login can take over signer publication, not the logout obligation.
  if (hasPendingLogoutCleanup()) {
    await flushWalletConnectLogoutCleanup()
  }

  // Restored sessions must not silently rebind to a new signer:
  // disconnect incompatible sessions before the new signer is usable.
  // Check generation first: if this initialization has been superseded by a newer login,
  // return without pruning and without publishing.
  if (!isCurrent()) {
    return
  }

  if (wallet) {
    await disconnectIncompatibleSessions(wallet, signer)
  }

  // Guard signer publication: do not publish if superseded or disconnected during pruning.
  if (isCurrent()) {
    activeSigner = signer
    refreshSessions()
  }
}

const refreshSessions = () => {
  if (
    walletConnectState.walletConnectInstance &&
    walletConnectState.walletConnectInstance !== "initializing"
  ) {
    walletConnectState.sessions = Object.values(
      walletConnectState.walletConnectInstance.getActiveSessions(),
    )
  }
}

export const walletConnectState = proxy<WalletConnectState>({
  walletConnectInstance: undefined,
  sessions: [],
  initializeWalletConnect,
  refreshSessions,
})

export const flushWalletConnectLogoutCleanup = async () => {
  if (!hasPendingLogoutCleanup()) return
  activeSigner = undefined
  const wallet = walletConnectState.walletConnectInstance
  if (!wallet || wallet === "initializing") return

  // Logout and all overlapping initializers wait for the same disconnect pass.
  logoutCleanupPromise ??= disconnectAllSessions(wallet).finally(() => {
    logoutCleanupPromise = undefined
    refreshSessions()
  })
  await logoutCleanupPromise
}
