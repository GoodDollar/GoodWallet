"use client"

import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"

import { BUBBLE_PRIVACY_ENABLED } from "@/lib/soda/flags"
import { parseShareTxParam, SHARE_TX_PARAM } from "@/lib/soda/sharing"

import { BubbleShareDrawer } from "./BubbleShareDrawer"

/**
 * Opens the share drawer on "Verify shared" when the page is opened with `?shareTx=0x…` (a verification link).
 * The parameter is removed from the address bar right away, so closing the drawer or reloading does not open it
 * again. Render inside a Suspense boundary (it reads the search params). Renders nothing while Bubble privacy is
 * disabled.
 */
export const ShareTxLinkHandler = () =>
  BUBBLE_PRIVACY_ENABLED ? <ShareTxLinkHandlerEnabled /> : null

const ShareTxLinkHandlerEnabled = () => {
  const searchParams = useSearchParams()
  const [txHash, setTxHash] = useState<string>()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!searchParams.has(SHARE_TX_PARAM)) return
    const hash = parseShareTxParam(searchParams)
    const url = new URL(window.location.href)
    url.searchParams.delete(SHARE_TX_PARAM)
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    )
    if (!hash) return
    setTxHash(hash)
    setOpen(true)
  }, [searchParams])

  if (!txHash) return null
  return (
    <BubbleShareDrawer
      isOpen={open}
      onClose={() => setOpen(false)}
      initialTab="verify"
      initialTxHash={txHash}
    />
  )
}
