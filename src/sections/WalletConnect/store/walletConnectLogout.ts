const PENDING_LOGOUT_KEY = "WALLET_CONNECT_LOGOUT_PENDING"

let logoutGeneration = 0
let pendingLogoutCleanup = false
const inFlightApprovals = new Set<Promise<unknown>>()

export const getWalletConnectLogoutGeneration = () => logoutGeneration

export const hasPendingLogoutCleanup = () => {
  if (pendingLogoutCleanup) return true
  try {
    return globalThis.localStorage?.getItem(PENDING_LOGOUT_KEY) === "true"
  } catch {
    return false
  }
}

const setPendingLogoutCleanup = (pending: boolean) => {
  pendingLogoutCleanup = pending
  try {
    if (pending) {
      globalThis.localStorage?.setItem(PENDING_LOGOUT_KEY, "true")
    } else {
      globalThis.localStorage?.removeItem(PENDING_LOGOUT_KEY)
    }
  } catch {
    // Keep the in-memory guard if browser storage is unavailable.
  }
}

export const clearPendingLogoutCleanup = () => setPendingLogoutCleanup(false)

export const trackWalletConnectApproval = async <T>(
  approve: () => Promise<T>,
) => {
  // Register before entering the SDK, which can store a topic even if approval
  // eventually rejects. The caller rechecks its session when approve runs.
  const approval = Promise.resolve().then(approve)
  inFlightApprovals.add(approval)
  try {
    return await approval
  } finally {
    inFlightApprovals.delete(approval)
  }
}

export const waitForWalletConnectApprovals = () =>
  inFlightApprovals.size ? Promise.allSettled(inFlightApprovals) : undefined

export const disconnectAllWalletConnectSessions = async () => {
  // Record logout before the lazy import. WalletKit can restore sessions from
  // browser storage even if this page never initialized it or is reloaded.
  logoutGeneration++
  setPendingLogoutCleanup(true)
  const { flushWalletConnectLogoutCleanup } = await import(
    "./walletConnectStore"
  )
  await flushWalletConnectLogoutCleanup()
}
