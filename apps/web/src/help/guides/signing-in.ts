import { ask, end, flow, type Guide, start, step, WHO } from '../kit';

export const guide: Guide = {
  key: 'signing-in',
  title: 'The code we email after you sign in',
  summary: 'Super Admins and Branch Owners take one more step each time they sign in: StoryMaze emails them a 6-digit code, and they enter it before the console opens.',
  where: 'After signing in: "Enter your sign-in code"',
  roles: ['SUPER_ADMIN', 'BRANCH_OWNER'],
  // It has no page of its own: the code screen comes before the console opens.
  routes: [],
  tasks: [
    {
      title: 'Enter your sign-in code',
      steps: [
        'Sign in as usual, with a password, Google or Zoho Mail. StoryMaze emails a code to the address of your StoryMaze account.',
        'Type the 6 digits into "Code from the email" and press "Continue". The code works for 10 minutes, for that sign-in only.',
        'No email? Check your spam folder, then press "Send a new code" (a minute after the last one).',
        'A wrong code can be tried again up to 5 times. After that, or once it has expired, ask for a new code.',
      ],
    },
    {
      title: 'While email is not set up (Super Admins)',
      steps: [
        'Until email is set up under Settings → Master Control → Email, the step is skipped, and the Dashboard says "The second sign-in step is off until email is set up."',
        'Press "Set up email" on that card to set it up. From the next sign-in, the code is asked for.',
      ],
    },
  ],
  flows: [
    flow(
      'Signing in with a code',
      start('Sign in', WHO.owner),
      step('StoryMaze emails a 6-digit code', WHO.stories),
      ask('Is the code right, within 10 minutes?', { label: 'No', text: 'Try again, or send a new code', to: 'n2' }),
      end('The console opens'),
    ),
  ],
  tips: ['Signing in again, on the same device or another, asks for a new code.', "If a code arrives when you didn't just sign in, change your password and tell a Super Admin."],
};
