import type { TypedTranslations } from "../types"

const en: TypedTranslations = {
  privacy: {
    bannerTitle: "Privacy Settings",
    mainDescription:
      "We use essential services, error tracking, and analytics tracking to provide the best experience. You can manage your preferences below.",
    customizeButtonLabel: "Customize",
    acceptAllButtonLabel: "Accept All",
    rejectAllButtonLabel: "Reject Non-Essential",
    customizeDescription:
      "Choose which services you want to enable. Essential services are always active.",
    essentialsLabel: "Essential Services",
    essentialsDescription:
      "Authentication, blockchain connectivity, and core wallet functionality. Always active.",
    errorTrackingLabel: "Error Tracking",
    errorTrackingDescription:
      "Tracks technical errors and crashes to improve app stability. No personal data collected.",
    analyticsTrackingLabel: "Analytics Tracking",
    analyticsTrackingDescription:
      "Tracks how you use the app to help us improve features. Includes wallet addresses.",
    backButtonLabel: "Back",
    saveButtonLabel: "Save My Preferences",
  },
  fund: {
    mainDisclaimer:
      "You will now be redirected to our trusted provider to complete your purchase securely.",
    continueButtonText: "Continue",
  },
  login: {
    signinText: "To start using your wallet please sign in",
    failedNotification: "Failed to login. Please try again",
    google: "Continue with Google",
    facebook: "Continue with Facebook",
    pwdless: "Continue via SMS code",
    legalText: {
      preText: "By signing in and entering, you're accepting our",
      terms: "Terms of use",
      midText: "and",
      privacy: "Privacy Policy",
    },
    dialog: {
      title: "Welcome to the New GoodWallet",
      body: "If you're using a previous version of GoodWallet, please make sure to login using the same authentication provider, marked in blue, and credentials to retreive your existing account.",
      acceptBtnText: "Accept",
    },
  },
  home: {
    pwaConfirmAlert: "A new version is available, refresh?",
    fund: "Fund",
    send: "Send",
    receive: "Receive",
    swap: "Swap",
    claim: "Claim",
    gooddollar: "GoodDollar",
    walletConnect: "WalletConnect",
    inviteRewards: "Invite rewards",
    deposit: "Deposit",
    crypto: "Crypto",
    news: "News",
    activity: "Activity",
    allTokens: "All",
    noTokens: {
      title: "No Tokens Yet",
      description:
        "Your list of tokens will appear here once you've added funds by claiming GoodDollar, receiving crypto, or buying crypto directly.",
    },
    noActivity: {
      title: "No Activity Yet",
      description:
        "After you send, receive, swap, or claim tokens, a complete history of your transactions will be displayed here.",
    },
  },
  gooddollar: {
    title: "GoodDollar",
    claim: "Claim",
    claimInitiated: (formattedAmount: string, chain: string) =>
      `Claiming ${formattedAmount} on ${chain}`,
    claimSucceeded: (formattedAmount: string, chain: string) =>
      `Claimed ${formattedAmount} on ${chain}`,
    claimFailed: (chain: string) => `Claiming of G$ on ${chain} failed`,
    whitelistRequired: "Whitelisting required",
    faceVerificationRequired:
      "Before you can start to claim your GoodDollars you first need to pass face verification to whitelist your account.",
    verify: "Verify",
    privacyDisclaimer:
      "We take your privacy seriously. We only store some particularities/relief data in our database, not the photo of your face itself.",
    learnMore: "Learn more.",
    readyToClaim: "Ready to claim",
    justALittleLonger: "Just a little longer...",
    moreG$Coming: "More G$ coming soon",
    today: "Today:",
    claimersReceived: "claimers received",
    outOf: "out of",
    available: "available",
    G$Stats: "More G$ Stats",
    welcomeRewardDialog: {
      title: "Welcome reward claimed",
      bodyText: "Congratulations! You have claimed your welcome reward.",
      acceptBtnText: "OK",
    },
    inviteRewardDialog: {
      title: "Invite reward claimed",
      bodyText: "Congratulations! You have claimed your invite reward.",
      acceptBtnText: "OK",
    },
    insufficientGas: {
      title: "Insufficient gas",
      bodyText:
        "You don't have enough gas to claim your GoodDollars. Please top up your wallet with gas and try again.",
    },
    news: "News",
    inviteRewards: "Invite Rewards",
    inviteJoinInClaimBreakdown: "Invite registration",
    inviteJoinClaimInitiated: (chain: string) =>
      `Completing invite on ${chain}`,
    inviteJoinClaimSucceeded: (chain: string) => `Invite completed on ${chain}`,
  },
  options: {
    title: "Options",
    evmAddress: "EVM Address",
    activityHistory: "Activity History",
    support: "Help & Documentation",
    logout: "Logout",
    copyPublic: "Copy Public Address",
    copyPrivate: "Copy Private Key",
    copiedPublicKey: "Public address copied",
    copiedPrivateKey: "Private key copied",
    inviteFriends: "Invite Friends",
    confirmation: "Confirmation",
    privateKeyExportDisclaimer:
      "You are about to export your private key which grants full access to your wallet and any held assets. You are responsible for keeping this secure.",
    legal: "Legal",
    welcomeReward: "Welcome Reward",
    gotoGW1: "Legacy GoodWallet",
    privacyPolicy: "Privacy Policy",
    termsOfUse: "Terms of Use",
  },
  receive: {
    title: "Receive",
    scan: "Scan code to receive funds",
    error: "An error occurred while fetching the address.",
  },
  bubble: {
    locked: "Locked",
    unlock: "Unlock private balance",
    unlockShort: "Unlock private",
    unlockFailed: "Could not unlock your private balance",
    unlocking: "Unlocking…",
    unlockErrors: {
      signerUnavailable:
        "Your wallet is not ready to sign. Log in again and try again.",
      rejected: "The signature was cancelled.",
      network:
        "The privacy service is not responding. Check your connection and try again.",
      proxy:
        "The privacy service could not create your private key. Please try again.",
      timeout: "The privacy service took too long to answer. Please try again.",
      notOnboarded:
        "The privacy service did not return your private key. Please try again.",
      unknown: "Something went wrong. Please try again.",
    },
    shield: "Shield",
    unshield: "Unshield",
    shieldTitle: (symbol) => `Shield ${symbol}`,
    unshieldTitle: (symbol) => `Unshield ${symbol}`,
    shieldDescription:
      "Move public tokens into your private balance. The shielded amount is visible on-chain; private transfers from it are not.",
    unshieldDescription:
      "Move tokens from your private balance back to your public balance. The unshielded amount is visible on-chain.",
    max: "MAX",
    cancel: "Cancel",
    success: (action, amount) => `${action}: ${amount}`,
    failure: (action) => `${action} failed`,
    unshieldPending:
      "Unshield submitted. Your tokens are still being released; your balance will update shortly.",
    insufficientBalance: "Amount exceeds your public + private balance",
    exceedsPublicBalance: "Amount exceeds your public balance",
    exceedsPrivateBalance: "Amount exceeds your private balance",
    poweredBy: "Bubble by Soda Labs",
    includesPrivate: (amount) => `incl. ${amount} private`,
    privateBalanceUnavailable: "Private balance unavailable",
    privateBalanceUnreadable:
      "Your private balance could not be read right now, so the amount cannot be checked against it.",
    shieldUnshield: "Shield / Unshield",
    pendingClaims: (count) =>
      count === 1
        ? "1 unshield is waiting to be claimed"
        : `${count} unshields are waiting to be claimed`,
    claim: "Claim",
    claimSuccess: (symbol) => `Claimed your ${symbol}`,
    claimNotReady:
      "Not claimable yet. It may still be being released; try again shortly.",
    claimSettled:
      "Nothing left to claim: this unshield is already settled. It was removed from the list.",
    claimRemove: "Remove from the list",
    claimRemoveTitle: "Remove this claim from the list?",
    claimRemoveWarning:
      "GoodWallet will no longer show a Claim button for this unshield. Unclaimed tokens are not lost: they stay claimable on-chain, but not from GoodWallet.",
    claimRemoveConfirm: "Remove",
    unshieldParked:
      "Your unshield is waiting to be claimed. Claim it from the Shield / Unshield panel.",
    manage: "Manage private balance",
    manageUnavailable:
      "Your wallet is not ready yet. Log in again to manage your private balance.",
    manageTokenLabel: "Token to manage",
    manageHintLocked: "Unlock to see your private tokens",
    manageHintUnlocked: "Shield or unshield your tokens",
    activityShielded: "Shielded",
    activityUnshielded: "Unshielded",
    activitySentPrivately: "Sent",
    privateBadge: "Private",
    privateBadgeTitle: "Private: the amount is encrypted on-chain",
    shieldBadgeTitle:
      "Moves funds into or out of your private balance; this amount is public on-chain",
    amountHidden: "Amount hidden",
    txErrors: {
      insufficientGas: (nativeSymbol) =>
        `Not enough ${nativeSymbol} for the network fee. Add a little ${nativeSymbol} and try again.`,
      rejected: "The transaction was cancelled.",
      network:
        "The network is not responding. Check your connection and try again.",
      pendingTx:
        "Another transaction is still being processed. Wait a moment and try again.",
      reverted: "The network rejected this transaction. Nothing was moved.",
      confirmationTimeout:
        "Your transaction was sent but is taking longer than usual to confirm. Check the explorer before trying again.",
      unknown: "Something went wrong. Please try again.",
    },
    steps: {
      prepareKey: "Preparing a one-time key",
      signOnboarding: "Signing the unlock message",
      requestKey: "Requesting your private key",
      confirmApproval: "Waiting for the approval to confirm",
      confirmShield: "Waiting for the shield to confirm",
      encryptAmount: "Encrypting the amount",
      sendTransfer: "Sending the private transfer",
      confirmUnshield: "Waiting for the unshield request to confirm",
      confirmClaim: "Waiting for the claim to confirm",
      approve: (symbol) => `Approving ${symbol}`,
      shield: (symbol) => `Shielding ${symbol}`,
      unshield: (symbol) => `Unshielding ${symbol}`,
      awaitRelease: (symbol) => `Releasing your ${symbol}`,
      claim: (symbol) => `Claiming your ${symbol}`,
    },
    share: {
      openShare: "Share / Verify",
      title: "Private transaction sharing",
      tabsLabel: "Share or verify a private transaction",
      tabShare: "Share access",
      tabVerify: "Verify shared",
      recentLabel: "Recent private transfers",
      txHashLabel: "Transaction hash (0x...)",
      viewerLabel: "Viewer wallet address (0x...)",
      shareExplanation:
        "Grants this wallet on-chain permission to decrypt this transaction's amount. Only this transaction is shared.",
      grant: "Grant read access",
      grantedTitle: "Read access granted",
      alreadyPermittedTitle: "Access already granted",
      grantedDescription:
        "This wallet can now verify and decrypt the amount of this transaction.",
      alreadyPermittedDescription:
        "This wallet could already decrypt this transaction. No new permission was needed.",
      viewer: "Viewer",
      transaction: "Transaction",
      copyLink: "Copy verification link",
      copied: "Copied!",
      viewPermitTx: "View permit tx",
      shareAnother: "Share another",
      sharedByYou: "Shared by you",
      copyLinkShort: "Copy link",
      verifyTxHashLabel: "Shared transaction hash (0x...)",
      verify: "Verify & decrypt",
      verifyExplanation:
        "Checks on-chain that your wallet may read this transaction, then decrypts the amount with your own private key.",
      permittedLockedTitle: "Your wallet is permitted",
      permittedLockedDescription:
        "Unlock your private balance to decrypt the amount of this transaction.",
      unlockToDecrypt: "Unlock to decrypt amount",
      verifiedBadge: "On-chain permission verified",
      amount: "Amount",
      from: "From",
      to: "To",
      network: "Network",
      timestamp: "Time",
      viewOnExplorer: "View on explorer",
      notPermittedTitle: "Not permitted for your wallet",
      notPermittedDescription:
        "Ask the sender to grant read access to your wallet address.",
      yourWallet: "Your wallet",
      copyMyAddress: "Copy my address",
      shareProof: "Share proof of payment",
      sharePrivateTx: "Share private transaction",
      signInRequired: "Sign in to share or verify private transactions.",
      grantFailed: "Could not grant access",
      verifyFailed: "Could not verify",
      errors: {
        invalidHash:
          "Enter a valid transaction hash (0x followed by 64 characters).",
        invalidViewer:
          "Enter a valid wallet address (0x followed by 40 characters).",
        selfViewer: "That is your own wallet. Enter the viewer's address.",
        txNotFound: "This transaction was not found on Celo.",
        notConfidentialTransfer:
          "This transaction is not a private transfer, so there is nothing to share.",
        notAllowedToShare:
          "Only the sender or recipient of this transfer can share it.",
      },
    },
    privateSend: {
      // Step 1: Send form
      publicLabel: "Public",
      privateLabel: "Private",
      unlock: "Unlock",
      readyOneStep: "Ready from private balance · 1 step",
      shortTwoSteps: "Private balance is short · 2 steps",
      insufficient: "Not enough balance for this amount",
      lockedCue: "Unlock your private balance to see how many steps this takes",
      toggleTitle: "Send privately",
      on: "ON",
      off: "OFF",
      toggleSubtitle: "Hides transfer details on-chain",
      infoButtonLabel: "What does sending privately hide?",
      infoToday: "Today, the transfer amount is encrypted on-chain.",
      infoFuture:
        "In the future, privacy will expand to sender and recipient anonymity and hidden token types.",
      lowGasTitle: (nativeSymbol) =>
        `Add a little ${nativeSymbol} for the network fee`,
      lowGasSubtitle: (fee, nativeSymbol) =>
        `About ${fee} of ${nativeSymbol} is needed`,
      topUp: "Top up",
      topUpTitle: (nativeSymbol, networkName) =>
        `Add ${nativeSymbol} on the ${networkName} network`,
      topUpExplanation: (nativeSymbol, networkName, fee) =>
        `Network fees on ${networkName} are paid in ${nativeSymbol} (about ${fee} per transfer). Send ${nativeSymbol} on the ${networkName} network — not Ethereum — to your ${networkName} wallet address below.`,
      topUpAddressNote: (networkName) =>
        `${networkName} addresses start with 0x, just like Ethereum. When sending from an exchange or another wallet, make sure to pick the ${networkName} network.`,
      topUpAddressLabel: (networkName) => `Your ${networkName} address`,
      topUpScan: (nativeSymbol, networkName) =>
        `Scan to send ${nativeSymbol} on ${networkName}`,
      copyAddress: "Copy address",
      // Step 2: Review
      reviewTitle: "Review private send",
      privacyOn: "Privacy: ON",
      detailsHidden: "Amount encrypted on-chain",
      shieldVisibleNote: (amount) =>
        `Shielding ${amount} first is a public transaction: that amount is visible on-chain. The private transfer that follows is not.`,
      stepsBadge: (count) => (count === 1 ? "1 step" : `${count} steps`),
      oneStepNote:
        "Only 1 step when your private balance already covers the amount",
      approvalNote: (symbol) =>
        `Your first shield of ${symbol} also needs a one-time token approval`,
      from: "From",
      network: "Network",
      networkFee: "Network fee",
      confirm: "Confirm & send privately",
      back: "Back",
      // Step copy (review preview + progress)
      approveTitle: "One-time approval",
      approveDescription: (symbol) => `Allow shielding ${symbol}`,
      approveSigning: (symbol) =>
        `One-time token approval to allow shielding ${symbol}`,
      shieldTitle: (amount) => `Shield ${amount}`,
      shieldDescription: "Move to your private balance",
      shieldSigning: (amount) =>
        `Shield ${amount} into your private balance — funds stay in your wallet`,
      transferTitle: "Confidential transfer",
      transferDescription: (amount, recipient) =>
        `Send ${amount} privately to ${recipient}`,
      transferSigning: (amount, recipient) =>
        `Approve sending ${amount} privately to ${recipient}. Transfer details stay hidden on-chain.`,
      // Step 3: Progress
      progressTitle: "Sending privately",
      stepOf: (current, total) => `Step ${current} of ${total}`,
      action: "Action",
      amount: "Amount",
      to: "To",
      yourPrivateBalance: "Your private balance",
      fundsStay: "Funds stay in your wallet until signed",
      statusPreparing: "Preparing…",
      statusSigning: "Signing…",
      statusConfirming: "Confirming on the network…",
      statusVerifying: "Confirmed · verifying the private amount…",
      statusDone: "Done",
      statusUpNext: "Up next",
      statusInProgress: "In progress",
      statusFailed: "Failed",
      failedTitle: "Private send didn't go through",
      stillConfirmingTitle: "Still confirming",
      maybeSentTitle: "This transfer may have been sent",
      maybeSentNote:
        "Retry checks whether it went through before sending anything again. Don't send it again yourself until you have checked.",
      nothingSentError:
        "Nothing was sent: your private balance did not cover this amount. Retry to send it again.",
      replacedError:
        "Another transaction from your wallet replaced this one before it confirmed, so nothing was sent. Retry to send it again.",
      mismatchError:
        "The confirmed transaction could not be recognised as this private transfer, so it is not shown as sent. Check it on the explorer before sending again.",
      unsettledError:
        "We could not confirm whether this transaction went through, so nothing new was sent. Check it on the explorer before sending again.",
      retry: "Retry",
      // Step 4: Receipt
      sentPrivately: "Sent privately",
      sentUnverified: "Sent · amount not verified",
      unverifiedNote:
        "The transfer is confirmed on the network, but the amount it moved could not be read back to verify it. Check your private balance before sending again.",
      whatHappened: "What happened",
      networkFeePaid: "Network fee paid",
      done: "Done",
      viewOnExplorer: "View on explorer",
    },
  },
  send: {
    amount: "Amount",
    availableFunds: "available to send",
    cancelBtnLabel: "Cancel",
    clearBtnLabel: "Clear",
    closeBtnLabel: "Close",
    confirmBtnLabel: "Confirm",
    continueBtnLabel: "Continue",
    error: "Error",
    insufficientResourcesForNetworkCost: (unit, isEvm) =>
      `You don't have enough ${unit} to cover ${isEvm ? "gas" : "network fee"} costs`,
    lessThanMinimumAmount:
      "Amount is less than minimum sendable amount on network",
    max: "MAX",
    maxFeePerGas: "Max fee per gas",
    maxGasFee: "Max fee for transaction",
    noTokens: "No tokens available...",
    recent: "Recent",
    reviewTxBtnLabel: "Review Transaction",
    scanQrLabel: "Scan QR code",
    selectToken: "Select Token",
    sendDisclaimer:
      "Sending funds is a permanent action. For your security, be sure to own the wallet address listed.",
    sendFailure: "Failed to send",
    sending: "Sending",
    sendSuccess: "Succesfully sent",
    title: "Send",
    to: "To",
    toPlaceholder: {
      EVM: "Search, public address (0x), or ENS",
      BTC: "Public address bc1...",
      BTC_TESTNET: "Public address tb1...",
      DOGE: "Public address...",
      DOGE_TESTNET: "Public address...",
      SOLANA: "Public address...",
      SOLANA_DEVNET: "Public address...",
      XRP: "Public address...",
      XRP_TESTNET: "Public address...",
    },
    toPlaceholderGeneric: "Wallet address",
    totalCost: "Total cost",
  },
  invite: {
    title: "Invite Friends",
    reward: (amount: string) =>
      `Get a ${amount} reward every time a friend joins!`,
    inviteeReward: (amount: string) =>
      `(Your invitee will also receive ${amount} reward)`,
    how: "How it works",
    invite: "Your personal invite link",
    inviteCode: "Use invite code",
    inviteCodePlaceholder: "Place your invite code or link here",
    getReward: "Get Reward",
    totalRewards: "Total rewards earned",
    whoJoined: "Friends who joined",
    friendReminder:
      "Remind invited friends that they need to make their first G$ claim in order for you both to earn rewards",
    shareLink: "Share your personal invite link with your friends",
    ensureSignup: (minimumClaims: number) =>
      `Make sure they sign up and complete ${minimumClaims} claims`,
    daysEligibility: (minimumDays: number) =>
      `After ${minimumDays} days, the invite reward becomes available for them to claim`,
    rewardReceival: "When they claim it, both of you receive the reward",
    sponsoredBy: "Rewards pool is sponsored by",
    joined: "Joined",
    pending: "Pending",
    whitelistRequired:
      "You need to be whitelisted and claim to get an invite link.",
    joinToGetInviteLink:
      "Please join the GoodDollar community to get your invite link",
  },
  legal: {
    title: "Legal",
    terms: "Terms of Use",
    privacy: "Privacy Policy",
  },
  welcomeReward: {
    header: "Welcome to the new GoodWallet!",
    eligibility: "You are eligible for",
    description: (formattedAmount: string) =>
      `${formattedAmount} will be sent to your wallet after you've claimed for the first time in the new GoodWallet!`,
    continueButton: "Continue",
  },
  swap: {
    tokenInformation: {
      token: "Token",
      chain: "Chain",
      marketCap: "Market Cap",
      volume: "Volume 24H",
      address: "Address",
      price: "Price",
    },
    firstTimeDialog: {
      title: "How swaps work",
      body: "You can swap over 10,000 tokens across multiple blockchains.\nMake sure you have enough gas on the selected chain.\nSome swaps may take a few minutes to complete.",
      acceptBtn: "I understand",
    },
    title: "Swap",
    searchPlaceholder: "Search token",
    selectBoxFromHeader: "From",
    selectBoxFromPlaceholder: "Select an origin token",
    selectBoxToHeader: "To",
    selectBoxToPlaceholder: "Select a destination token",
    amountInputBoxHeader: "You pay",
    amountInputBoxPlaceholder: "Please select an origin token",
    routesNoRoutesTag: "No routes available",
    routesReviewBtn: "Review",
    routesSearchingTag: "Searching for routes",
    routesSelectRouteTag: "Select a route",
    swapDialog: {
      title: "Review your transaction",
      acceptBtnText: "Swap",
      rejectBtnText: "Cancel",
    },
    swapNotification: {
      swapInitiated: (formattedFromAmount: string, toSymbol: string) =>
        `Swapping ${formattedFromAmount} to ${toSymbol}`,
      swapSucceeded: (formattedFromAmount: string, toSymbol: string) =>
        `Swapped ${formattedFromAmount} to ${toSymbol}`,
      swapFailed: (formattedFromAmount: string, toSymbol: string) =>
        `Failed to swap ${formattedFromAmount} to ${toSymbol}`,
      swapSlow:
        "This swap is taking longer than expected. Please check back in a few minutes.",
      userFriendlyErrors: {
        gasPrecheckFailed:
          "Insufficient balance for gas and value. Please try again.",
      },
    },
    errors: {
      originEqualsTarget: "Origin and target tokens are the same",
      invalidAmount: "Invalid amount",
      originChainNotSupported: "Origin chain not supported",
      targetChainNotSupported: "Target chain not supported",
      insufficientBalanceForGas: {
        title: "Insufficient balance for gas",
        text: "You don't have enough gas to complete the transaction. You need at least:",
        seperator: "on",
      },
    },
  },
  installApp: {
    clickShareIcon: "Click the share icon",
    addToHomeScreen: "and then Add to Home Screen",
    automatic: {
      title: "Install GoodWallet",
      bodyText:
        "For easy access to collecting your daily GoodDollars, press Ok to install it.",
    },
    manual: {
      title: "Remember to install or bookmark this page",
      bodyText:
        "For easy access to collecting your daily GoodDollars, remember to bookmark or add this shortcut to your home screen.",
    },
  },
  qrReader: {
    cameraAccessDeniedTitle: "Camera access denied!",
    cameraAccessDeniedBody:
      "Please allow this app to access your camera to scan QR codes. Then reload this page.",
  },
  walletConnect: {
    scanQrCode: "Scan QR Code",
    wcUriName: "WalletConnect URI",
    wcUriPlaceholder: "Enter WalletConnect URI",
    connectBtnText: "Connect",
    disconnectBtnText: "Disconnect",
    readyToConnectStatus: "Ready to connect",
    connectedStatus: "Connected",
    errorTitle: "Error",
  },
  onboarding: {
    slides: [
      {
        title: "Welcome to your new & improved GoodWallet!",
        description:
          "GoodWallet is your gateway to the world of cryptocurrencies. You can easily check out thousands of them and send and receive crypto with a few clicks.",
      },
      {
        title: "Swap crypto across currencies and networks",
        description:
          'Use the "Swap" button on the home screen to easily swap and bridge currencies within or across networks!',
      },
      {
        title: "One-click GoodDollar claims",
        description:
          "Use the Claim button on the home screen to claim from all chains with one click!",
      },
      {
        title: "And if you're an existing GoodWallet user...",
        description:
          "If you've used a previous version of GoodWallet, please make sure to login using the same authentication provider & credentials to retrieve your existing account.",
      },
    ],
  },
}
export default en
