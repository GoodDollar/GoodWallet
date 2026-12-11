import { proxy } from "valtio"

import type { Addresses, ISignerSession } from "@/login/types"

export type ReconnectReason =
  | "accountChanged"
  | "restoreFailed"
  | "disconnected"

type SessionState = {
  session: null | ISignerSession
  addresses?: Addresses
  isLoading: boolean
  reconnectReason?: ReconnectReason
}

export const sessionState = proxy<SessionState>({
  session: null,
  addresses: undefined,
  isLoading: true,
  reconnectReason: undefined,
})
