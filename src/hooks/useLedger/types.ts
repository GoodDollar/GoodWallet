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
  txDirection: TxDirection
  /** A Bubble private (confidential) transfer or shield operation: the amount is encrypted on-chain. */
  isPrivate?: boolean
}
