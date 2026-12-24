import type { ISignerSession } from "@/login/types"

export type SendSubmission = {
  session: ISignerSession
  accountToken: number
}

export type SubmitSendTransaction = (
  submission: SendSubmission,
) => Promise<unknown>

export type DetailsProps = {
  setSubmitTransaction: (submitTransaction: SubmitSendTransaction) => void
  setIsValid: (isValid: boolean) => void
}
