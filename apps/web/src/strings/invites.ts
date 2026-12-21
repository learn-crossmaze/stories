// Invitations by email (Staff → Invite by email; Organizations → Invite a franchise owner; the /invite page;
// docs/RBAC.md §4.3, docs/DECISIONS.md D71).
export const inx = {
  // ---- Staff page.
  invite: 'Invite by email',
  inviteTitle: 'Invite someone by email',
  inviteIntro:
    'They get an email with a link that works once, for 7 days. They open it and sign in with this email address (with Google, or with a sign-in link we email them), and get the roles and branches you choose here.',
  name: 'Their name',
  email: 'Their email address',
  send: 'Send the invitation',
  sent: (email: string) => `Invitation sent to ${email}.`,
  pendingTitle: 'Invitations',
  pendingEmpty: 'No invitations yet.',
  colPerson: 'Person',
  colAccess: 'Roles and branches',
  colStatus: 'Status',
  colExpires: 'Link works until',
  status: { PENDING: 'Waiting', ACCEPTED: 'Accepted', CANCELLED: 'Cancelled', EXPIRED: 'Link expired' },
  sendError: (why: string) => `Not sent: ${why}`,
  resend: 'Send again',
  resendFor: (email: string) => `Send the invitation to ${email} again`,
  resent: (email: string) => `Sent again to ${email}, with a new link. The old link no longer works.`,
  cancel: 'Cancel',
  cancelFor: (email: string) => `Cancel the invitation to ${email}`,
  cancelTitle: (email: string) => `Cancel the invitation to ${email}?`,
  cancelBody: 'Its link stops working. You can invite them again later.',
  cancelConfirm: 'Cancel the invitation',

  // ---- Organizations page (Super Admins).
  ownerInvite: 'Invite a franchise owner',
  ownerTitle: 'Invite a franchise owner',
  ownerIntro:
    'They get an email with a link that works once, for 7 days. When they accept, their franchise organization is made with StoryMaze’s starting settings, with them as its owner at every branch. They then add their branches, plans and staff.',
  orgName: "The franchise's name",
  ownerPendingTitle: 'Invitations to franchise owners',

  // ---- The page the link opens (/invite).
  pageTitle: 'Your invitation to StoryMaze',
  pageIntro: 'Sign in with the email address the invitation was sent to, then accept it.',
  badLink: 'This link is not complete. Open it again from the email, or ask whoever invited you to send it again.',
  signedInAs: (email: string) => `Signed in as ${email}.`,
  accept: 'Accept the invitation',
  accepting: 'Accepting…',
  accepted: (org: string) => `Welcome to ${org}. Opening StoryMaze…`,
  otherAccount: 'Use another account',
  google: 'Continue with Google',
  orDivider: 'or',
  emailLabel: 'Email address',
  emailLink: 'Email me a sign-in link',
  emailLinkSent: (email: string) => `We have emailed a sign-in link to ${email}. Open it on this device to come back here signed in.`,
  emailLinkAsk: 'Enter the email address the sign-in link was sent to, to finish signing in.',
  finish: 'Finish signing in',
  unverified: 'Your email address is not confirmed yet. Sign in with Google or with a sign-in link instead.',
  validationEmail: 'Enter a valid email address.',
};
