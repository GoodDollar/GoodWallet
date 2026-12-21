"use client"

import { usePrivateFlow } from "../../hooks/privateSend"
import { PrivateSendProgress } from "./PrivateSendProgress"
import { PrivateSendReceipt } from "./PrivateSendReceipt"
import { PrivateSendReview } from "./PrivateSendReview"

/** Steps 2-4 of a private send (Review -> live Progress -> Receipt); step 1 is the regular Send form. */
export const PrivateSendFlow = () => {
  const { stage } = usePrivateFlow()
  switch (stage) {
    case "review":
      return <PrivateSendReview />
    case "progress":
      return <PrivateSendProgress />
    case "receipt":
      return <PrivateSendReceipt />
    case "form":
      return null
  }
}
