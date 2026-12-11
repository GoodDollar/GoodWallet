import { proxy } from "valtio"

type SendDialogDecision = "accepted" | "rejected"

export const sendDialogStore = proxy<{
  status: "pending" | SendDialogDecision
  exiting: boolean
}>({ status: "rejected", exiting: false })

let resolveDialog: ((status: SendDialogDecision) => void) | undefined

const settleDialog = (status: SendDialogDecision) => {
  const resolve = resolveDialog
  resolveDialog = undefined
  sendDialogStore.status = status
  sendDialogStore.exiting = false
  resolve?.(status)
}

export const resetSendDialog = () => settleDialog("rejected")

export const openSendDialog = () => {
  resolveDialog?.("rejected")
  sendDialogStore.status = "pending"
  sendDialogStore.exiting = false
  return new Promise<SendDialogDecision>((resolve) => {
    resolveDialog = resolve
  })
}

export const updateSendDialogStatus = async (status: SendDialogDecision) => {
  const resolve = resolveDialog
  if (!resolve || sendDialogStore.exiting) return

  sendDialogStore.exiting = true
  await new Promise((resolve) => setTimeout(resolve, 200))
  // An exit animation must not settle a newer confirmation.
  if (resolveDialog === resolve) settleDialog(status)
}
