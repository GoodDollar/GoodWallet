import type { ISigner } from "@/login"
import type { PrivateSendStepCopy } from "@/sections/Send/utils/privateSendUx"

export type LoginTranslations = {
  signinText: string
  failedNotification: string
  google: string
  facebook: string
  pwdless: string
  legalText: {
    preText: string
    terms: string
    midText: string
    privacy: string
  }
  dialog: {
    title: string
    body: string
    acceptBtnText: string
  }
}

export type PrivacyTranslations = {
  bannerTitle: string
  mainDescription: string
  customizeButtonLabel: string
  acceptAllButtonLabel: string
  rejectAllButtonLabel: string
  customizeDescription: string
  essentialsLabel: string
  essentialsDescription: string
  errorTrackingLabel: string
  errorTrackingDescription: string
  analyticsTrackingLabel: string
  analyticsTrackingDescription: string
  backButtonLabel: string
  saveButtonLabel: string
}

export type HomeTranslations = {
  fund: string
  send: string
  receive: string
  swap: string
  claim: string
  walletConnect: string
  inviteRewards: string
  deposit: string
  crypto: string
  news: string
  activity: string
  allTokens: string
  gooddollar: string
  pwaConfirmAlert: string
  noTokens: {
    title: string
    description: string
  }
  noActivity: {
    title: string
    description: string
  }
}

export type GoodDollarTranslations = {
  title: string
  claim: string
  claimInitiated: (amount: string, chain: string) => string
  claimSucceeded: (amount: string, chain: string) => string
  claimFailed: (chain: string) => string
  whitelistRequired: string
  faceVerificationRequired: string
  verify: string
  privacyDisclaimer: string
  learnMore: string
  readyToClaim: string
  justALittleLonger: string
  moreG$Coming: string
  today: string
  claimersReceived: string
  outOf: string
  available: string
  G$Stats: string
  inviteRewardDialog: {
    title: string
    bodyText: string
    acceptBtnText: string
  }
  welcomeRewardDialog: {
    title: string
    bodyText: string
    acceptBtnText: string
  }
  insufficientGas: {
    title: string
    bodyText: string
  }
  news: string
  inviteRewards: string
  inviteJoinInClaimBreakdown: string
  inviteJoinClaimInitiated: (chain: string) => string
  inviteJoinClaimSucceeded: (chain: string) => string
}

export type OptionsTranslations = {
  title: string
  evmAddress: string
  activityHistory: string
  support: string
  logout: string
  copyPublic: string
  copyPrivate: string
  copiedPublicKey: string
  copiedPrivateKey: string
  gotoGW1: string
  inviteFriends: string
  confirmation: string
  privateKeyExportDisclaimer: string
  legal: string
  welcomeReward: string
  privacyPolicy: string
  termsOfUse: string
}

export type ReceiveTranslations = {
  title: string
  scan: string
  error: string
}

export type SwapTranslations = {
  title: string
  searchPlaceholder: string
  selectBoxFromHeader: string
  selectBoxToHeader: string
  selectBoxFromPlaceholder: string
  selectBoxToPlaceholder: string
  amountInputBoxHeader: string
  amountInputBoxPlaceholder: string
  routesReviewBtn: string
  routesSearchingTag: string
  routesNoRoutesTag: string
  routesSelectRouteTag: string
  tokenInformation: {
    token: string
    chain: string
    marketCap: string
    volume: string
    address: string
    price: string
  }
  swapDialog: {
    title: string
    acceptBtnText: string
    rejectBtnText: string
  }
  swapNotification: {
    swapInitiated: (formattedFromAmount: string, toSymbol: string) => string
    swapSucceeded: (formattedFromAmount: string, toSymbol: string) => string
    swapFailed: (formattedFromAmount: string, toSymbol: string) => string
    swapSlow: string
    userFriendlyErrors: {
      gasPrecheckFailed: string
    }
  }
  firstTimeDialog: {
    title: string
    body: string
    acceptBtn: string
  }
  errors: {
    originEqualsTarget: string
    invalidAmount: string
    originChainNotSupported: string
    targetChainNotSupported: string
    insufficientBalanceForGas: {
      title: string
      text: string
      seperator: string
    }
  }
}

export type InstallAppTranslations = {
  manual: {
    title: string
    bodyText: string
  }
  automatic: {
    title: string
    bodyText: string
  }
  clickShareIcon: string
  addToHomeScreen: string
}

export type SendTranslations = {
  amount: string
  availableFunds: string
  cancelBtnLabel: string
  clearBtnLabel: string
  closeBtnLabel: string
  confirmBtnLabel: string
  continueBtnLabel: string
  error: string
  insufficientResourcesForNetworkCost: (unit: string, isEvm: boolean) => string
  lessThanMinimumAmount: string
  max: string
  maxFeePerGas: string
  maxGasFee: string
  noTokens: string
  recent: string
  reviewTxBtnLabel: string
  scanQrLabel: string
  selectToken: string
  sendDisclaimer: string
  sendFailure: string
  sending: string
  sendSuccess: string
  title: string
  to: string
  toPlaceholder: Record<keyof ISigner, string>
  toPlaceholderGeneric: string
  totalCost: string
}

export type InviteTranslations = {
  title: string
  reward: (amount: string) => string
  inviteeReward: (amount: string) => string
  how: string
  invite: string
  inviteCode: string
  inviteCodePlaceholder: string
  getReward: string
  totalRewards: string
  joinToGetInviteLink: string
  whoJoined: string
  friendReminder: string
  shareLink: string
  ensureSignup: (minimumClaims: number) => string
  daysEligibility: (minimumDays: number) => string
  rewardReceival: string
  sponsoredBy: string
  joined: string
  pending: string
  whitelistRequired: string
}

export type LegalTranslations = {
  title: string
  terms: string
  privacy: string
}

export type WelcomeRewardTranslations = {
  header: string
  eligibility: string
  description: (amount: string) => string
  continueButton: string
}

export type QrReaderTranslations = {
  cameraAccessDeniedTitle: string
  cameraAccessDeniedBody: string
}

export type WalletConnectTranslations = {
  scanQrCode: string
  wcUriName: string
  wcUriPlaceholder: string
  connectBtnText: string
  disconnectBtnText: string
  readyToConnectStatus: string
  connectedStatus: string
  errorTitle: string
}

export type DisclaimerWithLink = {
  text: string
  linkText: string
}

export type OnboardingTranslations = {
  slides: {
    title: string
    description: string
  }[]
}
export type FundTranslations = {
  mainDisclaimer: string
  continueButtonText: string
}

export type BubbleTxErrorTranslations = {
  insufficientGas: (nativeSymbol: string) => string
  rejected: string
  network: string
  pendingTx: string
  reverted: string
  /** The transaction was broadcast but not confirmed in time. */
  confirmationTimeout: string
  unknown: string
}

/** Progress text per Bubble client step (`BubbleStep` in src/lib/soda/client.ts). */
export type BubbleStepTranslations = {
  prepareKey: string
  signOnboarding: string
  requestKey: string
  confirmApproval: string
  confirmShield: string
  encryptAmount: string
  sendTransfer: string
  confirmUnshield: string
  confirmClaim: string
  approve: (symbol: string) => string
  shield: (symbol: string) => string
  unshield: (symbol: string) => string
  awaitRelease: (symbol: string) => string
  claim: (symbol: string) => string
}

/** Private balances (Bubble by Soda Labs), shown only while `NEXT_PUBLIC_BUBBLE_PRIVACY_ENABLED` is on. */
export type BubbleTranslations = {
  locked: string
  unlock: string
  unlockShort: string
  unlockFailed: string
  /** Label while unlocking (one signature + key setup) runs. */
  unlocking: string
  /** Why unlocking failed, one sentence per `UnlockErrorKind` (src/lib/soda/unlock.ts). */
  unlockErrors: {
    signerUnavailable: string
    rejected: string
    network: string
    proxy: string
    timeout: string
    notOnboarded: string
    unknown: string
  }
  shield: string
  unshield: string
  shieldTitle: (symbol: string) => string
  unshieldTitle: (symbol: string) => string
  shieldDescription: string
  unshieldDescription: string
  max: string
  cancel: string
  success: (action: string, amount: string) => string
  failure: (action: string) => string
  unshieldPending: string
  /** Send form: a private send exceeds public + private balance (auto-shield covers the rest). */
  insufficientBalance: string
  exceedsPublicBalance: string
  exceedsPrivateBalance: string
  poweredBy: string
  /** Under a token's total balance: how much of it is private (e.g. "incl. 50 G$ private"). */
  includesPrivate: (amount: string) => string
  /** In place of the private amount when the account is unlocked but the balance could not be read right now. */
  privateBalanceUnavailable: string
  /** Unshield panel, same case: the entered amount cannot be checked against the private balance. */
  privateBalanceUnreadable: string
  shieldUnshield: string
  pendingClaims: (count: number) => string
  claim: string
  claimSuccess: (symbol: string) => string
  claimNotReady: string
  /** After "Claim" found the unshield already paid out or claimed: the stale entry was removed from the list. */
  claimSettled: string
  /** Accessible label of the button that removes a saved claim from the list (asks for confirmation first). */
  claimRemove: string
  /** Confirmation shown before a saved claim is removed from the list. */
  claimRemoveTitle: string
  /** What removing does: GoodWallet stops offering "Claim" for it; the tokens stay claimable on-chain. */
  claimRemoveWarning: string
  claimRemoveConfirm: string
  unshieldParked: string
  /** "Manage private balance" entry point (opens the Shield / Unshield drawer). */
  manage: string
  /** Under "Manage private balance" while the wallet signer is not ready (button disabled). */
  manageUnavailable: string
  /** Accessible label of the token picker in the Shield / Unshield drawer. */
  manageTokenLabel: string
  /** Portfolio "Manage private balance" card, second line while the private balance is locked. */
  manageHintLocked: string
  /** Portfolio "Manage private balance" card, second line once unlocked. */
  manageHintUnlocked: string
  /** Activity tab label of a Shield operation (public -> private balance). */
  activityShielded: string
  /** Activity tab label of an Unshield operation (private -> public balance). */
  activityUnshielded: string
  /** Activity tab label of a private send. */
  activitySentPrivately: string
  /** Activity badge on private entries. */
  privateBadge: string
  /** Tooltip of the Activity "Private" badge on a private transfer. */
  privateBadgeTitle: string
  /** Tooltip of the Activity "Private" badge on a shield / unshield, whose amount is public. */
  shieldBadgeTitle: string
  /** Activity amount of a private entry whose amount is not kept on this device. */
  amountHidden: string
  txErrors: BubbleTxErrorTranslations
  steps: BubbleStepTranslations
  privateSend: PrivateSendTranslations
  share: BubbleShareTranslations
}

/** Direct on-chain sharing of one private transfer (GCACL permit) and verifying a shared one. */
export type BubbleShareTranslations = {
  /** Activity top bar button that opens the share drawer. */
  openShare: string
  title: string
  tabsLabel: string
  tabShare: string
  tabVerify: string
  recentLabel: string
  txHashLabel: string
  viewerLabel: string
  shareExplanation: string
  grant: string
  grantedTitle: string
  alreadyPermittedTitle: string
  grantedDescription: string
  alreadyPermittedDescription: string
  viewer: string
  transaction: string
  copyLink: string
  copied: string
  viewPermitTx: string
  shareAnother: string
  sharedByYou: string
  copyLinkShort: string
  verifyTxHashLabel: string
  verify: string
  verifyExplanation: string
  permittedLockedTitle: string
  permittedLockedDescription: string
  unlockToDecrypt: string
  verifiedBadge: string
  amount: string
  from: string
  to: string
  network: string
  timestamp: string
  viewOnExplorer: string
  notPermittedTitle: string
  notPermittedDescription: string
  yourWallet: string
  copyMyAddress: string
  /** Private Send receipt action. */
  shareProof: string
  /** Activity detail drawer action on a private transfer. */
  sharePrivateTx: string
  signInRequired: string
  grantFailed: string
  verifyFailed: string
  errors: {
    invalidHash: string
    invalidViewer: string
    selfViewer: string
    txNotFound: string
    notConfidentialTransfer: string
    notAllowedToShare: string
  }
}

/** Private Send flow: Send form cues, Review, live progress and Receipt. */
export type PrivateSendTranslations = PrivateSendStepCopy & {
  // Step 1: Send form
  publicLabel: string
  privateLabel: string
  unlock: string
  readyOneStep: string
  shortTwoSteps: string
  insufficient: string
  lockedCue: string
  toggleTitle: string
  on: string
  off: string
  toggleSubtitle: string
  infoButtonLabel: string
  infoToday: string
  infoFuture: string
  lowGasTitle: (nativeSymbol: string) => string
  lowGasSubtitle: (fee: string, nativeSymbol: string) => string
  topUp: string
  /** "Add CELO on the Celo network" */
  topUpTitle: (nativeSymbol: string, networkName: string) => string
  topUpExplanation: (
    nativeSymbol: string,
    networkName: string,
    fee: string,
  ) => string
  topUpAddressNote: (networkName: string) => string
  topUpAddressLabel: (networkName: string) => string
  topUpScan: (nativeSymbol: string, networkName: string) => string
  copyAddress: string
  // Step 2: Review
  reviewTitle: string
  privacyOn: string
  detailsHidden: string
  /** Auto-shield disclosure: the shielded part of the amount is public. */
  shieldVisibleNote: (amount: string) => string
  stepsBadge: (count: number) => string
  oneStepNote: string
  approvalNote: (symbol: string) => string
  from: string
  network: string
  networkFee: string
  confirm: string
  back: string
  // Step 3: Progress
  progressTitle: string
  stepOf: (current: number, total: number) => string
  action: string
  amount: string
  to: string
  yourPrivateBalance: string
  fundsStay: string
  statusPreparing: string
  statusSigning: string
  statusConfirming: string
  /** The transfer is confirmed; its encrypted amount is being read back. */
  statusVerifying: string
  statusDone: string
  statusUpNext: string
  /** Short right-side badge of the running step. */
  statusInProgress: string
  /** Short right-side badge of a failed step. */
  statusFailed: string
  failedTitle: string
  /** The transfer was broadcast but did not confirm in time: it may still go through. */
  stillConfirmingTitle: string
  /** The transfer was signed and its broadcast failed without a verdict: it may have been sent anyway. */
  maybeSentTitle: string
  /** Shown under the error of a transfer that may have been sent: what Retry does, and not to send it again by hand. */
  maybeSentNote: string
  /** The transfer confirmed and moved zero: the private balance did not cover it. */
  nothingSentError: string
  /** Another transaction took the transfer's place before it confirmed, so it never ran. */
  replacedError: string
  /** The confirmed transaction could not be recognised as this transfer. */
  mismatchError: string
  /** A signed transaction could not be shown to be live or void, so the step was not signed again. */
  unsettledError: string
  retry: string
  // Step 4: Receipt
  sentPrivately: string
  /** Receipt title when the transfer confirmed but its amount could not be read back. */
  sentUnverified: string
  unverifiedNote: string
  whatHappened: string
  /** Receipt row: what the confirmed transactions actually paid. */
  networkFeePaid: string
  done: string
  viewOnExplorer: string
}

export type TypedTranslations = {
  fund: FundTranslations
  privacy: PrivacyTranslations
  login: LoginTranslations
  home: HomeTranslations
  gooddollar: GoodDollarTranslations
  options: OptionsTranslations
  receive: ReceiveTranslations
  swap: SwapTranslations
  send: SendTranslations
  invite: InviteTranslations
  legal: LegalTranslations
  welcomeReward: WelcomeRewardTranslations
  installApp: InstallAppTranslations
  qrReader: QrReaderTranslations
  walletConnect: WalletConnectTranslations
  onboarding: OnboardingTranslations
  bubble: BubbleTranslations
}
