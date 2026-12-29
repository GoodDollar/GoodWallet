import { afterEach, expect, it, vi } from "vitest"

import {
  openSendDialog,
  resetSendDialog,
  sendDialogStore,
  updateSendDialogStatus,
} from "./sendDialogStore"

afterEach(() => {
  resetSendDialog()
  vi.useRealTimers()
})

it("keeps an old dialog's delayed decision separate from a new confirmation", async () => {
  vi.useFakeTimers()
  const oldConfirmation = openSendDialog()
  const oldClick = updateSendDialogStatus("accepted")
  resetSendDialog()
  const confirmation = openSendDialog()

  await vi.runAllTimersAsync()
  await oldClick
  await expect(oldConfirmation).resolves.toBe("rejected")
  expect(sendDialogStore.status).toBe("pending")

  const newClick = updateSendDialogStatus("accepted")
  await vi.runAllTimersAsync()
  await newClick
  await expect(confirmation).resolves.toBe("accepted")
})
