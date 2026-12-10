import { afterEach, expect, it, vi } from "vitest"

import {
  openSwapDialog,
  resetSwapDialog,
  swapDialogStore,
  updateSwapDialogStatus,
} from "./swapDialogStore"

afterEach(() => {
  resetSwapDialog()
  vi.useRealTimers()
})

it("does not let an old dialog's exit animation approve a new dialog after logout", async () => {
  vi.useFakeTimers()
  const oldDialog = openSwapDialog({ title: "Old swap" })
  const oldClick = updateSwapDialogStatus("accepted")
  resetSwapDialog()
  const newDialog = openSwapDialog({ title: "New swap" })

  await vi.runAllTimersAsync()
  await oldClick
  await expect(oldDialog).resolves.toBe("rejected")
  expect(swapDialogStore.status).toBe("pending")

  const newClick = updateSwapDialogStatus("accepted")
  await vi.runAllTimersAsync()
  await newClick
  await expect(newDialog).resolves.toBe("accepted")
})
