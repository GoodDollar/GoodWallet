import Identity from "@gooddollar/goodprotocol/artifacts/abis/IdentityV2.min.json"
import { Contract } from "ethers"
import { MulticallWrapper } from "ethers-multicall-provider"
import { proxy } from "valtio"
import { subscribeKey } from "valtio/utils"
import { type Address, zeroAddress } from "viem"

import { CELO_CHAIN_ID, FUSE_CHAIN_ID, XDC_CHAIN_ID } from "@/chain/chain-ids"
import { config } from "@/config"
import { getEthersProvider } from "@/ethers-utils"
import { sessionState } from "@/login/context/SessionContext/storage"

import { configureContracts } from "../config"
import { getG$ContractAddress } from "../contracts/pool"
import { type ChainId, GOODDOLLAR_NETS } from "../types"
import { errorState, loadingState } from "./utils"

type ValidState = {
  isLoading: false
  isError: false
  isWhitelisted: boolean
  whitelistedOnChainOrDefault: number
  whitelistedRoot: Address
}

export type IdentityState = typeof loadingState | typeof errorState | ValidState

configureContracts(config.g$claim.contracts)
export const identityStore = proxy<Record<ChainId, IdentityState>>({
  [FUSE_CHAIN_ID]: loadingState,
  [CELO_CHAIN_ID]: loadingState,
  [XDC_CHAIN_ID]: loadingState,
})

const inFlight = new Map<ChainId, { address: string; queued: boolean }>()
const RETRY_INTERVAL_MS = 30_000

const refresh = async (
  chainId: ChainId,
  address: string | undefined,
  explicit = false,
  queueIfBusy = explicit,
) => {
  if (!address) {
    inFlight.delete(chainId)
    identityStore[chainId] = errorState
    return
  }
  const previous = inFlight.get(chainId)
  if (previous?.address === address) {
    // A user-driven refresh needs a fresh observation, but not a loading reset.
    if (queueIfBusy) previous.queued = true
    if (explicit) identityStore[chainId] = loadingState
    return
  }
  if (explicit) identityStore[chainId] = loadingState
  const attempt = { address, queued: false }
  inFlight.set(chainId, attempt)
  const isCurrent = () =>
    inFlight.get(chainId) === attempt &&
    !attempt.queued &&
    sessionState.addresses?.get("EVM") === address
  try {
    const provider = MulticallWrapper.wrap(getEthersProvider(chainId))
    const contractAddress = getG$ContractAddress(chainId, "Identity")
    const contract = new Contract(contractAddress, Identity.abi, provider)
    const [whitelistedRoot, whitelistedOnChainOrDefault] = await Promise.all([
      contract.getWhitelistedRoot(address) as Promise<Address>,
      contract.getWhitelistedOnChainId(address) as Promise<bigint>,
    ])
    if (!isCurrent()) return
    identityStore[chainId] = {
      isLoading: false,
      isError: false,
      whitelistedRoot,
      isWhitelisted: whitelistedRoot !== zeroAddress,
      whitelistedOnChainOrDefault: Number(whitelistedOnChainOrDefault),
    }
  } catch (e) {
    console.log("IdentityStore error", e)
    if (isCurrent()) identityStore[chainId] = errorState
  } finally {
    if (inFlight.get(chainId) === attempt) {
      inFlight.delete(chainId)
      if (attempt.queued && sessionState.addresses?.get("EVM") === address)
        void refresh(chainId, address)
    }
  }
}

export const refreshIdentityStore = (explicit = true) => {
  const address = sessionState.addresses?.get("EVM")
  for (const chainId of GOODDOLLAR_NETS) {
    refresh(chainId, address, explicit, true)
  }
}

subscribeKey(sessionState, "addresses", () => {
  // Never let a previous session's whitelist state authorize the new account.
  for (const chainId of GOODDOLLAR_NETS) identityStore[chainId] = loadingState
  inFlight.clear()
  refreshIdentityStore(false)
})

// Failed identity RPC reads previously stayed in an error state until the
// user re-opened the claim page. Retry only failing chains, only in a visible
// browser with an active wallet, and never overlap in-flight requests.
if (typeof window !== "undefined") {
  setInterval(() => {
    if (document.visibilityState !== "visible") return
    const address = sessionState.addresses?.get("EVM")
    if (!address) return
    for (const chainId of GOODDOLLAR_NETS) {
      const identity = identityStore[chainId]
      if (!identity.isLoading && identity.isError) {
        void refresh(chainId, address)
      }
    }
  }, RETRY_INTERVAL_MS)
}

refreshIdentityStore(false)
