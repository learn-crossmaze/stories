// Policy circulars: writing and publishing them, who they are for, the report of who has acknowledged, and each
// person's own circulars to read and acknowledge (docs/BRANCH_OPS.md §3).
import type { CircularStatus } from '../data/circulars';

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const cc = {
  nav: 'Circulars',
  navMine: 'My circulars',

  status: { DRAFT: 'Draft', PUBLISHED: 'Published', WITHDRAWN: 'Withdrawn' } satisfies Record<CircularStatus, string>,

  // ---- the list (HR and owners)
  intro:
    'Policies and notices for staff. Choose who each circular is for and by when they should acknowledge it. Staff see it when they sign in and acknowledge it; those who haven’t are reminded each morning near the date.',
  newCircular: 'New circular',
  listLabel: 'Circulars',
  empty: 'No circulars yet',
  emptyHint: 'Write one with “New circular”: its title, what it says, a PDF if there is one, and who it is for.',
  colTitle: 'Title',
  colFor: 'For',
  colAckBy: 'Acknowledge by',
  colAcknowledged: 'Acknowledged',
  colStatus: 'Status',
  open: (title: string) => `Open circular ${title}`,
  acknowledgedOf: (done: number, of: number) => `${done} of ${of}`,
  overdue: 'Past the date',
  version: (v: number) => `Version ${v}`,

  // ---- who it is for
  everyone: 'Everyone on staff',
  audienceText: (branches: string, roles: string, departments: string) => [branches, roles, departments].filter(Boolean).join(' · ') || 'Everyone on staff',
  allBranches: 'All branches',
  branchesLegend: 'Branches',
  branchesHint: 'None chosen: every branch.',
  rolesLegend: 'Roles',
  rolesHint: 'None chosen: every role.',
  departmentsLegend: 'Departments',
  departmentsHint: 'None chosen: every department.',

  // ---- writing one
  newTitle: 'New circular',
  editTitle: (title: string) => `Change “${title}”`,
  replaceNote: 'This circular is published. Saving publishes the change as a new version, and everyone it is for acknowledges it again.',
  title: 'Title',
  titleError: 'Give the circular a title.',
  body: 'What it says',
  bodyError: 'Write what the circular says.',
  pdf: 'PDF (optional)',
  pdfHint: 'The policy itself, if it is a document.',
  pdfKept: (name: string) => `Attached: ${name}. Choose another to replace it.`,
  pdfWrongType: 'Attach a PDF.',
  dropPdf: 'Take the PDF off',
  ackBy: 'Acknowledge by (optional)',
  ackByHint: 'Reminders go each morning from two days before this date until a week after.',
  ackByError: 'Choose a date from today on.',
  saveDraft: 'Save as draft',
  publish: 'Publish',
  publishNew: 'Publish new version',
  saved: 'Draft saved.',
  published: 'Published. Everyone it is for is told.',
  republished: (v: number) => `Published as version ${v}. Everyone it is for is asked to acknowledge it again.`,

  // ---- one circular
  back: 'All circulars',
  notFound: 'This circular could not be found.',
  edit: 'Change',
  remind: 'Remind those who haven’t',
  reminded: 'Reminder sent to those who haven’t acknowledged it.',
  withdraw: 'Withdraw',
  withdrawTitle: (title: string) => `Withdraw “${title}”?`,
  withdrawBody: 'Nobody is asked to acknowledge it any more. Say why.',
  withdrawn: 'Withdrawn.',
  withdrawnNote: (reason: string) => `Withdrawn: ${reason}`,
  openPdf: 'Open the PDF',
  forLabel: 'For',
  publishedBy: (name: string, at: string) => `Published by ${name}, ${at}`,
  versionsTitle: 'Versions',
  reportTitle: 'Who has acknowledged',
  reportTotals: (done: number, of: number) => `${done} of ${n(of, 'person', 'people')} have acknowledged this version.`,
  colName: 'Name',
  colBranches: 'Branches',
  colWhen: 'Acknowledged',
  notYet: 'Not yet',
  earlier: (v: number) => `Acknowledged version ${v} only`,
  exportReport: 'the report',
  sheetReport: 'Acknowledgements',
  exportCols: { name: 'Name', branches: 'Branches', acknowledgedAt: 'Acknowledged at', earlier: 'Earlier version acknowledged' },

  // ---- my circulars
  mineIntro: 'Circulars from HR and the owners for you. Read each one and acknowledge it: who acknowledged and when is recorded.',
  mineEmpty: 'No circulars for you',
  mineEmptyHint: 'When HR publishes one for you, it shows here and when you sign in.',
  toAcknowledge: (count: number) => n(count, 'circular to acknowledge', 'circulars to acknowledge'),
  acknowledgedOn: (at: string) => `Acknowledged ${at}`,
  replaced: 'Changed since you acknowledged it',
  read: 'Read',
  readTitle: 'Circular',
  acknowledge: 'I have read and understood this',
  acknowledged: 'Acknowledged. Thank you.',
  alreadyAcknowledged: (at: string) => `You acknowledged this version ${at}.`,
  earlierAcknowledged: (v: number) => `You acknowledged version ${v}. It has changed since: read it again and acknowledge this version.`,
  dueBy: (day: string) => `Please acknowledge by ${day}.`,

  // ---- the sign-in prompt
  promptTitle: (count: number) => (count === 1 ? 'A circular for you to read' : `${count} circulars for you to read`),
  promptBody: 'HR has published circulars for you. Read each one and acknowledge it.',
  promptOpen: 'Read them now',
  promptLater: 'Later',
  todoRead: (count: number) => `${n(count, 'circular', 'circulars')} to read and acknowledge`,
};
