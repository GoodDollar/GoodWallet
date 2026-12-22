import { proxy, useSnapshot } from "valtio"

import type { TokenIdentifier, TokenInfo } from "@/tokens/types"

import { sendableBubbleToken } from "../utils/privateSendUx"

/** The selected token; its decimals decide whether it can be sent privately (see `sendableBubbleToken`). */
type SendFormToken = TokenIdentifier & Pick<TokenInfo, "decimals">

type SendForm = {
  toAddress: string | undefined
  toEns: string | undefined
  amountInCrypto: string | undefined
  tokenId: SendFormToken | undefined
  amountInSelectedCurrency: string | undefined
  show: "crypto" | "selectedCurrency"
  /** Send through Bubble ERC-7984 (amount encrypted on-chain). Only for supported Celo tokens. */
  isPrivate: boolean
}

const formState = proxy<SendForm>({
  toAddress: undefined,
  toEns: undefined,
  amountInCrypto: undefined,
  tokenId: undefined,
  amountInSelectedCurrency: undefined,
  show: "crypto",
  isPrivate: false,
})

export const useFormSnapshot = () => useSnapshot(formState)

export const setToAddress = (toAddress: string | undefined) =>
  (formState.toAddress = toAddress)
export const setToEns = (toEns: string | undefined) => (formState.toEns = toEns)
export const setAmount = (amount: string | undefined) =>
  (formState.amountInCrypto = amount)
export const setTokenId = (tokenId: SendFormToken | undefined) => {
  formState.tokenId = tokenId
  // Private sends only exist for Bubble tokens; switching to anything else turns it off.
  if (!sendableBubbleToken(tokenId)) {
    formState.isPrivate = false
  }
}
export const setIsPrivate = (isPrivate: boolean) => {
  formState.isPrivate = isPrivate && !!sendableBubbleToken(formState.tokenId)
}
export const setAmountInSelectedCurrency = (amount: string | undefined) =>
  (formState.amountInSelectedCurrency = amount)
export const setShow = (show: "crypto" | "selectedCurrency") =>
  (formState.show = show)
export const resetFormData = () => {
  formState.toAddress = undefined
  formState.toEns = undefined
  formState.amountInCrypto = undefined
  formState.tokenId = undefined
  formState.amountInSelectedCurrency = undefined
  formState.show = "crypto"
  formState.isPrivate = false
}
