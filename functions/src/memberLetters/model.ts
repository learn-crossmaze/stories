import { randomInt } from 'node:crypto';

import type { Timestamp } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';

// Member letters and certificates (docs/MEMBER_LETTERS.md): templates with placeholders, the documents issued from them
// (numbered, each with a code anyone can check on the website), and what the member sees of them.

export const LAYOUTS = ['LETTER', 'CERTIFICATE'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const TEMPLATE_KINDS = ['WELCOME', 'CHALLENGE', 'MEMBERSHIP', 'CUSTOM'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

/** The placeholders a template may use, with what each is (shown beside the editor). */
export const PLACEHOLDERS = {
  member_name: "The member's full name",
  member_number: "The member's number",
  plan_name: 'Their current plan (empty without one)',
  plan_ends: 'When their current plan ends',
  member_since: 'The day they joined',
  branch_name: 'Their home branch',
  books_read: 'Books they have borrowed in all',
  organization_name: 'The library',
  issue_date: 'The day the document is issued',
  challenge_name: 'The reading challenge (typed when issuing)',
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;

/** `{{name}}`: lower-case letters and underscores. */
const TOKEN = /\{\{\s*([a-z_]+)\s*\}\}/g;

export const usedPlaceholders = (text: string) => [...new Set([...text.matchAll(TOKEN)].map((m) => m[1]))];
export const unknownPlaceholders = (text: string) => usedPlaceholders(text).filter((p) => !Object.hasOwn(PLACEHOLDERS, p));
export const fill = (text: string, values: Partial<Record<Placeholder, string>>) => text.replace(TOKEN, (_, key: string) => values[key as Placeholder] ?? '');

export interface DocTemplate {
  kind: TemplateKind;
  /** What the document is called ("Reading Challenge certificate"): in the register, the email and the member app. */
  title: string;
  layout: Layout;
  /** The letter's subject, or the certificate's heading. */
  heading: string;
  /** One paragraph per line; on a certificate a line that is only a placeholder is set large. */
  body: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

/** The three templates every library starts with (fixed ids; editing one saves the library's own copy). */
export const BUILT_IN: Record<'welcome' | 'challenge' | 'membership', DocTemplate> = {
  welcome: {
    kind: 'WELCOME',
    title: 'Welcome letter',
    layout: 'LETTER',
    heading: 'Welcome to {{organization_name}}',
    body: [
      'Dear {{member_name}},',
      'Welcome to {{organization_name}}! We are glad to have you as a member of {{branch_name}}. Your membership number is {{member_number}}.',
      'Your plan is {{plan_name}}, until {{plan_ends}}.',
      'Borrow, exchange and reserve books at the branch, or in the Stories app, where you can also book home delivery where the branch offers it.',
      'Happy reading!',
    ].join('\n'),
    status: 'ACTIVE',
  },
  challenge: {
    kind: 'CHALLENGE',
    title: 'Reading Challenge certificate',
    layout: 'CERTIFICATE',
    heading: 'Certificate of Achievement',
    body: ['This certificate is presented to', '{{member_name}}', 'for completing {{challenge_name}} at {{branch_name}}, with {{books_read}} books read.'].join('\n'),
    status: 'ACTIVE',
  },
  membership: {
    kind: 'MEMBERSHIP',
    title: 'Membership certificate',
    layout: 'CERTIFICATE',
    heading: 'Certificate of Membership',
    body: ['This certifies that', '{{member_name}}', 'is a member of {{organization_name}} at {{branch_name}} (membership number {{member_number}}), a member since {{member_since}}.'].join('\n'),
    status: 'ACTIVE',
  },
};
export type BuiltInId = keyof typeof BUILT_IN;
export const isBuiltIn = (id: string): id is BuiltInId => Object.hasOwn(BUILT_IN, id);

export const templatesCol = (orgId: string) => db.collection(`orgs/${orgId}/memberLetterTemplates`);
export const lettersCol = (orgId: string) => db.collection(`orgs/${orgId}/memberLetters`);
/** The platform's one index of verification codes (the public page knows only the code). */
export const letterCodeRef = (code: string) => db.doc(`letterCodes/${code}`);

/** An issued document. Its text is filled in at issue, so it never changes afterwards. */
export interface MemberLetter {
  number: string;
  verifyCode: string;
  docTemplateId: string;
  kind: TemplateKind;
  title: string;
  layout: Layout;
  heading: string;
  body: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  branchId: string;
  branchName: string;
  issuedOn: string;
  status: 'ISSUED' | 'WITHDRAWN';
  /** Sending it to the member (email with the PDF, WhatsApp): PENDING until the step after the commit has queued it. */
  send: 'PENDING' | 'QUEUED' | 'OFF';
  pdfPath?: string | null;
  issuedBy: string;
  issuedAt?: Timestamp;
  withdrawnReason?: string;
}

/** Letters a code is made of: no 0/O, 1/I/L, so it is read out and typed without mistakes. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 10;
export const VERIFY_CODE = /^[A-HJKMNP-Z2-9]{10}$/;
export const newVerifyCode = () => Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');

/** The website's address for the page that checks a document (docs/CONFIGURATION.md, STORIES_SITE_URL). */
export const verifyLink = (code: string) => `${(process.env.STORIES_SITE_URL || 'https://storiesforall.in').replace(/\/$/, '')}/verify?code=${code}`;

/** The most documents one bulk issue makes (each is a few writes in one transaction). */
export const MAX_BULK = 50;
