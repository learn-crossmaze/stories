// The second sign-in step (auth/SecondStep.tsx): the code emailed after signing in, for the roles that ask for it
// (docs/RBAC.md §4.2), and the dashboard's warning while it is off.
export const vt = {
  title: 'Enter your sign-in code',
  intro: 'Your role in StoryMaze asks for one more step each time you sign in: a 6-digit code we email to you.',
  checking: 'Checking your sign-in…',
  sending: 'Sending your code…',
  sentTo: (address: string) => `We emailed a code to ${address}. It works for 10 minutes.`,
  codeLabel: 'Code from the email',
  codeHint: 'The 6 digits in the email. Check your spam folder if it hasn’t arrived.',
  codeInvalid: 'Enter the 6 digits of the code.',
  submit: 'Continue',
  checkingCode: 'Checking…',
  wrongCode: (left: number) => (left === 1 ? 'That code isn’t right. You can try once more.' : `That code isn’t right. You can try ${left} more times.`),
  noTriesLeft: 'That code isn’t right, and it can’t be tried again. Ask for a new code.',
  resend: 'Send a new code',
  resendIn: (seconds: number) => `Send a new code (in ${seconds} s)`,
  resent: (address: string) => `We emailed a new code to ${address}.`,
  signOut: 'Sign out',
  failed: 'Something went wrong. Try again, or sign out and sign in again.',

  // Dashboard (Super Admins) while email is not set up.
  offTitle: 'Second sign-in step',
  offWarning: 'The second sign-in step is off until email is set up.',
  offDetail: (who: string) => `Once it is, ${who} will be asked for a code emailed to them each time they sign in.`,
  /** "Super Admins and Branch Owners", from the roles marked for the step. */
  holders: (labels: string[]) => {
    const plural = labels.map((l) => `${l}s`);
    return plural.length < 2 ? (plural[0] ?? '') : `${plural.slice(0, -1).join(', ')} and ${plural.at(-1)}`;
  },
  offLink: 'Set up email',
};
