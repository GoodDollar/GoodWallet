export enum TxDirection {
  INCOMING = "incoming",
  OUTGOING = "outgoing",
}

export type Tx = {
  chainId: number
  hash: string
  amount: string
  timestamp: number
  from: string
  to: string
  gas?: string
  tokenAddress: string
  method?: string
  status?: "submitted-unconfirmed"
  verifiedSubmission?: VerifiedWalletSubmission
  txDirection: TxDirection
}

import type { VerifiedWalletSubmission } from "@/ethers-utils/types"
