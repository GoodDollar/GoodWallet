import type { TypedTranslations } from "../types"

const da: TypedTranslations = {
  privacy: {
    bannerTitle: "Privatlivsindstillinger",
    mainDescription:
      "Vi bruger essentielle tjenester, fejlsporing og analysesporing for at give den bedste oplevelse. Du kan administrere dine præferencer nedenfor.",
    customizeButtonLabel: "Tilpas",
    acceptAllButtonLabel: "Accepter alle",
    rejectAllButtonLabel: "Afvis ikke-essentielle",
    customizeDescription:
      "Vælg hvilke tjenester du vil aktivere. Essentielle tjenester er altid aktive.",
    essentialsLabel: "Essentielle tjenester",
    essentialsDescription:
      "Godkendelse, blockchain-forbindelse og grundlæggende wallet-funktionalitet. Altid aktiv.",
    errorTrackingLabel: "Fejlsporing",
    errorTrackingDescription:
      "Sporer tekniske fejl og nedbrud for at forbedre app-stabiliteten. Ingen personlige data indsamles.",
    analyticsTrackingLabel: "Analysesporing",
    analyticsTrackingDescription:
      "Sporer hvordan du bruger appen for at hjælpe os med at forbedre funktioner. Inkluderer wallet-adresser.",
    backButtonLabel: "Tilbage",
    saveButtonLabel: "Gem mine præferencer",
  },
  fund: {
    mainDisclaimer: "Du vil nu blive omdirigeret til vores betroede udbyder.",
    continueButtonText: "fortsæt",
  },
  login: {
    signinText: "Log ind for at benytte din GoodWallet",
    failedNotification: "Log ind fejlede. Prøv igen",
    google: "Fortsæt ved Google",
    facebook: "Fortsæt ved Facebook",
    pwdless: "Fortsæt via SMS-kode",
    legalText: {
      preText: "Ved at logge ind og fortsætte, accepterer du vores",
      terms: "Vilkår for brug",
      midText: "og",
      privacy: "Privatlivspolitik",
    },
    dialog: {
      title: "Velkommen til New GoodWallet",
      body: "Hvis du bruger en tidligere version af GoodWallet, skal du sørge for at logge ind med den samme godkendelsesudbyder, markeret med blå, og legitimationsoplysninger for at hente din eksisterende konto.",
      acceptBtnText: "OK",
    },
  },
  home: {
    pwaConfirmAlert: "En ny version er tilgængelig, opdater?",
    fund: "Fund",
    send: "Send",
    receive: "Modtag",
    swap: "Swap",
    claim: "Gør krav på",
    walletConnect: "WalletConnect",
    inviteRewards: "Invitationsbelønninger",
    deposit: "Indbetal",
    crypto: "Krypto",
    news: "Nyheder",
    activity: "Aktivitet",
    allTokens: "Alle",
    gooddollar: "GoodDollar",
    noTokens: {
      title: "Ingen Tokens Endnu",
      description:
        "Din liste over tokens vil vises her, når du har tilføjet midler ved at kræve GoodDollar, modtage krypto, eller købe krypto direkte.",
    },
    noActivity: {
      title: "Ingen Aktivitet Endnu",
      description:
        "Efter du sender, modtager, bytter eller kræver tokens, vil en komplet historik over dine transaktioner blive vist her.",
    },
  },
  gooddollar: {
    title: "GoodDollar",
    claim: "Gør krav på",
    claimInitiated: (amount: string, chain: string) =>
      `Gør krav på ${amount} G$ på ${chain}`,
    claimSucceeded: (amount: string, chain: string) =>
      `Der blev gjort krav på ${amount} G$ på ${chain}`,
    claimFailed: (chain: string) =>
      `Der opstod en fejl ved gøre krav på på ${chain}`,
    whitelistRequired: "Whitelisting påkrævet",
    faceVerificationRequired:
      "Før du kan begynde at gøre krav på GoodDollars skal der opsættes godkendelse via ansigtsgenkendelse.",
    verify: "Godkend",
    privacyDisclaimer:
      "Vi tager dit privatliv alvorligt. Vi gemmer kun nogle udvalgte parametre i vores database, ikke selve billedet af dit ansigt.",
    learnMore: "Lær mere.",
    readyToClaim: "Klar til at gøre krav på",
    justALittleLonger: "Bare lidt længere...",
    moreG$Coming: "Flere G$ kommer snart",
    today: "I dag:",
    claimersReceived: "modtagere har gjort krav på",
    outOf: "ud af",
    available: "tilgængelig",
    G$Stats: "Flere G$ Statistikker",
    welcomeRewardDialog: {
      title: "Velkomst bonus indløst",
      bodyText: "Tillykke! Du har indløst din velkomst bonus.",
      acceptBtnText: "OK",
    },
    inviteRewardDialog: {
      title: "Invitations bonus indløst",
      bodyText: "Tillykke! Du har indløst din invitations bonus.",
      acceptBtnText: "OK",
    },
    insufficientGas: {
      title: "Utilstrækkelig gas",
      bodyText:
        "Du har ikke nok gas til at gøre krav på dine GoodDollars. Venligst fyld din wallet op med gas og prøv igen.",
    },
    news: "Nyheder",
    inviteRewards: "Invitationsbelønningers",
    inviteJoinInClaimBreakdown: "Invitationsregistrering",
    inviteJoinClaimInitiated: (chain: string) =>
      `Fuldfører invitation på ${chain}`,
    inviteJoinClaimSucceeded: (chain: string) =>
      `Invitation fuldført på ${chain}`,
  },
  options: {
    title: "Indstillinger",
    evmAddress: "EVM Adresser",
    activityHistory: "Aktivitetshistorik",
    support: "Hjælp og Dokumentation",
    logout: "Log ud",
    copyPublic: "Kopier offentlig adresse",
    copyPrivate: "Kopier privat adresse",
    copiedPublicKey: "Offentlig adresse kopieret",
    copiedPrivateKey: "Privat adresse kopieret",
    inviteFriends: "Inviter Venner",
    confirmation: "Bekræftelse",
    privateKeyExportDisclaimer:
      "Du er ved at eksportere din private nøgle, som giver fuld adgang til din wallet og alle dine aktiver. Du er ansvarlig for at holde den sikker.",
    legal: "Juridisk",
    welcomeReward: "Velkomstbelønning",
    gotoGW1: "Gammel GoodWallet",
    privacyPolicy: "Privatlivspolitik",
    termsOfUse: "Vilkår for brug",
  },
  receive: {
    title: "Modtag",
    scan: "Scan kode for at modtage midler",
    error: "Der opstod en fejl under hentning af adressen.",
  },
  bubble: {
    locked: "Låst",
    unlock: "Lås privat saldo op",
    unlockShort: "Lås privat op",
    unlockFailed: "Kunne ikke låse din private saldo op",
    unlocking: "Låser op…",
    unlockErrors: {
      signerUnavailable:
        "Din wallet er ikke klar til at signere. Log ind igen og prøv igen.",
      rejected: "Signaturen blev annulleret.",
      network:
        "Privatlivstjenesten svarer ikke. Tjek din forbindelse og prøv igen.",
      proxy:
        "Privatlivstjenesten kunne ikke oprette din private nøgle. Prøv igen.",
      timeout: "Privatlivstjenesten var for længe om at svare. Prøv igen.",
      notOnboarded:
        "Privatlivstjenesten returnerede ikke din private nøgle. Prøv igen.",
      unknown: "Noget gik galt. Prøv igen.",
    },
    shield: "Beskyt",
    unshield: "Frigiv",
    shieldTitle: (symbol) => `Beskyt ${symbol}`,
    unshieldTitle: (symbol) => `Frigiv ${symbol}`,
    shieldDescription:
      "Flyt offentlige tokens til din private saldo. Det beskyttede beløb er synligt on-chain; private overførsler derfra er ikke.",
    unshieldDescription:
      "Flyt tokens fra din private saldo tilbage til din offentlige saldo. Det frigivne beløb er synligt on-chain.",
    max: "MAX",
    cancel: "Annuller",
    success: (action, amount) => `${action}: ${amount}`,
    failure: (action) => `${action} mislykkedes`,
    unshieldPending:
      "Frigivelse sendt. Dine tokens frigives stadig; din saldo opdateres snart.",
    insufficientBalance: "Beløbet overstiger din offentlige + private saldo",
    exceedsPublicBalance: "Beløbet overstiger din offentlige saldo",
    exceedsPrivateBalance: "Beløbet overstiger din private saldo",
    poweredBy: "Bubble af Soda Labs",
    includesPrivate: (amount) => `inkl. ${amount} privat`,
    privateBalanceUnavailable: "Privat saldo utilgængelig",
    privateBalanceUnreadable:
      "Din private saldo kunne ikke læses lige nu, så beløbet kan ikke kontrolleres mod den.",
    shieldUnshield: "Beskyt / Frigiv",
    pendingClaims: (count) =>
      count === 1
        ? "1 frigivelse venter på at blive hentet"
        : `${count} frigivelser venter på at blive hentet`,
    claim: "Hent",
    claimSuccess: (symbol) => `Dine ${symbol} er hentet`,
    claimNotReady:
      "Kan ikke hentes endnu. Den frigives muligvis stadig; prøv igen om lidt.",
    claimSettled:
      "Der er intet tilbage at hente: denne frigivelse er allerede afsluttet. Den er fjernet fra listen.",
    claimRemove: "Fjern fra listen",
    claimRemoveTitle: "Fjern denne frigivelse fra listen?",
    claimRemoveWarning:
      "GoodWallet viser ikke længere en Hent-knap for denne frigivelse. Tokens, der ikke er hentet, går ikke tabt: de kan stadig hentes on-chain, men ikke fra GoodWallet.",
    claimRemoveConfirm: "Fjern",
    unshieldParked:
      "Din frigivelse venter på at blive hentet. Hent den fra Beskyt / Frigiv-panelet.",
    manage: "Administrer privat saldo",
    manageUnavailable:
      "Din wallet er ikke klar endnu. Log ind igen for at administrere din private saldo.",
    manageTokenLabel: "Token der skal administreres",
    manageHintLocked: "Lås op for at se dine private tokens",
    manageHintUnlocked: "Beskyt eller frigiv dine tokens",
    activityShielded: "Beskyttet",
    activityUnshielded: "Frigivet",
    activitySentPrivately: "Sendt",
    privateBadge: "Privat",
    privateBadgeTitle: "Privat: beløbet er krypteret on-chain",
    shieldBadgeTitle:
      "Flytter midler til eller fra din private saldo; dette beløb er offentligt on-chain",
    amountHidden: "Beløb skjult",
    txErrors: {
      insufficientGas: (nativeSymbol) =>
        `Ikke nok ${nativeSymbol} til netværksgebyret. Tilføj lidt ${nativeSymbol} og prøv igen.`,
      rejected: "Transaktionen blev annulleret.",
      network: "Netværket svarer ikke. Tjek din forbindelse og prøv igen.",
      pendingTx:
        "En anden transaktion behandles stadig. Vent et øjeblik og prøv igen.",
      reverted: "Netværket afviste transaktionen. Intet blev flyttet.",
      confirmationTimeout:
        "Din transaktion er sendt, men bekræftelsen tager længere tid end normalt. Tjek explorer, før du prøver igen.",
      unknown: "Noget gik galt. Prøv igen.",
    },
    steps: {
      prepareKey: "Forbereder en engangsnøgle",
      signOnboarding: "Signerer oplåsningsbeskeden",
      requestKey: "Henter din private nøgle",
      confirmApproval: "Venter på at godkendelsen bekræftes",
      confirmShield: "Venter på at beskyttelsen bekræftes",
      encryptAmount: "Krypterer beløbet",
      sendTransfer: "Sender den private overførsel",
      confirmUnshield: "Venter på at frigivelsesanmodningen bekræftes",
      confirmClaim: "Venter på at hentningen bekræftes",
      approve: (symbol) => `Godkender ${symbol}`,
      shield: (symbol) => `Beskytter ${symbol}`,
      unshield: (symbol) => `Frigiver ${symbol}`,
      awaitRelease: (symbol) => `Frigiver dine ${symbol}`,
      claim: (symbol) => `Henter dine ${symbol}`,
    },
    share: {
      openShare: "Del / Bekræft",
      title: "Deling af private transaktioner",
      tabsLabel: "Del eller bekræft en privat transaktion",
      tabShare: "Del adgang",
      tabVerify: "Bekræft delt",
      recentLabel: "Seneste private overførsler",
      txHashLabel: "Transaktions-hash (0x...)",
      viewerLabel: "Modtagerens wallet-adresse (0x...)",
      shareExplanation:
        "Giver denne wallet on-chain tilladelse til at dekryptere beløbet i denne transaktion. Kun denne transaktion deles.",
      grant: "Giv læseadgang",
      grantedTitle: "Læseadgang givet",
      alreadyPermittedTitle: "Adgang allerede givet",
      grantedDescription:
        "Denne wallet kan nu bekræfte og dekryptere beløbet i denne transaktion.",
      alreadyPermittedDescription:
        "Denne wallet kunne allerede dekryptere transaktionen. Der krævedes ingen ny tilladelse.",
      viewer: "Modtager",
      transaction: "Transaktion",
      copyLink: "Kopiér bekræftelseslink",
      copied: "Kopieret!",
      viewPermitTx: "Se tilladelses-tx",
      shareAnother: "Del en anden",
      sharedByYou: "Delt af dig",
      copyLinkShort: "Kopiér link",
      verifyTxHashLabel: "Delt transaktions-hash (0x...)",
      verify: "Bekræft og dekryptér",
      verifyExplanation:
        "Tjekker on-chain, at din wallet må læse transaktionen, og dekrypterer derefter beløbet med din egen private nøgle.",
      permittedLockedTitle: "Din wallet har tilladelse",
      permittedLockedDescription:
        "Lås din private saldo op for at dekryptere beløbet i denne transaktion.",
      unlockToDecrypt: "Lås op for at dekryptere beløbet",
      verifiedBadge: "On-chain tilladelse bekræftet",
      amount: "Beløb",
      from: "Fra",
      to: "Til",
      network: "Netværk",
      timestamp: "Tidspunkt",
      viewOnExplorer: "Se i explorer",
      notPermittedTitle: "Ikke tilladt for din wallet",
      notPermittedDescription:
        "Bed afsenderen om at give læseadgang til din wallet-adresse.",
      yourWallet: "Din wallet",
      copyMyAddress: "Kopiér min adresse",
      shareProof: "Del betalingsbevis",
      sharePrivateTx: "Del privat transaktion",
      signInRequired:
        "Log ind for at dele eller bekræfte private transaktioner.",
      grantFailed: "Kunne ikke give adgang",
      verifyFailed: "Kunne ikke bekræfte",
      errors: {
        invalidHash:
          "Indtast en gyldig transaktions-hash (0x efterfulgt af 64 tegn).",
        invalidViewer:
          "Indtast en gyldig wallet-adresse (0x efterfulgt af 40 tegn).",
        selfViewer: "Det er din egen wallet. Indtast modtagerens adresse.",
        txNotFound: "Transaktionen blev ikke fundet på Celo.",
        notConfidentialTransfer:
          "Transaktionen er ikke en privat overførsel, så der er intet at dele.",
        notAllowedToShare:
          "Kun afsenderen eller modtageren af overførslen kan dele den.",
      },
    },
    privateSend: {
      // Trin 1: Send-formular
      publicLabel: "Offentlig",
      privateLabel: "Privat",
      unlock: "Lås op",
      readyOneStep: "Klar fra privat saldo · 1 trin",
      shortTwoSteps: "Privat saldo rækker ikke · 2 trin",
      insufficient: "Ikke nok saldo til dette beløb",
      lockedCue:
        "Lås din private saldo op for at se, hvor mange trin det kræver",
      toggleTitle: "Send privat",
      on: "TIL",
      off: "FRA",
      toggleSubtitle: "Skjuler overførselsdetaljer on-chain",
      infoButtonLabel: "Hvad skjuler en privat afsendelse?",
      infoToday: "I dag krypteres overførselsbeløbet on-chain.",
      infoFuture:
        "Fremover udvides privatlivet til anonym afsender og modtager samt skjulte tokentyper.",
      lowGasTitle: (nativeSymbol) =>
        `Tilføj lidt ${nativeSymbol} til netværksgebyret`,
      lowGasSubtitle: (fee, nativeSymbol) =>
        `Der skal bruges ca. ${fee} i ${nativeSymbol}`,
      topUp: "Fyld op",
      topUpTitle: (nativeSymbol, networkName) =>
        `Tilføj ${nativeSymbol} på ${networkName}-netværket`,
      topUpExplanation: (nativeSymbol, networkName, fee) =>
        `Netværksgebyrer på ${networkName} betales i ${nativeSymbol} (ca. ${fee} pr. overførsel). Send ${nativeSymbol} på ${networkName}-netværket — ikke Ethereum — til din ${networkName}-wallet-adresse nedenfor.`,
      topUpAddressNote: (networkName) =>
        `${networkName}-adresser starter med 0x ligesom Ethereum. Når du sender fra en børs eller en anden wallet, skal du vælge ${networkName}-netværket.`,
      topUpAddressLabel: (networkName) => `Din ${networkName}-adresse`,
      topUpScan: (nativeSymbol, networkName) =>
        `Scan for at sende ${nativeSymbol} på ${networkName}`,
      copyAddress: "Kopiér adresse",
      // Trin 2: Gennemse
      reviewTitle: "Gennemse privat afsendelse",
      privacyOn: "Privatliv: TIL",
      detailsHidden: "Beløbet er krypteret on-chain",
      shieldVisibleNote: (amount) =>
        `At beskytte ${amount} først er en offentlig transaktion: det beløb er synligt on-chain. Den private overførsel bagefter er ikke.`,
      stepsBadge: (count) => (count === 1 ? "1 trin" : `${count} trin`),
      oneStepNote: "Kun 1 trin, når din private saldo allerede dækker beløbet",
      approvalNote: (symbol) =>
        `Din første beskyttelse af ${symbol} kræver også en engangsgodkendelse af token`,
      from: "Fra",
      network: "Netværk",
      networkFee: "Netværksgebyr",
      confirm: "Bekræft og send privat",
      back: "Tilbage",
      // Trintekster (gennemse + fremskridt)
      approveTitle: "Engangsgodkendelse",
      approveDescription: (symbol) => `Tillad beskyttelse af ${symbol}`,
      approveSigning: (symbol) =>
        `Engangsgodkendelse af token, så ${symbol} kan beskyttes`,
      shieldTitle: (amount) => `Beskyt ${amount}`,
      shieldDescription: "Flyt til din private saldo",
      shieldSigning: (amount) =>
        `Beskyt ${amount} i din private saldo — midlerne bliver i din wallet`,
      transferTitle: "Fortrolig overførsel",
      transferDescription: (amount, recipient) =>
        `Send ${amount} privat til ${recipient}`,
      transferSigning: (amount, recipient) =>
        `Godkend at sende ${amount} privat til ${recipient}. Overførselsdetaljerne forbliver skjult on-chain.`,
      // Trin 3: Fremskridt
      progressTitle: "Sender privat",
      stepOf: (current, total) => `Trin ${current} af ${total}`,
      action: "Handling",
      amount: "Beløb",
      to: "Til",
      yourPrivateBalance: "Din private saldo",
      fundsStay: "Midlerne bliver i din wallet, indtil der er underskrevet",
      statusPreparing: "Forbereder…",
      statusSigning: "Underskriver…",
      statusConfirming: "Bekræftes på netværket…",
      statusVerifying: "Bekræftet · det private beløb kontrolleres…",
      statusDone: "Færdig",
      statusUpNext: "Næste",
      statusInProgress: "I gang",
      statusFailed: "Fejlede",
      failedTitle: "Den private afsendelse gik ikke igennem",
      stillConfirmingTitle: "Bekræftes stadig",
      maybeSentTitle: "Overførslen kan være blevet sendt",
      maybeSentNote:
        "Prøv igen tjekker, om den gik igennem, før der sendes noget igen. Send den ikke selv igen, før du har tjekket.",
      nothingSentError:
        "Intet blev sendt: din private saldo dækkede ikke beløbet. Prøv igen for at sende det.",
      replacedError:
        "En anden transaktion fra din wallet erstattede denne, før den blev bekræftet, så intet blev sendt. Prøv igen for at sende det.",
      mismatchError:
        "Den bekræftede transaktion kunne ikke genkendes som denne private overførsel, så den vises ikke som sendt. Tjek den i explorer, før du sender igen.",
      unsettledError:
        "Vi kunne ikke bekræfte, om denne transaktion gik igennem, så der blev ikke sendt noget nyt. Tjek den i explorer, før du sender igen.",
      retry: "Prøv igen",
      // Trin 4: Kvittering
      sentPrivately: "Sendt privat",
      sentUnverified: "Sendt · beløbet er ikke kontrolleret",
      unverifiedNote:
        "Overførslen er bekræftet på netværket, men det flyttede beløb kunne ikke læses tilbage og kontrolleres. Tjek din private saldo, før du sender igen.",
      whatHappened: "Hvad skete der",
      networkFeePaid: "Betalt netværksgebyr",
      done: "Færdig",
      viewOnExplorer: "Se i explorer",
    },
  },
  send: {
    amount: "Beløb",
    availableFunds: "tilgængelig til at blive sendt",
    cancelBtnLabel: "Annuller",
    clearBtnLabel: "Ryd",
    closeBtnLabel: "Luk",
    confirmBtnLabel: "Bekræft",
    continueBtnLabel: "Fortsætte",
    error: "Fejl",
    insufficientResourcesForNetworkCost: (unit, isEvm) =>
      `Du har ikke nok ${unit} til at dække ${isEvm ? "gas " : "netværks"}omkostninger`,
    lessThanMinimumAmount:
      "Beløbet er mindre end det mindste sendbare beløb på netværket",
    max: "MAKS",
    maxFeePerGas: "Maks Omkostning Per Gas",
    maxGasFee: "Maks gebyr for transaktioner",
    noTokens: "Ingen tokens tilgængelige...",
    recent: "Seneste",
    reviewTxBtnLabel: "Gennemse Transaktion",
    scanQrLabel: "Scan QR kode",
    selectToken: "Vælg Token",
    sendDisclaimer:
      "At sende midler er en permanent handling. For din sikkerhed, sørg for at eje den anførte wallet adresse.",
    sendFailure: "Afsendelse mislykkedes",
    sending: "Sender",
    sendSuccess: "Afsendelse succesfuld",
    title: "Send",
    to: "Til",
    toPlaceholder: {
      EVM: "Søg, offentlig adresse (0x), eller ENS",
      BTC: "Offentlig addresse bc1...",
      BTC_TESTNET: "Offentlig addresse tb1...",
      DOGE: "Offentlig addresse...",
      DOGE_TESTNET: "Offentlig addresse...",
      SOLANA: "Offentlig addresse...",
      SOLANA_DEVNET: "Offentlig addresse...",
      XRP: "Offentlig addresse...",
      XRP_TESTNET: "Offentlig addresse...",
    },
    toPlaceholderGeneric: "Wallet addresse",
    totalCost: "Udgifter i alt",
  },
  invite: {
    title: "Inviter Venner",
    reward: (amount: string) =>
      `Få en belønning på ${amount} hver gang en ven tilmelder sig!`,
    inviteeReward: (amount: string) =>
      `(Den ven du inviterer vil også modtage en belønning på ${amount})`,
    how: "Hvordan det fungerer",
    invite: "Dit personlige invitationslink",
    inviteCode: "Benyt invitationskode",
    inviteCodePlaceholder: "Indsæt din invitationskode her",
    getReward: "Modtag Belønning",
    totalRewards: "Samlet belønning optjent",
    whoJoined: "Venner der har tilmeldt sig",
    friendReminder:
      "Mind inviterede venner om, at de skal gøre krav på deres G$ mindst én gang, for at I begge kan tjene jeres belønninger",
    shareLink: "Del dit personlige invitationslink med dine venner",
    ensureSignup: (minimumClaims: number) =>
      `Sørg for, at de tilmelder sig og gennemfører ${minimumClaims} krav`,
    daysEligibility: (minimumDays: number) =>
      `Efter ${minimumDays} dage bliver invitationsbelønningen tilgængelig for dem at gøre krav på`,
    rewardReceival: "Når de gør krav på den, modtager I begge belønningen",
    sponsoredBy: "Puljen af belønninger er sponsoreret af",
    joined: "Tilmeldt",
    pending: "Afventer",
    whitelistRequired:
      "Du skal være whitelisted og gøre krav på G$ for at få et invitationslink.",
    joinToGetInviteLink:
      "Tilmeld dig venligst GoodDollar fællesskabet for at få dit invitationslink",
  },
  legal: {
    title: "Juridisk",
    terms: "Vilkår",
    privacy: "Privatliv",
  },
  welcomeReward: {
    header: "Velkommen til den nye GoodWallet!",
    eligibility: "Du er berettiget til",
    description: (formattedAmount: string) =>
      `${formattedAmount} vil blive sendt til din wallet, efter du har "gjort krav på" for første gang i den nye GoodWallet!`,
    continueButton: "Fortsæt",
  },
  swap: {
    tokenInformation: {
      token: "Token",
      chain: "Kæde",
      marketCap: "Markedsværdi",
      volume: "Volumen 24T",
      address: "Adresse",
      price: "Pris",
    },
    firstTimeDialog: {
      title: "Hvordan fungerer swaps",
      body: "Du kan swappe over 10.000 tokens på tværs af flere blockchains.\nSørg for, at du har nok gas på den valgte blockchain.\nNogle swaps kan tage et par minutter at gennemføre.",
      acceptBtn: "Jeg forstår",
    },
    title: "Swap",
    searchPlaceholder: "Søg token",
    selectBoxFromHeader: "Fra",
    selectBoxFromPlaceholder: "Vælg en oprindelig token",
    selectBoxToHeader: "Til",
    selectBoxToPlaceholder: "Vælg en destinations token",
    amountInputBoxHeader: "Du betaler",
    amountInputBoxPlaceholder: "Vælg venligst en oprindelig token",
    routesNoRoutesTag: "Ingen ruter tilgængelige",
    routesReviewBtn: "Gennemse",
    routesSearchingTag: "Søger efter ruter",
    routesSelectRouteTag: "Vælg en rute",
    swapDialog: {
      title: "Gennemse din transaktion",
      acceptBtnText: "Byt",
      rejectBtnText: "Annuller",
    },
    swapNotification: {
      swapInitiated: (formattedFromAmount: string, toSymbol: string) =>
        `Veksler ${formattedFromAmount} til ${toSymbol}`,
      swapSucceeded: (formattedFromAmount: string, toSymbol: string) =>
        `Vekslede ${formattedFromAmount} til ${toSymbol}`,
      swapFailed: (formattedFromAmount: string, toSymbol: string) =>
        `Fejlede at veksle ${formattedFromAmount} til ${toSymbol}`,
      swapSlow:
        "Handlingen tager længere tid end forventet. Prøv igen om et par minutter.",
      userFriendlyErrors: {
        gasPrecheckFailed:
          "Utilstrækkelig balance til gas og værdi. Prøv igen.",
      },
    },
    errors: {
      originEqualsTarget: "Til og fra tokens er de samme",
      invalidAmount: "Ugyldigt beløb",
      originChainNotSupported: "fra-chain ikke understøttet",
      targetChainNotSupported: "til-chain ikke understøttet",
      insufficientBalanceForGas: {
        title: "Utilstrækkelig balance til Gas",
        text: "Du har ikke nok gas til at gennemføre transaktionen. Du skal have mindst:",
        seperator: "på",
      },
    },
  },
  installApp: {
    clickShareIcon: "Klik på delingsikonet",
    addToHomeScreen: "og tilføj derefter til hjemmeskærmen",
    automatic: {
      title: "Installér GoodWallet",
      bodyText:
        "For nem adgang til at indsamle dine daglige GoodDollars, tryk ok for at installere. ",
    },
    manual: {
      title: "Husk at installere eller bogmærke denne side",
      bodyText:
        "For nem adgang til at indsamle dine daglige GoodDollars, husk at bogmærke eller tilføje en genvej på din hjemmeskærm.",
    },
  },
  qrReader: {
    cameraAccessDeniedTitle: "Adgang til kamera nægtet!",
    cameraAccessDeniedBody:
      "Venligst tillad denne app at få adgang til dit kamera, så du kan scanne QR-koder. Derefter skal du genindlæse denne side.",
  },
  walletConnect: {
    scanQrCode: "Scan QR-kode",
    wcUriName: "WalletConnect URI",
    wcUriPlaceholder: "Indsæt WalletConnect URI her",
    connectBtnText: "Forbind",
    disconnectBtnText: "Frakobl",
    readyToConnectStatus: "Klar til at forbinde",
    connectedStatus: "Forbundet",
    errorTitle: "Fejl",
  },
  onboarding: {
    slides: [
      {
        title: "Velkommen til din nye og forbedrede GoodWallet!",
        description:
          "GoodWallet er din gateway til verden af kryptovalutaer. Du kan nemt tjekke tusindvis af dem og sende og modtage krypto med et par klik.",
      },
      {
        title: "Byt krypto over valutaer og netværk",
        description:
          'Brug "Byt" knappen på startskærmen for at bytte og bro valutaer inden for eller på tværs af netværk!',
      },
      {
        title: "Et-klik GoodDollar krav",
        description:
          "Brug Krav knappen på startskærmen for at kræve fra alle kæder med et enkelt klik!",
      },
      {
        title: "Og hvis du er en eksisterende GoodWallet bruger...",
        description:
          "Hvis du har brugt en tidligere version af GoodWallet, skal du sørge for at logge ind med den samme godkendelsesudbyder og legitimationsoplysninger for at hente din eksisterende konto.",
      },
    ],
  },
}
export default da
