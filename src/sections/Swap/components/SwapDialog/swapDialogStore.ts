import type { Route } from "@lifi/sdk"
import { proxy, ref } from "valtio"

type SwapDialogDecision = "accepted" | "rejected"

type SwapDialog = {
  title: string
  route?: Route
  message?: string
  rejectBtnText?: string
  acceptBtnText?: string
  status: "pending" | SwapDialogDecision
  exiting?: boolean
}

export const swapDialogStore = proxy<SwapDialog>()
let resolveDialog: ((status: SwapDialogDecision) => void) | undefined

const settleDialog = (status: SwapDialogDecision) => {
  const resolve = resolveDialog
  resolveDialog = undefined
  swapDialogStore.status = status
  swapDialogStore.exiting = false
  swapDialogStore.route = undefined
  swapDialogStore.message = undefined
  resolve?.(status)
}

export const resetSwapDialog = () => settleDialog("rejected")

export const openSwapDialog = (
  args: Omit<SwapDialog, "status" | "exiting">,
) => {
  resolveDialog?.("rejected")
  const route = args.route
  Object.assign(swapDialogStore, {
    status: "pending",
    exiting: false,
    acceptBtnText: args.acceptBtnText,
    rejectBtnText: args.rejectBtnText,
    title: args.title,
    //Use ref as proxy mutates the route and makes structured clone in executeRoute fail
    route: route ? ref(route) : undefined,
    message: args.message,
  } satisfies SwapDialog)

  return new Promise<SwapDialogDecision>((resolve) => {
    resolveDialog = resolve
  })
}

export const updateSwapDialogStatus = async (status: SwapDialogDecision) => {
  const resolve = resolveDialog
  if (!resolve || swapDialogStore.exiting) return

  swapDialogStore.exiting = true
  await new Promise((resolve) => setTimeout(resolve, 200))
  // A delayed click must not settle a dialog opened after logout.
  if (resolveDialog === resolve) settleDialog(status)
}
