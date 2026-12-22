import { formatJsonRpcError, type JsonRpcResponse } from "@json-rpc-tools/utils"
import type WalletKit from "@reown/walletkit"
import type { SignClientTypes } from "@walletconnect/types"
import {
  buildApprovedNamespaces,
  buildAuthObject,
  getSdkError,
  populateAuthPayload,
} from "@walletconnect/utils"

import { AnalyticsEventTypes } from "@/analytics/types"
import { captureEvent } from "@/analytics/useAnalytics"
import { AVAILABLE_CHAINS } from "@/chain/chains"
import { getChainProvider } from "@/chain/provider/provider"
import type { ISigner } from "@/login/types"
import { getCloseAfterWCAction } from "@/utils/reownAppKitWrapper"

import {
  BIP122_MAINNET_CAIP2,
  BIP122_SIGNING_METHODS,
  BIP122_TESTNET_CAIP2,
} from "../data/BIP122Data"
import { EIP155_CHAINS, EIP155_SIGNING_METHODS } from "../data/EIP155Data"
import { EIP5792_METHODS } from "../data/EIP5792Data"
import { SOLANA_SIGNING_METHODS } from "../data/SolanaData"
import { openWalletConnectDialog } from "../store/walletConnectDialogStore"
import {
  getWalletConnectLogoutGeneration,
  trackWalletConnectApproval,
} from "../store/walletConnectLogout"
import { getInternalChainId, getNamespaceChains } from "../utils/HelperUtils"
import { isSessionCompatibleWithSigner } from "../utils/sessionValidation"
import {
  getEip155Methods,
  getSupportedNamespaces,
  isExternalWallet,
} from "../utils/supportedNamespaces"
import { WalletWrapper } from "../utils/WalletWrapper"
import { approveBIP122Request } from "./BIP122RequestHandlerUtil"
import { approveEIP155Request } from "./EIP155RequestHandlerUtil"
import { approveEIP5792Request } from "./EIP5792RequestHandlerUtil"
import { approveSolanaRequest } from "./SolanaRequestHandlerUtil"

export { getEip155Methods, getSupportedNamespaces, isExternalWallet }

export const setupListeners = (
  getSigner: () => ISigner,
  walletConnectInstance: WalletKit,
  refreshSessions: () => void,
) => {
  const getSignerScope = () => {
    const signer = getSigner()
    const generation = getWalletConnectLogoutGeneration()
    const isActive = () => {
      if (generation !== getWalletConnectLogoutGeneration()) return false
      try {
        return getSigner() === signer
      } catch {
        return false
      }
    }
    const assertActive = () => {
      if (!isActive()) throw new Error(getSdkError("USER_DISCONNECTED").message)
    }
    return { signer, isActive, assertActive }
  }

  const onSessionProposal = async (
    proposal: SignClientTypes.EventArguments["session_proposal"],
  ) => {
    let signerScope: ReturnType<typeof getSignerScope>
    try {
      signerScope = getSignerScope()
    } catch {
      try {
        await walletConnectInstance.rejectSession({
          id: proposal.id,
          reason: getSdkError("USER_REJECTED"),
        })
      } catch (error) {
        console.error("Failed to reject session proposal", error)
      }
      return
    }
    const { signer, isActive, assertActive } = signerScope
    const requiredChainIds: string[] = []
    const optionalChainIds: string[] = []
    const methods: string[] = []
    Object.entries(proposal.params.requiredNamespaces ?? {}).forEach(
      ([nsKey, namespaces]) => {
        requiredChainIds.push(...getNamespaceChains(nsKey, namespaces))
        methods.push(...namespaces.methods)
      },
    )
    Object.entries(proposal.params.optionalNamespaces ?? {}).forEach(
      ([nsKey, namespaces]) => {
        optionalChainIds.push(...getNamespaceChains(nsKey, namespaces))
        methods.push(...namespaces.methods)
      },
    )

    const safeIsChainSupported = (chainId: string) => {
      try {
        const internalChainId = getInternalChainId(chainId)
        const family = AVAILABLE_CHAINS.get(internalChainId)?.family
        return !!family && !!signer[family]
      } catch {
        return false
      }
    }

    const chainIds = [...requiredChainIds, ...optionalChainIds]
    const supportedChains = chainIds.filter(safeIsChainSupported)
    const nonSupportedChains = requiredChainIds.filter(
      (chain) => !safeIsChainSupported(chain),
    )

    if (nonSupportedChains.length > 0 || supportedChains.length === 0) {
      const walletNote = isExternalWallet(signer)
        ? "Connected wallets support EVM networks only. "
        : ""
      openWalletConnectDialog({
        type: "error",
        errorText:
          supportedChains.length === 0
            ? `${walletNote}No supported chain found in request`
            : `${walletNote}Chains not supported: ${nonSupportedChains}`,
        acceptBtnText: "Ok",
      })
      captureEvent({
        type: AnalyticsEventTypes.WalletConnectSessionProposal,
        origin: proposal.verifyContext.verified.origin,
        chainIds,
        methods,
        response: "error",
      })
      // Reject the proposal so the dApp is not left pending until expiry.
      // Required namespaces that include unsupported chains are rejected with
      // UNSUPPORTED_CHAINS; unsupported optional namespaces are silently omitted
      // by buildApprovedNamespaces, so they never reach here.
      try {
        await walletConnectInstance.rejectSession({
          id: proposal.id,
          reason: getSdkError("UNSUPPORTED_CHAINS"),
        })
      } catch (error) {
        console.error("Failed to reject session proposal", error)
      }
      closeWindowAfterWCRequestFullfilled()
      return
    }

    const supportedNamespaces = getSupportedNamespaces(signer)
    const nonSupportedMethods: string[] = []

    for (const [nsKey, nsConfig] of Object.entries(
      proposal.params.requiredNamespaces ?? {},
    )) {
      const ns = nsKey.includes(":") ? nsKey.split(":")[0] : nsKey
      const supportedNs = supportedNamespaces[nsKey] ?? supportedNamespaces[ns]
      if (!supportedNs) {
        nonSupportedMethods.push(...(nsConfig.methods ?? []))
      } else {
        for (const method of nsConfig.methods ?? []) {
          if (!supportedNs.methods.includes(method)) {
            nonSupportedMethods.push(method)
          }
        }
      }
    }

    if (nonSupportedMethods.length > 0) {
      openWalletConnectDialog({
        type: "error",
        errorText: `Methods not supported: ${nonSupportedMethods.join(", ")}`,
        acceptBtnText: "Ok",
      })
      captureEvent({
        type: AnalyticsEventTypes.WalletConnectSessionProposal,
        origin: proposal.verifyContext.verified.origin,
        chainIds,
        methods,
        response: "error",
      })
      try {
        await walletConnectInstance.rejectSession({
          id: proposal.id,
          reason: getSdkError("UNSUPPORTED_METHODS"),
        })
      } catch (error) {
        console.error("Failed to reject session proposal", error)
      }
      closeWindowAfterWCRequestFullfilled()
      return
    }

    const status = await openWalletConnectDialog({
      type: "sessionProposal",
      sessionProposal: proposal,
      acceptBtnText: "Approve",
      rejectBtnText: "Reject",
    })

    if (status === "accepted") {
      try {
        const approvedNamespaces = buildApprovedNamespaces({
          proposal: proposal.params,
          supportedNamespaces: getSupportedNamespaces(signer),
        })
        await trackWalletConnectApproval(() => {
          assertActive()
          return walletConnectInstance.approveSession({
            id: proposal.id,
            namespaces: approvedNamespaces,
          })
        })
      } catch (error) {
        if (!isActive()) return
        openWalletConnectDialog({
          type: "error",
          errorText:
            error instanceof Error
              ? error.message
              : "An error occurred, please try again",
          acceptBtnText: "Ok",
        })
        captureEvent({
          type: AnalyticsEventTypes.WalletConnectSessionProposal,
          origin: proposal.verifyContext.verified.origin,
          chainIds,
          methods,
          response: "error",
        })
      }
      if (!isActive()) return
      refreshSessions()
    } else {
      walletConnectInstance.rejectSession({
        id: proposal.id,
        reason: getSdkError("USER_REJECTED"),
      })
    }

    captureEvent({
      type: AnalyticsEventTypes.WalletConnectSessionProposal,
      origin: proposal.verifyContext.verified.origin,
      chainIds,
      methods,
      response: status === "accepted" ? "accepted" : "rejected",
    })
    closeWindowAfterWCRequestFullfilled()
  }

  const getSupportedMethods = (signer: ISigner) => {
    const supportedMethods = new Map<
      string,
      "eip155" | "solana" | "bip122" | "eip5792"
    >()
    for (const method of getEip155Methods(signer)) {
      supportedMethods.set(method, "eip155")
    }
    for (const method of Object.values(SOLANA_SIGNING_METHODS)) {
      supportedMethods.set(method, "solana")
    }
    for (const method of Object.values(BIP122_SIGNING_METHODS)) {
      supportedMethods.set(method, "bip122")
    }
    if (!isExternalWallet(signer)) {
      for (const method of Object.values(EIP5792_METHODS)) {
        supportedMethods.set(method, "eip5792")
      }
    }
    return supportedMethods
  }

  const onSessionRequest = async (
    requestEvent: SignClientTypes.EventArguments["session_request"],
  ) => {
    const { topic, params } = requestEvent
    const { request, chainId } = params

    let response: JsonRpcResponse<unknown> | undefined
    let responseStatus: "accepted" | "rejected" | "error" = "accepted"

    try {
      const { signer, isActive } = getSignerScope()
      // The SDK drops an expired request from its pending list without
      // disconnecting the topic, so the topic checks alone cannot detect expiry.
      const isRequestPending = () =>
        walletConnectInstance
          .getPendingSessionRequests()
          .some(
            (pendingRequest) =>
              pendingRequest.id === requestEvent.id &&
              pendingRequest.topic === topic,
          )
      const isRequestActive = () => {
        if (!isActive()) return false
        const session = walletConnectInstance.getActiveSessions()[topic]
        return (
          !!session &&
          isSessionCompatibleWithSigner(session, signer) &&
          isRequestPending()
        )
      }
      const assertRequestActive = () => {
        if (!isRequestPending()) {
          throw new Error("The WalletConnect request expired")
        }
        if (!isRequestActive()) {
          throw new Error(getSdkError("USER_DISCONNECTED").message)
        }
      }
      // An already-expired request is stale: no prompt, and nothing to respond to.
      if (!isRequestPending()) {
        responseStatus = "error"
        return
      }
      assertRequestActive()
      const type = getSupportedMethods(signer).get(request.method)
      if (!type) {
        throw new Error(`The method ${request.method} is not supported`)
      }
      const status = await openWalletConnectDialog({
        type: "sessionRequest",
        acceptBtnText: "Approve",
        rejectBtnText: "Reject",
        sessionRequest: requestEvent,
      })
      if (status === "rejected") {
        responseStatus = "rejected"
        response = formatJsonRpcError(
          requestEvent.id,
          getSdkError("USER_REJECTED").message,
        )
        return
      }

      // The topic can be pruned during approval, or later in the wallet queue.
      assertRequestActive()

      responseStatus = "accepted"
      switch (type) {
        case "eip5792":
          response = await approveEIP5792Request(requestEvent)
          break
        case "eip155":
          response = await approveEIP155Request(
            new WalletWrapper(signer.EVM, null, assertRequestActive),
            requestEvent,
          )
          break
        case "solana": {
          const internalChainId = getInternalChainId(chainId)
          const chainProvider = getChainProvider(internalChainId)
          if (
            chainProvider.family === "SOLANA" ||
            chainProvider.family === "SOLANA_DEVNET"
          ) {
            const svmSigner = signer[chainProvider.family]
            if (svmSigner) {
              response = await approveSolanaRequest(svmSigner, requestEvent)
              break
            }
          }
          throw new Error(getSdkError("UNSUPPORTED_CHAINS").message)
        }
        case "bip122": {
          response = await approveBIP122Request(
            getSignerForBip122ChainId(signer, chainId),
            requestEvent,
          )
          break
        }
      }

      // A prompt can finish after revocation. Don't release its signature,
      // but preserve successful broadcast results so dApps don't retry them.
      const broadcastsTransaction =
        request.method === EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION ||
        request.method === BIP122_SIGNING_METHODS.BIP122_SEND_TRANSACTION
      if (
        response &&
        "result" in response &&
        !broadcastsTransaction &&
        !isRequestActive()
      ) {
        responseStatus = "error"
        response = formatJsonRpcError(
          requestEvent.id,
          getSdkError("USER_DISCONNECTED").message,
        )
      }
    } catch (error) {
      responseStatus = "error"
      const errorMessage =
        error instanceof Error ? error.message : "An error occurred"
      openWalletConnectDialog({
        type: "error",
        errorText: errorMessage,
        acceptBtnText: "Ok",
      })
      response = formatJsonRpcError(requestEvent.id, errorMessage)
    } finally {
      if (response) {
        // A revoked topic may no longer be able to receive even an error.
        try {
          await walletConnectInstance.respondSessionRequest({ topic, response })
        } catch (error) {
          console.error(
            "Failed to respond to WalletConnect session request",
            error,
          )
        }
      }

      captureEvent({
        type: AnalyticsEventTypes.WalletConnectSessionRequest,
        method: request.method,
        chainId,
        response: responseStatus,
      })
      closeWindowAfterWCRequestFullfilled()
    }
  }

  const getSignerForBip122ChainId = (signer: ISigner, chainId: string) => {
    switch (chainId) {
      case BIP122_MAINNET_CAIP2:
        if (signer.BTC) {
          return signer.BTC
        }
        throw new Error("BTC signer not available")
      case BIP122_TESTNET_CAIP2:
        if (signer.BTC_TESTNET) {
          return signer.BTC_TESTNET
        }
        throw new Error("Testnet BTC signer not available")
      default:
        throw new Error(getSdkError("UNSUPPORTED_CHAINS").message)
    }
  }

  const onSessionAuthenticate = async (
    authRequest: SignClientTypes.EventArguments["session_authenticate"],
  ) => {
    const signClient = walletConnectInstance.engine.signClient
    let isActive = () => false
    const rejectAuthentication = async () => {
      try {
        await signClient.rejectSessionAuthenticate({
          id: authRequest.id,
          reason: getSdkError(
            isActive() ? "USER_REJECTED" : "USER_DISCONNECTED",
          ),
        })
      } catch (error) {
        console.error("Failed to reject WalletConnect authentication", error)
      }
    }

    let response: "accepted" | "rejected" = "rejected"
    try {
      const scope = getSignerScope()
      isActive = scope.isActive
      const wallet = new WalletWrapper(
        scope.signer.EVM,
        null,
        scope.assertActive,
      )
      const populatedAuthPayload = populateAuthPayload({
        authPayload: authRequest.params.authPayload,
        chains: EIP155_CHAINS,
        methods: getEip155Methods(scope.signer),
      })
      // populateAuthPayload returns the payload untouched when it carries no
      // ReCap, so unsupported chains must be dropped here before signing.
      const authPayload = {
        ...populatedAuthPayload,
        chains: populatedAuthPayload.chains.filter((chain) =>
          EIP155_CHAINS.includes(chain),
        ),
      }
      if (!authPayload.chains.length) {
        throw new Error("No supported EVM chains requested")
      }
      const messagesToSign = authPayload.chains.map((chain) => {
        const iss = `${chain}:${wallet.address}`
        return {
          iss,
          message: signClient.formatAuthMessage({
            request: authPayload,
            iss,
          }),
        }
      })
      const status = await openWalletConnectDialog({
        type: "generic",
        title: "Session Authenticate",
        bodyText:
          messagesToSign.length > 1
            ? `${messagesToSign.length} chains`
            : messagesToSign[0].message,
        acceptBtnText: "Approve",
        rejectBtnText: "Reject",
      })
      if (status !== "accepted") {
        await rejectAuthentication()
      } else {
        const signedAuths: ReturnType<typeof buildAuthObject>[] = []
        for (const { message, iss } of messagesToSign) {
          const signature = await wallet.signMessage(message)
          scope.assertActive()
          signedAuths.push(
            buildAuthObject(authPayload, { t: "eip191", s: signature }, iss),
          )
        }
        await trackWalletConnectApproval(() => {
          scope.assertActive()
          return signClient.approveSessionAuthenticate({
            id: authRequest.id,
            auths: signedAuths,
          })
        })
        if (!isActive()) return
        refreshSessions()
        response = "accepted"
      }
    } catch (error) {
      if (isActive())
        console.error("WalletConnect authentication failed", error)
      await rejectAuthentication()
    }
    if (!isActive()) return
    captureEvent({
      type: AnalyticsEventTypes.WalletConnectSessionAuthenticate,
      response,
    })
    closeWindowAfterWCRequestFullfilled()
  }

  const closeWindowAfterWCRequestFullfilled = () => {
    if (getCloseAfterWCAction()) {
      if (window.opener && walletConnectInstance?.metadata) {
        window.opener.location.href = walletConnectInstance.metadata.url
      }
      window.close()
    }
  }

  const onPing = async () =>
    //requestEvent: SignClientTypes.EventArguments["session_ping"],
    {}

  const onDelete = async () =>
    //requestEvent: SignClientTypes.EventArguments["session_delete"],
    {
      refreshSessions()
      captureEvent({
        type: AnalyticsEventTypes.WalletConnectSessionDeleted,
      })
    }
  refreshSessions()
  captureEvent({
    type: AnalyticsEventTypes.WalletConnectSessionDeleted,
  })

  walletConnectInstance.on("session_proposal", onSessionProposal)
  walletConnectInstance.on("session_request", onSessionRequest)
  walletConnectInstance.on("session_authenticate", onSessionAuthenticate)
  walletConnectInstance.engine.signClient.events.on("session_ping", onPing)
  walletConnectInstance.on("session_delete", onDelete)

  return () => {
    walletConnectInstance.removeListener("session_proposal", onSessionProposal)
    walletConnectInstance.removeListener("session_request", onSessionRequest)
    walletConnectInstance.removeListener(
      "session_authenticate",
      onSessionAuthenticate,
    )
    walletConnectInstance.engine.signClient.events.removeListener(
      "session_ping",
      onPing,
    )
    walletConnectInstance.removeListener("session_delete", onDelete)
  }
}
