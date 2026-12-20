// Wording for the member area on the website (/account): src/member. Kept apart from strings/index.ts, which the
// staff console shares.
export const mt = {
  // Website links in the member area's header and footer (same site, so relative addresses).
  siteHomeLabel: 'Stories for All, website home',
  siteBooks: 'Books',
  sitePlans: 'Plans',
  siteBranches: 'Branches',
  siteHowItWorks: 'How it works',
  footerTagline: 'Every book begins a new story.',
  footerLibrary: 'Library',
  footerStories: 'Stories',
  footerBooks: 'Trending and new books',
  footerPlans: 'Plans and prices',
  footerBranches: 'Branches and hours',
  footerFranchise: 'Open a franchise',
  footerContact: 'Contact',
  footerLegal: (year: number) => `© ${year} Stories for All · storiesforall.in`,
  lookGroup: 'Website look',
  look: 'Look:',
  lookCandy: 'Candy',
  lookLibrary: 'Reading room',

  // Short labels for the bottom tab bar on phones. Each is part of the page's full name (the tab's accessible name),
  // so what a phone shows is also what voice control and screen readers hear.
  tabHome: 'Account',
  tabExplore: 'Explore',
  tabMyBooks: 'Books',
  tabMembership: 'Membership',
  tabProfile: 'Profile',

  // How a payment was made (Membership → Payments).
  methods: {
    OFFLINE_CASH: 'Cash at the branch',
    OFFLINE_UPI: 'UPI at the branch',
    OFFLINE_CARD: 'Card at the branch',
    OFFLINE_BANK_TRANSFER: 'Bank transfer',
    ONLINE_LINK: 'Online (payment link)',
    ONLINE_UPI_QR: 'Online (UPI QR)',
  } as Record<string, string>,

  // Paying online: the payment page opens from a link the member taps (never a pop-up the browser may block).
  payPreparing: 'Preparing your payment page…',
  payReady: 'Your payment page is ready. Open it, pay there, then come back to this page: we check for your payment when you return.',
  payOpen: 'Open the payment page',
  payOpenAgain: 'Open the payment page again',
  payNoLink: "We couldn't create a payment page just now. Try again in a minute, or pay at the branch.",
  payOpensNewTab: '(opens in a new tab)',

  // Reservations: the plan's limit and where a member may reserve (business rule D11: the home branch).
  reservationsCount: (n: number, max: number) => `Reservations: ${n} of ${max}`,
  reservationsLabel: 'Reservations',
  reserveLimitReached: (max: number) =>
    `You have ${max} reservation${max === 1 ? '' : 's'} open, the most your plan allows. Collect or cancel one (My Books) to reserve another.`,
  reserveNoPlan: 'Reserving needs an active plan. Choose or renew a plan on the Membership page.',
  reserveSuspended: 'This membership is on hold, so new reservations are paused. Please contact your branch.',
  reserveClosed: 'This membership is closed, so it cannot reserve books.',
  reserveHomeOnly: (branch: string) => `You can reserve at your home branch, ${branch}. Other branches are shown for information.`,
  reserveHomeBranch: 'Your branch',
  reserveOtherBranch: 'Information only',
  notStockedThere: 'not stocked here',

  // Confirmations before cancelling.
  cancelReservationTitle: 'Cancel this reservation?',
  cancelReservationBody: (title: string) => `“${title}” goes back to the shelf or to the next reader waiting. You can reserve it again later, but you join the end of the queue.`,
  cancelReservationYes: 'Yes, cancel it',
  cancelDeliveryTitle: 'Cancel this delivery?',
  cancelDeliveryBody: (kind: string, date: string) => `Your ${kind.toLowerCase()} on ${date} will be cancelled. You can book another one any time.`,
  cancelDeliveryYes: 'Yes, cancel it',
  keepIt: 'Keep it',

  // Feedback forms of the home branch (docs/FEEDBACK.md), on the home page.
  feedbackTitle: 'Tell us what you think',
  feedbackIntro: 'Your branch would like to hear from you. Your answers are kept without your name.',
  feedbackAnswer: (title: string) => `Answer: ${title}`,
  feedbackAnswered: 'Answered, thank you',
  feedbackSend: 'Send my answers',
  feedbackThanks: 'Thank you! Your answers are sent.',
  feedbackOptional: '(optional)',
  feedbackNeeded: 'Please answer this question.',
  feedbackRating: (n: number) => `${n} out of 5`,
  feedbackPoor: 'Poor',
  feedbackExcellent: 'Excellent',
  feedbackCloses: (date: string) => `Open until ${date}`,

  // The library ID card when the account can't be loaded (offline): the last copy saved on this device.
  idCardOffline: (date: string) => `You're offline or your account couldn't load, so this is the card saved on this device on ${date}.`,
  // Letters and certificates the library issued (docs/MEMBER_LETTERS.md).
  documentsTitle: 'My letters and certificates',
  documentsIntro: 'Each has a code anyone can check on the library’s website.',
  documentsDownload: 'Download',
  documentsDownloading: 'Downloading…',
  // The partner tie-up the membership is on (docs/PARTNERS.md).
  partner: 'Partner',
} as const;
