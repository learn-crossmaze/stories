import { type FunctionsErrorCode, HttpsError } from 'firebase-functions/v2/https';

import { type FieldIssue, fieldLabel, issuesSummary } from './issues.js';

export type { FieldIssue } from './issues.js';

/**
 * Every reason an action can refuse, the one closed list. A reason is a stable machine code the web app may branch on
 * (`e.reason === 'NOT_PENDING'`); `kind` is the callable error code it travels as (what the HTTP status and the web's
 * "is this message written for people?" follow); `message` is what people are told when the place that refuses has
 * nothing more particular to say. Messages are plain words, written for whoever pressed the button.
 *
 * `AppError` takes only a reason from this list, so a reason that isn't here does not compile. The web app gets a copy
 * (apps/web/src/generated/errors.ts, written by `npm run gen:errors`; `npm run errors:check` and a unit test fail when
 * it is out of date). Add a reason here, never as a bare string; removing one the web still names breaks its build.
 *
 * Grouped by what they are about. Everything refused for a business rule is `failed-precondition` (`errors.conflict`).
 */
export const REASONS = {
  // ---- The call itself: who is asking, what they sent, the pipeline (core/callable.ts, core/router.ts).
  UNAUTHENTICATED: { kind: 'unauthenticated', message: 'Please sign in to continue.' },
  USER_INACTIVE: { kind: 'permission-denied', message: 'Your account is not active. Please contact StoryMaze support.' },
  FORBIDDEN: { kind: 'permission-denied', message: "You don't have permission to perform this action." },
  INVALID_INPUT: { kind: 'invalid-argument', message: 'Please check the details entered.' },
  NOT_FOUND: { kind: 'not-found', message: 'This was not found. It may have been removed.' },
  /** The router does not serve the action: a web app newer than the backend. Old web builds recognise this exact text. */
  UNKNOWN_ACTION: { kind: 'not-found', message: 'Unknown action.' },
  RATE_LIMITED: { kind: 'resource-exhausted', message: 'Too many tries. Please wait a while and try again.' },
  REQUEST_ID_REUSED: { kind: 'invalid-argument', message: 'This request was already sent with different details. Close this window and start again.' },
  /** Firestore contention or overload; the web retries with the same requestId. */
  BUSY: { kind: 'aborted', message: 'StoryMaze is busy right now. Please try again in a moment.' },
  /** The change committed but its after step failed; a retry with the same requestId finishes it. */
  AFTER_PENDING: { kind: 'aborted', message: 'The change was saved, but finishing it took longer than expected. Please try again.' },
  /** A handler that decided nothing about who may call it (core/rbac.ts): a bug in the action, never the caller's doing. */
  NO_ACCESS_CHECK: { kind: 'internal', message: 'Something went wrong on our side. Please try again.' },
  /** Anything unexpected; the details are logged, never sent. */
  INTERNAL: { kind: 'internal', message: 'Something went wrong on our side. Please try again.' },
  RETRY: { kind: 'failed-precondition', message: 'Something went wrong on our side. Please try again.' },
  REQUEST_IN_PROGRESS: { kind: 'failed-precondition', message: 'This is being done right now. Try again in a moment.' },
  /** A status change its record's state machine does not declare (docs/STATE_MACHINES.md). */
  INVALID_TRANSITION: { kind: 'failed-precondition', message: "This can't change that way from its current status." },
  CODE_TAKEN: { kind: 'failed-precondition', message: 'The numbering pattern made a code that is already in use. Change the pattern in the numbering settings.' },
  ARCHIVED: { kind: 'failed-precondition', message: 'This is archived and no longer in use.' },
  DUPLICATE: { kind: 'failed-precondition', message: 'One with this name already exists.' },
  ALREADY_DECIDED: { kind: 'failed-precondition', message: 'This has already been decided.' },
  NOT_PENDING: { kind: 'failed-precondition', message: 'This is no longer waiting. It may have been dealt with already.' },
  NOT_OPEN: { kind: 'failed-precondition', message: 'This is already closed.' },
  NOT_DRAFT: { kind: 'failed-precondition', message: 'This is no longer a draft.' },
  /** The action's module is Off or Coming soon for the organization or branch (Master control → Modules, core/modules.ts). */
  MODULE_OFF: { kind: 'failed-precondition', message: 'This part of StoryMaze is switched off.' },

  // ---- Accounts, staff and roles.
  ALREADY_BOOTSTRAPPED: { kind: 'failed-precondition', message: 'Administration has already been set up.' },
  EMAIL_NOT_VERIFIED: { kind: 'failed-precondition', message: 'Verify your email address first, then try again.' },
  NO_PROFILE: { kind: 'failed-precondition', message: 'This person needs to sign in to StoryMaze once first.' },
  USER_NOT_FOUND: { kind: 'failed-precondition', message: 'No StoryMaze account uses this email. Ask the person to sign up first, then try again.' },
  ROLE_HELD: { kind: 'failed-precondition', message: 'Someone still holds this role. Take it away from them in Staff first.' },
  ROLE_HELD_ELSEWHERE: { kind: 'failed-precondition', message: 'Someone holds this role outside the branches chosen. Change their roles first.' },
  ROLE_NAME_TAKEN: { kind: 'failed-precondition', message: 'A role with this name already exists. Choose another name.' },
  TOO_MANY_ROLES: { kind: 'failed-precondition', message: 'This person has roles in too many organisations or branches to add more.' },
  // 2026-12-22: Users and Roles as LITMUS's (deactivate and reactivate access, roles switched off, linked employees).
  ACCESS_ACTIVE: { kind: 'failed-precondition', message: 'This person can sign in already: their access is active.' },
  NOTHING_TO_RESTORE: { kind: 'failed-precondition', message: 'There are no earlier roles to give back. Use "Edit access" to choose their roles.' },
  ROLE_OFF: { kind: 'failed-precondition', message: 'This role is switched off, so it can’t be given. Switch it on under Roles first.' },
  STILL_STAFF: { kind: 'failed-precondition', message: 'This person still has access here. Deactivate their access under Users first, then unlink.' },
  NOT_LINKED: { kind: 'failed-precondition', message: 'This employee is not linked to a StoryMaze sign-in.' },
  EMPLOYEE_OFFBOARDED: { kind: 'failed-precondition', message: 'This person has been offboarded. Rehire them in People before granting roles.' },
  // Invitations by email (organization/invites.ts): the link, and inviting someone.
  INVITE_NOT_FOUND: { kind: 'failed-precondition', message: 'This invitation link is not valid. Ask whoever invited you to send it again.' },
  INVITE_EXPIRED: { kind: 'failed-precondition', message: 'This invitation has expired: a link lasts 7 days. Ask whoever invited you to send it again.' },
  INVITE_USED: { kind: 'failed-precondition', message: 'This invitation has already been accepted. Sign in to StoryMaze with the email address it was sent to.' },
  INVITE_CANCELLED: { kind: 'failed-precondition', message: 'This invitation was cancelled. Ask whoever invited you if you still need access.' },
  INVITE_OTHER_EMAIL: { kind: 'failed-precondition', message: 'This invitation was sent to another email address. Sign in with that address, then open the link again.' },
  INVITE_PENDING: { kind: 'failed-precondition', message: 'This person already has an invitation waiting. Send it again, or cancel it first.' },
  ALREADY_STAFF: { kind: 'failed-precondition', message: 'This person already has roles here. Change them under Staff.' },
  INVITE_LAPSED: {
    kind: 'failed-precondition',
    message: 'Whoever invited you can no longer give these roles, so this invitation no longer works. Ask an administrator to invite you again.',
  },
  INVITE_EMAIL_OFF: {
    kind: 'failed-precondition',
    message:
      'Invitations go by email, and email is off here (not set up, the Email module is off, or the invitation email is switched off under Notifications). Ask the person to sign in to StoryMaze once, then give their roles under Staff.',
  },
  // Importing from an old system (imports/).
  IMPORT_ROWS_MISSING: { kind: 'failed-precondition', message: 'Not every row of the file has arrived yet. Upload the file again.' },
  IMPORT_NOTHING_TO_DO: { kind: 'failed-precondition', message: 'No row of this file can be imported. Fix the problems the check found, then upload the file again.' },

  // ---- Signing in: the second step, a code emailed after each sign-in (core/secondStep.ts, platform/secondStep.ts).
  /** Someone whose roles ask for the second sign-in step called an action before passing it for this sign-in. */
  SECOND_STEP_REQUIRED: { kind: 'permission-denied', message: 'Enter the code we emailed you to finish signing in.' },
  /** Skipping the step was asked for, but email is set up, so the code is needed. */
  SECOND_STEP_ON: { kind: 'failed-precondition', message: 'Email is set up, so enter the code we email you instead.' },
  NO_CODE: { kind: 'failed-precondition', message: 'No code is waiting for this sign-in. Ask for a new code.' },
  CODE_EXPIRED: { kind: 'failed-precondition', message: 'This code has expired. Ask for a new one.' },
  CODE_TRIES_USED: { kind: 'failed-precondition', message: 'This code was entered wrongly too many times. Ask for a new one.' },
  CODE_TOO_SOON: { kind: 'failed-precondition', message: 'A code was sent less than a minute ago. Check your email, or ask again in a minute.' },
  NO_EMAIL_ADDRESS: { kind: 'failed-precondition', message: 'Your account has no email address to send the code to. Ask a Super Admin for help.' },

  // ---- Organizations and branches.
  ORG_INACTIVE: { kind: 'failed-precondition', message: 'This organisation is not active.' },
  BRANCH_ARCHIVED: { kind: 'failed-precondition', message: 'This branch is archived and cannot change.' },
  BRANCH_CODE_TAKEN: { kind: 'failed-precondition', message: 'This branch code is already used in the organisation.' },
  /** Archiving a branch while plans, loans, deposits, copies, deliveries, transfers, staff or payment links remain there. */
  BRANCH_HAS_OPEN_WORK: { kind: 'failed-precondition', message: 'This branch still has open work. Finish or move it before archiving the branch.' },

  // ---- Catalogue, copies and shelves.
  BOOK_IN_USE: { kind: 'failed-precondition', message: 'Copies, loans or reservations still refer to this title, so it stays archived.' },
  BOOK_NOT_ARCHIVED: { kind: 'failed-precondition', message: 'Archive the title first.' },
  COVER_UNAVAILABLE: { kind: 'failed-precondition', message: "The cover couldn't be downloaded. Add it from a photo instead." },
  DUPLICATE_ISBN: { kind: 'failed-precondition', message: 'A book with this ISBN is already in the catalogue.' },
  DUPLICATE_NAME: { kind: 'failed-precondition', message: 'An entry with this name already exists.' },
  LOOKUP_UNAVAILABLE: { kind: 'failed-precondition', message: "Book search isn't available right now. Fill in the details by hand, or try again later." },
  DUPLICATE_BARCODE: { kind: 'failed-precondition', message: 'This barcode is already used by another copy.' },
  DUPLICATE_LOCATION: { kind: 'failed-precondition', message: 'This location already exists in the branch.' },
  COPY_STATE: { kind: 'failed-precondition', message: "This copy can't do that in its current state." },
  OTHER_BRANCH: { kind: 'failed-precondition', message: 'This copy is not at this branch.' },
  RECEIVE_TOO_LARGE: { kind: 'failed-precondition', message: 'This delivery is too large to record in one go. Receive it in two or more parts.' },
  UNKNOWN_BARCODE: { kind: 'failed-precondition', message: 'No copy has this barcode in this organisation.' },

  // ---- Members.
  ALREADY_MEMBER: { kind: 'failed-precondition', message: 'You are already a member of this library.' },
  ALREADY_REGISTERED: { kind: 'failed-precondition', message: 'The library has already registered this email. Reload the page to see your membership.' },
  DUPLICATE_AADHAAR: { kind: 'failed-precondition', message: 'Another member is already registered with this Aadhaar number.' },
  DUPLICATE_PHONE: { kind: 'failed-precondition', message: 'Another member already uses this mobile number.' },
  GUARDIAN_MINOR: { kind: 'failed-precondition', message: 'The guardian must be an adult member.' },
  GUARDIAN_REQUIRED: { kind: 'failed-precondition', message: 'Members under 18 need a guardian. Register the parent or guardian first.' },
  MEMBER_CLOSED: { kind: 'failed-precondition', message: 'This membership is closed and cannot change.' },
  MEMBER_INACTIVE: { kind: 'failed-precondition', message: 'This membership is not active.' },
  TOO_MANY_CHILDREN: { kind: 'failed-precondition', message: 'This account has as many children as it can hold. Ask at your branch to add more.' },
  DEPOSIT_HELD: { kind: 'failed-precondition', message: 'Settle and refund the security deposit first.' },
  /** Changing or removing a note on a member's record after the first 15 minutes (members/notes.ts). */
  NOTE_LOCKED: { kind: 'failed-precondition', message: 'A note can be changed only in the first 15 minutes after it is written. Add a correction instead.' },

  // ---- Plans and subscriptions.
  PLAN_ARCHIVED: { kind: 'failed-precondition', message: 'Archived plans cannot be edited.' },
  PLAN_NOT_ELIGIBLE: { kind: 'failed-precondition', message: "This plan isn't available for this member." },
  PENDING_EXISTS: { kind: 'failed-precondition', message: 'A subscription is already waiting for payment. Record or cancel it first.' },
  RENEWAL_EXISTS: { kind: 'failed-precondition', message: 'This member has already renewed for the next term.' },
  TOO_EARLY: { kind: 'failed-precondition', message: 'Renewal is not open yet for this term.' },
  NO_ACTIVE_SUBSCRIPTION: { kind: 'failed-precondition', message: 'There is no active subscription. Renew to borrow again.' },
  CANNOT_ACTIVATE: { kind: 'failed-precondition', message: "The payment can't be taken now." },
  NOT_AN_UPGRADE: { kind: 'failed-precondition', message: 'That plan is not an upgrade for this member.' },
  UPGRADE_NOT_POSSIBLE: { kind: 'failed-precondition', message: 'This membership cannot be upgraded now.' },
  UPGRADE_STALE: { kind: 'failed-precondition', message: 'This upgrade price has lapsed. Take a fresh quote.' },
  SUBSCRIPTION_ACTIVE: { kind: 'failed-precondition', message: 'The subscription is still active. Settlement starts after it ends.' },

  // ---- Deposits, payments and refunds.
  ADJUSTMENTS_PENDING: { kind: 'failed-precondition', message: 'Approve or reject the pending deposit adjustments first.' },
  DEPOSIT_CLOSED: { kind: 'failed-precondition', message: 'The deposit has been settled and the account is closed.' },
  DEPOSIT_INSUFFICIENT: { kind: 'failed-precondition', message: 'The deposit balance is not enough for this.' },
  DEPOSIT_SETTLING: { kind: 'failed-precondition', message: 'The deposit is being settled. Finish the settlement first.' },
  NO_DEPOSIT: { kind: 'failed-precondition', message: 'This member has no deposit account.' },
  NOT_SETTLING: { kind: 'failed-precondition', message: 'Start the settlement first.' },
  LOANS_OUTSTANDING: { kind: 'failed-precondition', message: 'All borrowed books must be returned first.' },
  FULLY_REFUNDED: { kind: 'failed-precondition', message: 'This payment has already been refunded in full.' },
  NOT_REFUNDABLE: { kind: 'failed-precondition', message: 'Only a payment received from a member can be refunded.' },
  REFUND_UNCONFIRMED: { kind: 'failed-precondition', message: "Razorpay hasn't confirmed this refund yet. Check its status in a few minutes, and don't refund it again." },
  GATEWAY_DISABLED: { kind: 'failed-precondition', message: 'Online payments are switched off for this branch.' },
  GATEWAY_ERROR: { kind: 'failed-precondition', message: "Razorpay couldn't complete this. Please try again." },
  GATEWAY_NOT_CONFIGURED: { kind: 'failed-precondition', message: 'Online payments are not set up for this branch.' },
  /** A refund above the organization's (or branch's) limit needs a second person (billing/refundApprovals.ts). */
  REFUND_NEEDS_APPROVAL: { kind: 'failed-precondition', message: 'Refunds of this size need a second person. Ask for approval instead.' },
  /** The refund asked for is more than the payment has left, counting refunds waiting for approval. */
  REFUND_TOO_LARGE: { kind: 'failed-precondition', message: 'This is more than is left to refund on this payment, counting refunds waiting for approval.' },

  // ---- Lending and reservations.
  ALREADY_RESERVED: { kind: 'failed-precondition', message: 'This member already has a reservation for this title.' },
  COPY_NOT_AVAILABLE: { kind: 'failed-precondition', message: 'This copy is not available.' },
  HOLD_NOT_READY: { kind: 'failed-precondition', message: 'A reserved book is no longer waiting at this branch.' },
  LIMIT_REACHED: { kind: 'failed-precondition', message: 'The plan allows no more books at a time. Return a book first.' },
  NOT_ACTIVE: { kind: 'failed-precondition', message: 'This loan is no longer active.' },
  /** D11: members borrow and reserve at their home branch only. */
  NOT_HOME_BRANCH: { kind: 'failed-precondition', message: 'Members borrow and reserve at their home branch only.' },
  NOT_ON_LOAN: { kind: 'failed-precondition', message: 'This copy is not on loan.' },
  OTHER_MEMBER: { kind: 'failed-precondition', message: 'This copy is on loan to another member.' },
  RESERVATION_LIMIT: { kind: 'failed-precondition', message: 'The plan allows no more reservations at a time.' },
  RESERVED_FOR_OTHER: { kind: 'failed-precondition', message: 'This copy is being held for another member.' },
  WRONG_BRANCH: { kind: 'failed-precondition', message: "This copy belongs on another branch's shelf." },

  // ---- Transfers between branches.
  ALREADY_RECEIVED: { kind: 'failed-precondition', message: 'This copy was already received.' },
  NOT_IN_TRANSFER: { kind: 'failed-precondition', message: 'This copy is not part of this transfer.' },
  TRANSFER_STATE: { kind: 'failed-precondition', message: "This transfer can't do that in its current state." },

  // ---- Home delivery.
  ALREADY_BOOKED: { kind: 'failed-precondition', message: 'The courier is already booked for this delivery.' },
  CANNOT_CANCEL: { kind: 'failed-precondition', message: 'This delivery can no longer be cancelled.' },
  COURIER_ERROR: { kind: 'failed-precondition', message: "The courier couldn't take this booking. Please try again." },
  COURIER_OFF: { kind: 'failed-precondition', message: 'This courier is not set up for this branch.' },
  COURIER_ONE_WAY: { kind: 'failed-precondition', message: 'This courier carries one way only.' },
  DELIVERY_OFF: { kind: 'failed-precondition', message: 'Home delivery is not offered at this branch.' },
  DELIVERY_OPEN: { kind: 'failed-precondition', message: 'This member already has a home delivery booked.' },
  METHOD_OFF: { kind: 'failed-precondition', message: 'This delivery method is switched off in Settings → Delivery.' },
  NO_BRANCH_LOCATION: { kind: 'failed-precondition', message: 'Set the branch’s map location in Settings → Delivery first.' },
  NO_FEE_DUE: { kind: 'failed-precondition', message: 'No delivery fee is due on this delivery.' },
  NO_MEMBER_LOCATION: { kind: 'failed-precondition', message: 'Add the member’s map location to the delivery address first.' },
  NOT_COURIER: { kind: 'failed-precondition', message: 'Only a dispatched courier delivery can be booked.' },
  NOT_DELIVERED: { kind: 'failed-precondition', message: 'The fee is taken only for a visit that happened.' },
  NOT_OUT: { kind: 'failed-precondition', message: 'This delivery is not out for delivery.' },
  NOT_REQUESTED: { kind: 'failed-precondition', message: 'This delivery has already been dispatched or closed.' },
  NOT_RETURNING: { kind: 'failed-precondition', message: 'There is nothing to receive for this delivery.' },
  NOT_SERVICEABLE: { kind: 'failed-precondition', message: 'The branch does not deliver to this PIN code yet.' },
  PLAN_NO_DELIVERY: { kind: 'failed-precondition', message: 'This plan does not include home delivery.' },
  RIDER_NOT_AT_BRANCH: { kind: 'failed-precondition', message: 'Choose someone who works at this branch.' },
  // Delivery maps and the handover code (core/maps.ts, delivery/maps.ts, delivery/handover.ts; docs/DELIVERY.md §8–9).
  MAPS_OFF: { kind: 'failed-precondition', message: 'Address search needs Google Maps, which is not set up here. Type the address instead.' },
  MAPS_ERROR: { kind: 'failed-precondition', message: "Google Maps couldn't answer just now. Type the address, or try again in a moment." },
  HANDOVER_NEEDED: { kind: 'failed-precondition', message: 'Ask the member for the 4-digit handover code and enter it before marking the visit delivered.' },
  HANDOVER_LOCKED: { kind: 'failed-precondition', message: 'The code was entered wrongly too many times. Call the branch: someone who manages deliveries can confirm the handover.' },
  NO_HANDOVER_CODE: { kind: 'failed-precondition', message: 'This visit has no handover code to check.' },

  // ---- Staff HR: employees, attendance, leave, documents, letters, payroll.
  ALREADY_LINKED: { kind: 'failed-precondition', message: 'This employee is already linked to a StoryMaze account.' },
  BANK_ON_FILE: { kind: 'failed-precondition', message: 'Your salary account is already recorded. Ask HR to change it.' },
  CHECKLIST_OPEN: { kind: 'failed-precondition', message: 'Finish the checklist first.' },
  DUPLICATE_EMPLOYEE: { kind: 'failed-precondition', message: 'Someone else already uses this email or account.' },
  EMPLOYEE_ID_TAKEN: { kind: 'failed-precondition', message: 'This employee ID already belongs to someone else in this organisation.' },
  INVALID_STATE: { kind: 'failed-precondition', message: 'This checklist is closed.' },
  NOT_STARTED: { kind: 'failed-precondition', message: 'Start onboarding first.' },
  NOT_WORKING: { kind: 'failed-precondition', message: 'This person is not currently employed here.' },
  OFFBOARDED: { kind: 'failed-precondition', message: 'Offboarded records are kept as they were. Rehire the person to change them.' },
  NO_EMPLOYEE_RECORD: { kind: 'failed-precondition', message: "You don't have an employee record in this organisation. Ask HR to add you." },
  ALREADY_IN: { kind: 'failed-precondition', message: 'Already checked in today.' },
  ALREADY_OUT: { kind: 'failed-precondition', message: 'Already checked out today.' },
  NOT_IN: { kind: 'failed-precondition', message: 'Check in first.' },
  ALREADY_REQUESTED: { kind: 'failed-precondition', message: 'A correction for this day is already waiting for approval.' },
  CORRECTIONS_PENDING: { kind: 'failed-precondition', message: 'Decide the corrections waiting for approval first.' },
  /** Checking in or out on a phone away from the branch, where the branch has a location and the setting is on (hr/attendancePlaces.ts). */
  OUTSIDE_AREA: { kind: 'failed-precondition', message: "You're not at the branch. Checking in and out works only there." },
  /** The same, without the phone's location to go by. */
  LOCATION_NEEDED: { kind: 'failed-precondition', message: 'Let StoryMaze use this phone’s location: checking in and out works only at the branch.' },
  /** Asking for more corrections in a month than the organization or branch allows (hr/attendanceLimits.ts). */
  CORRECTION_LIMIT: { kind: 'failed-precondition', message: "You've asked for as many corrections this month as allowed. Speak to your manager." },
  /** Asking to correct a day further back than allowed. */
  TOO_FAR_BACK: { kind: 'failed-precondition', message: 'This day is too far back to ask for a correction. Speak to your manager.' },
  /** A manager's change beyond the limits on hand-made changes, sent without saying why (it goes on HR's Exceptions list). */
  BEYOND_LIMIT: { kind: 'failed-precondition', message: "This change goes beyond the limits on hand-made changes. Say why it's needed: HR will review it." },
  /** A kiosk PIN that doesn't match, or none set (hr/kiosk.ts). */
  PIN_WRONG: { kind: 'failed-precondition', message: "That PIN isn't right. Try again." },
  PIN_LOCKED: { kind: 'failed-precondition', message: 'Too many wrong PINs. Try again later, or check in on your phone.' },
  NO_PIN: { kind: 'failed-precondition', message: 'You have no kiosk PIN yet. Set one in StoryMaze on your phone (My attendance).' },
  /** A staff card the kiosk doesn't know: an old card, a card replaced since, or someone else's code. */
  CARD_UNKNOWN: { kind: 'failed-precondition', message: "This card isn't known here. Choose your name and enter your PIN instead." },
  /** A staff ID card to replace or cancel when the person has no card that works (hr/idCards.ts). */
  NO_CARD: { kind: 'failed-precondition', message: 'This person has no card that works. Issue one first.' },
  /** The card shown was replaced or cancelled meanwhile, by someone else (hr/idCards.ts). */
  CARD_CHANGED: { kind: 'failed-precondition', message: 'This card was changed meanwhile. Look at the list again.' },
  /** A kiosk that was switched off, or set up again since (its old key no longer works). */
  KIOSK_OFF: { kind: 'failed-precondition', message: 'This kiosk was switched off. Ask a manager to set it up again.' },
  /** A kiosk whose device is outside its branch's check-in area, where the branch checks where staff check in. */
  KIOSK_AWAY: { kind: 'failed-precondition', message: "This kiosk isn't at its branch. Ask a manager to check where it is." },
  /** A kiosk pairing link that was used, ran out (30 minutes) or was replaced by a newer one; one answer for all (hr/kioskPair.ts). */
  PAIR_LINK_OFF: { kind: 'failed-precondition', message: 'This pairing link no longer works. Ask a manager for a new one (Devices → Pair again).' },
  /** Deleting a kiosk still in use: it is switched off first (hr/kiosk.ts). */
  KIOSK_IN_USE: { kind: 'failed-precondition', message: 'This kiosk is still in use. Switch it off first.' },
  /** A card scan kept by a kiosk without internet for longer than a day, or with a time it cannot have (hr/kioskScans.ts). */
  SCAN_TOO_OLD: { kind: 'failed-precondition', message: 'This scan was kept over a day without internet, so it was not recorded. Tell your manager.' },
  /** A scan sent late whose time is before a check-in or out already recorded that day: recording it would undo the day. */
  SCAN_OUT_OF_ORDER: { kind: 'failed-precondition', message: 'A later check-in or check-out was already recorded, so this scan was not used. Tell your manager if the day is wrong.' },
  /** A kiosk scan whose signature does not match its key (made up, changed on the way, or signed with an old key). */
  SCAN_NOT_SIGNED: { kind: 'failed-precondition', message: "This scan couldn't be checked, so it was not recorded. Scan your card again." },
  /**
   * A scan sent as kept offline but dated at a time StoryMaze was hearing from the kiosk (more than 15 minutes ago, in
   * no gap of its calls): not kept offline, so dated back (hr/kioskRules.ts `couldBeOffline`).
   */
  SCAN_NOT_OFFLINE: { kind: 'failed-precondition', message: 'This scan is dated at a time this kiosk was online, so it was not recorded. Tell your manager.' },
  /** An early-leave reason for a scan that wasn't an early check-out, or came too late. */
  REASON_NOT_NEEDED: { kind: 'failed-precondition', message: 'No reason is needed for this check-out.' },
  // ---- Scanner phones and USB scanners (devices/; docs/DEVICES.md).
  /** A scanner phone's key that no longer works: switched off, paired again, deleted, or never this phone's. One answer for all. */
  PHONE_OFF: { kind: 'failed-precondition', message: 'This phone is no longer set up as a scanner phone. Ask a manager to pair it again on Devices.' },
  /** Deleting a scanner phone still in use: it is switched off first. */
  PHONE_IN_USE: { kind: 'failed-precondition', message: 'This phone is still in use. Switch it off first.' },
  /** A phone given to one person, used (or paired) by someone else signed in on it. */
  PHONE_NOT_YOURS: { kind: 'failed-precondition', message: 'This scanner phone is given to someone else. Sign in as them, or ask a manager to change who uses it.' },
  LEAVE_PENDING: { kind: 'failed-precondition', message: 'Decide the leave requests waiting for approval first.' },
  NOT_AT_BRANCH: { kind: 'failed-precondition', message: "This leave type isn't offered at this branch." },
  FINALIZE_INTERRUPTED: { kind: 'failed-precondition', message: 'Someone else finalized this month meanwhile. Check it before trying again.' },
  MONTH_FINALIZED: { kind: 'failed-precondition', message: 'Attendance for this month is finalized. Ask HR to reopen it.' },
  MONTH_FINALIZING: { kind: 'failed-precondition', message: 'This month is being finalized. Try again in a few minutes.' },
  NOT_FINALIZED: { kind: 'failed-precondition', message: 'This month is not finalized.' },
  INSUFFICIENT_BALANCE: { kind: 'failed-precondition', message: 'Not enough leave is left for this.' },
  /** A leave type the person's leave policy doesn't offer (hr/leave.ts; docs/DECISIONS.md D60). */
  NOT_IN_POLICY: { kind: 'failed-precondition', message: "This leave type isn't part of the leave policy." },
  /** Archiving a leave policy a job title, a person or the default still follows. */
  POLICY_IN_USE: { kind: 'failed-precondition', message: 'Job titles or people still follow this leave policy. Move them to another first.' },
  /** A branch calendar date that already has a change asked for or approved (hr/calendar.ts; D61). */
  CALENDAR_EXISTS: { kind: 'failed-precondition', message: 'This date already has a change asked for or approved at this branch.' },
  /** A branch calendar change on a date someone at the branch has leave or short leave waiting or approved (hr/calendar.ts; D61). */
  LEAVE_ON_DATE: { kind: 'failed-precondition', message: 'Someone at this branch has leave on this date. Cancel it first, then apply again once the calendar is changed.' },
  /** Short leave where the leave policy has none, or beyond its times a month (hr/shortLeave.ts; D62). */
  NO_SHORT_LEAVE: { kind: 'failed-precondition', message: 'The leave policy has no short leave.' },
  SHORT_LEAVE_LIMIT: { kind: 'failed-precondition', message: 'Short leave has been asked for as many times this month as allowed.' },
  /** Comp-off (hr/compOff.ts; D63): none in the policy, not a day off, not worked, asked already, too late, or taken after it expires. */
  NO_COMP_OFF: { kind: 'failed-precondition', message: 'The leave policy has no comp-off.' },
  NOT_DAY_OFF: { kind: 'failed-precondition', message: 'This was a working day: a comp-off is for working on a weekly off or a holiday.' },
  NOT_WORKED: { kind: 'failed-precondition', message: "The attendance for this day shows no full or half day's work." },
  COMP_OFF_EXISTS: { kind: 'failed-precondition', message: 'A comp-off for this day has already been asked for.' },
  COMP_OFF_LAPSED: { kind: 'failed-precondition', message: 'It is too late for a comp-off for this day: it would already have expired.' },
  COMP_OFF_EXPIRED: { kind: 'failed-precondition', message: 'Comp-off days can only be taken before they expire.' },
  OVERLAPS: { kind: 'failed-precondition', message: 'Leave already covers some of these dates.' },
  /** Reporting lines (hr/approvalLine.ts; D64): a request still with the person's manager, or a manager who would close a loop. */
  WITH_MANAGER: { kind: 'failed-precondition', message: "This request is with the person's manager first. It comes to you if it isn't decided in time." },
  MANAGER_LOOP: { kind: 'failed-precondition', message: 'This would make a loop in the reporting lines: the manager reports, directly or through others, to this person.' },
  /** Resignations (hr/resignations.ts; D65): one already waiting, or one no longer open to the change asked. */
  RESIGNATION_OPEN: { kind: 'failed-precondition', message: 'A resignation is already waiting for HR. Withdraw it first, or ask HR.' },
  /** Joining links (hr/joining.ts; D144): a form the joiner sent back waits for HR, so no new link yet. */
  JOINING_WAITING: { kind: 'failed-precondition', message: 'The joiner has sent their details back. Accept them or send them back before sending a new link.' },
  NOT_RESIGNABLE: { kind: 'failed-precondition', message: 'Only someone working here, and not already leaving, can resign.' },
  LETTER_CHANGED: { kind: 'failed-precondition', message: 'Something this letter depends on changed while it was being prepared. Please try again.' },
  NOT_OFFERABLE: { kind: 'failed-precondition', message: 'Offer letters can only be released to employees who are in draft, onboarding or active.' },
  NOT_RELEASED: { kind: 'failed-precondition', message: 'Only a released letter can be withdrawn.' },
  /** Accepting or declining an offer after its accept-by date (hr/offerAnswers.ts). */
  OFFER_LAPSED: { kind: 'failed-precondition', message: 'The date to accept this offer has passed. Ask HR for a new offer letter.' },
  /** Accepting or declining an offer already answered, withdrawn or replaced. */
  OFFER_ANSWERED: { kind: 'failed-precondition', message: 'This offer has already been answered.' },
  /** Answering online an offer released before offers were answered online: HR settles it as before (D41). */
  OFFER_NOT_ONLINE: { kind: 'failed-precondition', message: 'This offer letter was released before offers could be answered online. Speak to HR about it.' },
  TEMPLATE_ARCHIVED: { kind: 'failed-precondition', message: 'Archived templates cannot be changed.' },
  TEMPLATE_PUBLISHED: { kind: 'failed-precondition', message: 'The letter type and branch of a published template are fixed. Make a new template instead.' },
  ATTENDANCE_NOT_FINALIZED: { kind: 'failed-precondition', message: 'Finalize attendance for the month first.' },
  ATTENDANCE_STALE: { kind: 'failed-precondition', message: 'Attendance changed after it was finalized. Finalize it again first.' },
  PAYROLL_LOCKED: { kind: 'failed-precondition', message: 'Payroll for this month is approved or waiting for approval, so attendance can no longer change.' },
  PREPARE_INTERRUPTED: { kind: 'failed-precondition', message: 'Payroll was prepared again meanwhile. Check it before trying again.' },
  RUN_LOCKED: { kind: 'failed-precondition', message: 'Payroll for this month can no longer change.' },
  RUN_PREPARING: { kind: 'failed-precondition', message: 'Payroll is being prepared. Try again in a few minutes.' },
  RUN_PROBLEMS: { kind: 'failed-precondition', message: 'Fix the problems listed and prepare the run again.' },
  RUN_STALE: { kind: 'failed-precondition', message: 'Something changed since this run was prepared. Prepare it again first.' },
  RUN_NOT_APPROVED: { kind: 'failed-precondition', message: 'Payslips can be downloaded together once payroll for the month is approved.' },
  DOWNLOAD_TOO_LARGE: { kind: 'failed-precondition', message: 'Too many payslips to download together. Download them one at a time from each person.' },
  NOT_SUBMITTED: { kind: 'failed-precondition', message: 'This run is not waiting for approval.' },

  // ---- Deleting a record added by mistake (core/recordDelete.ts; Super Admins).
  MONEY_MOVED: { kind: 'failed-precondition', message: 'Money has been taken, held or paid for this record, so it is kept. Close or offboard it instead.' },
  RECORD_IN_USE: { kind: 'failed-precondition', message: 'Other records still refer to this one, so it cannot be deleted.' },
  TOO_MANY_LINKED: { kind: 'failed-precondition', message: 'This record has too much attached to it to delete in one go. Close or offboard it instead.' },

  // ---- Overviews, reports and the daily summary.
  ALREADY_READ: { kind: 'failed-precondition', message: 'You have already read this summary.' },
  NO_MORE_SNOOZES: { kind: 'failed-precondition', message: 'You have put this summary off as often as you can today. Please read it now.' },

  // ---- Feedback forms and weekly branch reviews.
  QUESTIONS_LOCKED: { kind: 'failed-precondition', message: "The questions can't change once the form has been published. Make a copy to ask other questions." },
  FORM_CLOSED: { kind: 'failed-precondition', message: 'This form is closed and takes no more answers.' },
  ALREADY_ANSWERED: { kind: 'failed-precondition', message: 'You have already answered this form. Thank you for your answers.' },
  REVIEW_STARTED: { kind: 'failed-precondition', message: "This week's review has already been started. Open it to carry on." },
  CHANGED_MEANWHILE: { kind: 'failed-precondition', message: 'Someone else changed this since you opened it. Reload it to see their changes, then make yours again.' },
  ACTION_DONE: { kind: 'failed-precondition', message: 'This action point is already done. Mark it as not done first to change it.' },

  // ---- Enquiries, refer-a-friend and lead forms (enquiries/; docs/ENQUIRIES.md).
  DUPLICATE_ENQUIRY: { kind: 'failed-precondition', message: 'Someone with this mobile number already has an open enquiry. Open that one, or add this one anyway.' },
  ENQUIRY_CLOSED: { kind: 'failed-precondition', message: 'This enquiry is closed (they joined, or were lost). Open it again to follow it up.' },
  FOLLOW_UP_DONE: { kind: 'failed-precondition', message: 'This follow-up is already done.' },
  MEMBER_LINKED: { kind: 'failed-precondition', message: 'A member is already linked to this enquiry.' },
  REWARD_GIVEN: { kind: 'failed-precondition', message: "The referrer's reward was already given for this member's payment, so the link stays." },
  META_NOT_CONFIGURED: { kind: 'failed-precondition', message: 'Facebook lead forms are not connected yet. A Super Admin connects them under Settings → Master Control → Facebook leads.' },
  META_ERROR: { kind: 'failed-precondition', message: "Facebook couldn't be reached or refused the request. Check the Page and its token, then try again." },

  // ---- The cash book, bills and expenses (cashbook/, expenses/; docs/CASHBOOK.md, docs/EXPENSES.md).
  CASH_SHORT: { kind: 'failed-precondition', message: "The branch doesn't have that much cash in hand. Check the amount, or count the cash and close the day first." },
  PETTY_SHORT: { kind: 'failed-precondition', message: "There isn't that much in the petty cash. Top it up first." },
  DAY_CLOSED: { kind: 'failed-precondition', message: 'This day is already closed in Cash at branch. Nothing changes after a close: record a correction instead.' },
  LATER_ENTRIES: { kind: 'failed-precondition', message: 'The branch has cash entries after this day, so close the latest day instead.' },
  NOT_RECEIVER: { kind: 'failed-precondition', message: 'This cash was handed over to someone else. Only they can receive it or send it back.' },
  OWN_EXPENSE: { kind: 'failed-precondition', message: "You can't approve or reject an expense you raised yourself. Someone else decides it." },
  ABOVE_LIMIT: { kind: 'failed-precondition', message: "This amount is above the branch's approval limit, so someone who approves for all branches decides it." },
  NO_BILL: { kind: 'failed-precondition', message: 'Attach the bill or receipt, or say why there is none, before sending it for approval.' },
  NOT_WITH_RIDER: { kind: 'failed-precondition', message: "No cash from this delivery is with the rider: it was handed in at the counter already, or the fee wasn't paid in cash at the door." },
  MORE_THAN_OWED: { kind: 'failed-precondition', message: 'That is more than is still owed on this bill. Check the amount and the TDS: together they can be at most what is left to pay.' },
  DUPLICATE_INVOICE: { kind: 'failed-precondition', message: 'This vendor’s bill with this number is already recorded. Open that bill instead of adding it again.' },
  NO_ORDER_REASON: { kind: 'failed-precondition', message: 'This bill needs a purchase order. Say why there is none (at least 10 letters), or add the bill against its order.' },
  NOT_YOURS: { kind: 'failed-precondition', message: 'You can change only the records you made. Ask someone who can change everyone’s to do it.' },
  PETTY_PAYMENT: { kind: 'failed-precondition', message: 'Bills against a purchase order are paid by bank, UPI, cheque or cash, not from the branch’s petty cash.' },
  OWN_TOPUP: { kind: 'failed-precondition', message: 'You sent this petty cash, so someone at the branch confirms it arrived, not you.' },
  TOPUP_AT_BRANCH: {
    kind: 'failed-precondition',
    message: 'Someone who works at this branch confirms petty cash arrived, not head office. Ask the branch to confirm it.',
  },
  HAND_OVER_FIRST: {
    kind: 'failed-precondition',
    message: 'This branch holds its cash too long or holds too much, so it hands the cash over to the accountant first. They can move it to petty cash, with the reason.',
  },
  SPEND_FILES_FULL: { kind: 'failed-precondition', message: 'A spend keeps 10 files at most.' },

  // ---- Staff petty cash (staffcash/; docs/STAFF_CASH.md).
  STAFF_CASH_SHORT: { kind: 'failed-precondition', message: 'That is more than the petty cash this person holds. Check the amount.' },
  NOT_HOLDER: { kind: 'failed-precondition', message: "This person doesn't hold staff petty cash at this branch. Choose someone whose role gives it there." },
  OWN_STAFF_CASH: { kind: 'failed-precondition', message: "You can't give, reverse or take back your own petty cash, or decide your own request: someone else of management does." },
  NOT_THE_HOLDER: { kind: 'failed-precondition', message: 'Only the person this petty cash is for can do this.' },
  ALREADY_REVERSED: { kind: 'failed-precondition', message: 'This spend was already reversed.' },

  // ---- Purchasing: vendors, purchase orders, deliveries and vendor bills (purchasing/; docs/PURCHASING.md).
  DUPLICATE_VENDOR: { kind: 'failed-precondition', message: 'Another vendor already has this GSTIN, PAN or phone number. Open that vendor instead.' },
  VENDOR_INACTIVE: { kind: 'failed-precondition', message: 'This vendor is no longer in use. Choose another, or make it active again under Vendors.' },
  OWN_ORDER: { kind: 'failed-precondition', message: "You can't approve or send back a purchase order you raised yourself. Someone else decides it." },
  ORDER_NOT_OPEN: { kind: 'failed-precondition', message: "This purchase order isn't open for deliveries: it isn't approved yet, or it was closed or cancelled." },
  ORDER_LINE_MISMATCH: { kind: 'failed-precondition', message: "This book isn't the one on that line of the purchase order. Pick the right line, or receive it without the order." },
  MORE_THAN_ORDERED: { kind: 'failed-precondition', message: 'That is more than was ordered. Say why more came, or receive only what was ordered.' },
  ORDER_HAS_DELIVERIES: {
    kind: 'failed-precondition',
    message: 'Something was already received or billed against this order, so it can’t be cancelled. Close it instead, saying why the rest won’t come.',
  },
  NOTHING_TO_CLOSE: { kind: 'failed-precondition', message: 'Nothing came or was billed against this order yet, so cancel it instead of closing it.' },
  BILL_DIFFERENCE: { kind: 'failed-precondition', message: 'The bill differs from what was received at the order’s prices. Say why, or correct the amounts.' },
  NO_VENDOR_EMAIL: { kind: 'failed-precondition', message: 'This vendor has no email address. Type one in, add one under Vendors, or download the order and send it yourself.' },
  EMAIL_OFF: { kind: 'failed-precondition', message: 'Email isn’t on for this branch, or the email to vendors is switched off. Download the order and send it yourself, then mark it as sent.' },

  // ---- Receipts, GST invoices and member discounts (billing/receipts.ts, invoices/, billing/discounts.ts; docs/INVOICES.md).
  NO_RECEIPT: { kind: 'failed-precondition', message: 'This payment has no receipt: it is a refund, or money that couldn’t be applied, received before receipts were given for it.' },
  DISCOUNT_NOT_USABLE: { kind: 'failed-precondition', message: 'This discount can’t be given for this plan today: it isn’t offered any more, hasn’t started or has ended, or doesn’t cover the plan.' },
  DISCOUNT_NEEDS_APPROVAL: {
    kind: 'failed-precondition',
    message: 'This discount is above the amount staff may give, so a second person approves it before the payment is taken. Save the plan unpaid and ask them.',
  },
  OWN_DISCOUNT: { kind: 'failed-precondition', message: 'You can’t approve or reject a discount you gave yourself. Someone else decides it.' },
  DISCOUNT_DECIDED: { kind: 'failed-precondition', message: 'This discount isn’t waiting for approval any more: someone decided it, or the plan was paid or cancelled.' },
  GST_TERMS_CHANGED: {
    kind: 'failed-precondition',
    message:
      'GST was added to this plan’s price when it was sold, but this branch doesn’t issue tax invoices now. Cancel the plan and sell it again, or switch GST invoices back on, before the payment is taken.',
  },

  // ---- Hiring: job openings, applications and interviews (hiring/; docs/HIRING.md).
  OPENING_CLOSED: { kind: 'failed-precondition', message: 'This job opening is closed or on hold. Open it again first.' },
  DUPLICATE_APPLICATION: { kind: 'failed-precondition', message: 'Someone with this phone number or email has already applied for this opening.' },
  // 2026-12-20: Joined is refused once every place of the opening is filled (hiring/applications.ts).
  OPENING_FULL: { kind: 'failed-precondition', message: 'Every place of this job opening is filled. Add places to the opening first.' },
  ALREADY_TAKEN_IN: { kind: 'failed-precondition', message: 'This application from the website has already been added to an opening.' },
  NOT_INTERVIEWER: { kind: 'failed-precondition', message: 'Only the people this interview is booked with can record how it went.' },
  INTERVIEW_AHEAD: { kind: 'failed-precondition', message: "This interview hasn't started yet. Record how it went once it has." },

  // ---- Branch upkeep, checklists, circulars and assets (upkeep/, checklists/, circulars/, assets/; docs/BRANCH_OPS.md).
  PHOTO_NEEDED: { kind: 'failed-precondition', message: 'Add a photo of the finished work before marking it done.' },
  // 2026-12-24 (D160): a facility task is worked on (started, held, ticked, marked done) only by whoever has it.
  NOT_ASSIGNEE: { kind: 'failed-precondition', message: 'This task was given to someone else. Only they, or a manager of the branch, can work on it.' },
  OWN_WORK: { kind: 'failed-precondition', message: 'You did this work or it is given to you, so someone else attests it: the person who raised it or a manager.' },
  HANDYMAN_MOBILE_TAKEN: { kind: 'failed-precondition', message: 'Another handyman on the list already has this mobile number. Open that one instead.' },
  HANDYMAN_STOPPED: { kind: 'failed-precondition', message: 'This handyman is no longer called. Choose another, or call them again from the Handymen tab first.' },
  CHECKLIST_NOT_TODAY: { kind: 'failed-precondition', message: 'This checklist can only be filled in while it is due (until its last day). One whose time has passed stays missed.' },
  CHECKLIST_SUBMITTED: { kind: 'failed-precondition', message: 'This checklist was already sent. It changes only if a reviewer sends it back.' },
  CHECKLIST_INCOMPLETE: { kind: 'failed-precondition', message: 'Answer every item first: OK, Not OK or N/A, with a note for Not OK and N/A, and add the photos asked for.' },
  CIRCULAR_REPLACED: { kind: 'failed-precondition', message: 'This circular was replaced by a newer version. Read the new one and acknowledge that.' },
  NOT_IN_AUDIENCE: { kind: 'failed-precondition', message: "This circular isn't addressed to you." },
  ASSET_BUSY: { kind: 'failed-precondition', message: "This asset can't do that now: take it back first, or bring it back from repair." },
  ASSETS_HELD: { kind: 'failed-precondition', message: 'This employee still holds assets of the branch. Take them back under Assets first.' },
  // ---- Partner tie-ups (partners/; docs/PARTNERS.md).
  PARTNER_CODE_UNKNOWN: { kind: 'failed-precondition', message: 'No partner uses this code. Check it with your school, company or housing society.' },
  PARTNER_NOT_ACTIVE: { kind: 'failed-precondition', message: "This partner's tie-up has lapsed or ended, so members can't be linked to it now." },
  PARTNER_OTHER_BRANCH: { kind: 'failed-precondition', message: "This partner's tie-up is with another branch: link members of that branch." },
  PARTNER_LINKED: { kind: 'failed-precondition', message: 'This member is already linked to a partner. Unlink them there first.' },
  PARTNER_NOT_LINKED: { kind: 'failed-precondition', message: 'This member is not linked to that partner.' },
  PARTNER_CODE_TAKEN: { kind: 'failed-precondition', message: 'Another partner already uses this code. Choose another.' },
  PARTNER_PAYS: { kind: 'failed-precondition', message: 'Your plan is paid by your school, company or housing society: please ask at your branch to renew it.' },
  PARTNER_ENDED: { kind: 'failed-precondition', message: 'This tie-up has ended. Add it again as a new partner if it starts again.' },

  // ---- Member letters and certificates (memberLetters/; docs/MEMBER_LETTERS.md).
  LETTER_WITHDRAWN: { kind: 'failed-precondition', message: 'This document was withdrawn, so it is not valid any more.' },
  TEMPLATE_NOT_ACTIVE: { kind: 'failed-precondition', message: 'This template is archived. Choose another one, or restore it first.' },

  // ---- Event photo albums (albums/; docs/ALBUMS.md).
  ALBUM_ARCHIVED: { kind: 'failed-precondition', message: 'This album was archived to save space: its full-size photos are gone, so it can’t be changed or published again.' },
  ALBUM_PUBLISHED: { kind: 'failed-precondition', message: 'This album is published. Take it back first (Unpublish), then change its photos.' },
  ALBUM_NOT_PUBLISHED: { kind: 'failed-precondition', message: 'This album isn’t published.' },
  ALBUM_EMPTY: { kind: 'failed-precondition', message: 'Add at least one photo before publishing the album.' },
  ALBUM_FULL: { kind: 'failed-precondition', message: 'This album has as many photos as one album can hold. Start another album for the rest.' },
  NO_PHOTO_CONSENT: {
    kind: 'failed-precondition',
    message: 'Some members tagged in these photos said no to photos. Remove those photos or tags, or confirm that you have their permission for this album.',
  },

  // ---- Stock of items and the members' shop (stock/, shop/; docs/STOCK.md, docs/SHOP.md).
  SKU_TAKEN: { kind: 'failed-precondition', message: 'Another item already has this SKU. Choose another.' },
  ITEM_INACTIVE: { kind: 'failed-precondition', message: 'This item is archived. Make it active again under Items first.' },
  STOCK_SHORT: { kind: 'failed-precondition', message: 'There isn’t that much in stock at this branch. Check the numbers, or count the stock first.' },
  STOCK_COUNT_BELOW_HELD: {
    kind: 'failed-precondition',
    message:
      'Fewer were counted than are held for shop orders (being paid for, or paid and not handed over yet). Wait a few minutes for payments under way to finish, or hand over or cancel those orders, then count again.',
  },
  TRANSFER_NOT_SENT: { kind: 'failed-precondition', message: 'This transfer was already received or cancelled.' },
  SOLD_OUT: { kind: 'failed-precondition', message: 'Sorry, not enough of this item is left at your branch. Change the quantity or choose something else.' },
  NOT_FOR_SALE: { kind: 'failed-precondition', message: 'This item isn’t for sale in the shop.' },
  TOO_MANY_OPEN_ORDERS: { kind: 'failed-precondition', message: 'You already have several shop orders waiting. Pay for or cancel one of those first.' },
  ORDER_NOT_PLACED: { kind: 'failed-precondition', message: 'This order isn’t waiting for payment any more: it was paid, or cancelled.' },
  ORDER_STATE: { kind: 'failed-precondition', message: 'This order can’t do that in the state it is in now. Open it again to see where it stands.' },
  NOT_HELD: { kind: 'failed-precondition', message: 'Not enough stock is held for this order yet. Receive or count the stock, then try again.' },
  REFUND_NOT_DONE: { kind: 'failed-precondition', message: 'This order’s payment hasn’t been refunded in full yet. Refund it on Payments first.' },
  NO_OPEN_DELIVERY: { kind: 'failed-precondition', message: 'This member has no home delivery waiting to go out. Book one first, or hand the order over at the branch.' },
  ON_DELIVERY: { kind: 'failed-precondition', message: 'This order is out with a home delivery. Wait until the visit is reported, then try again.' },

  // ---- The incident register, the password vault and the print and brand kit (incidents/, vault/, printkit/).
  INCIDENT_CLOSED: { kind: 'failed-precondition', message: 'This incident is closed. Open it again first to change it.' },
  INCIDENT_ACTIONS_OPEN: { kind: 'failed-precondition', message: 'Some follow-up actions are not done yet. Mark them done (or remove them) before closing the incident.' },
  INCIDENT_TOO_MANY: { kind: 'failed-precondition', message: 'This incident has as many of these as one incident can hold.' },
  VAULT_ARCHIVED: { kind: 'failed-precondition', message: 'This entry is archived. Bring it back first.' },
  VAULT_UNREADABLE: { kind: 'failed-precondition', message: 'This password can’t be opened: it was saved under another key or changed outside StoryMaze. The branch owner has to enter it again.' },
  PRINT_ITEM_ARCHIVED: { kind: 'failed-precondition', message: 'This item of the print & brand kit is archived. Whoever keeps it can bring it back.' },
  PRINT_UPLOAD_MISSING: { kind: 'failed-precondition', message: 'A file didn’t finish uploading, or it was already used. Choose it and upload it again.' },
  PRINT_ITEM_NOT_FILLABLE: { kind: 'failed-precondition', message: 'This item doesn’t take the branch’s details: download it as it is.' },
  NOT_ARCHIVED: { kind: 'failed-precondition', message: 'This is in use already: there is nothing to bring back.' },

  // ---- TDS: challans and quarterly returns (tds/; docs/TDS.md).
  NO_TAN: { kind: 'failed-precondition', message: 'The organisation’s TAN isn’t entered yet: every challan and return is filed under it. An owner enters it under Master Control → Organisation.' },
  TDS_DEPOSITED: { kind: 'failed-precondition', message: 'The TDS on this payment is already deposited with a challan. Take it out of the challan first.' },
  CHALLAN_RECORDED: { kind: 'failed-precondition', message: 'A challan with this BSR code, date and serial number is already recorded. Open it instead of recording it again.' },
  TDS_AMOUNTS_DIFFER: {
    kind: 'failed-precondition',
    message: 'The challan’s income tax, surcharge and cess don’t add up to the TDS of the deductions chosen. Check the amounts, or the deductions.',
  },
  TDS_MIXED: {
    kind: 'failed-precondition',
    message: 'One challan deposits the TDS of one return (24Q, 26Q or 27Q) and one kind of deductee (companies, or everyone else). Record one challan for each.',
  },
  QUARTER_NOT_OVER: { kind: 'failed-precondition', message: 'A quarter’s return is filed once the quarter is over.' },
  NOTHING_TO_DEPOSIT: { kind: 'failed-precondition', message: 'Choose the deductions this challan deposits.' },
  // ---- The website, WhatsApp and email.
  EMAIL_ERROR: { kind: 'failed-precondition', message: "The email couldn't be sent. Please try again." },
  EMAIL_NOT_CONFIGURED: { kind: 'failed-precondition', message: 'Email is not set up yet. A Super Admin sets it up under Settings → Master Control → Email.' },
  NOTHING_TO_REVIEW: { kind: 'failed-precondition', message: 'There are no changes to review.' },
  NOT_PUBLISHED: { kind: 'failed-precondition', message: 'This has never been published.' },
  SLUG_TAKEN: { kind: 'failed-precondition', message: 'Another item already uses this address. Choose another.' },
  WHATSAPP_DISABLED: { kind: 'failed-precondition', message: 'WhatsApp messages are switched off for this branch.' },
  WHATSAPP_ERROR: { kind: 'failed-precondition', message: "WhatsApp couldn't send this. Please try again." },
  WHATSAPP_NOT_CONFIGURED: { kind: 'failed-precondition', message: 'WhatsApp is not set up for this branch.' },
} as const satisfies Record<string, { kind: FunctionsErrorCode; message: string }>;

export type Reason = keyof typeof REASONS;
/** The callable error codes reasons travel as. */
export type ErrorKind = (typeof REASONS)[Reason]['kind'];
/** The reasons of a refusal for a business rule (`errors.conflict`). */
export type RuleReason = { [R in Reason]: (typeof REASONS)[R]['kind'] extends 'failed-precondition' ? R : never }[Reason];

/** Whether `value` is one of the reasons in the list. */
export const isReason = (value: unknown): value is Reason => typeof value === 'string' && Object.hasOwn(REASONS, value);

/** What a refusal carries besides its message: the reason, and for INVALID_INPUT the problem with each field. */
export interface ErrorDetails {
  reason: Reason;
  issues?: FieldIssue[];
}

/**
 * A refusal with a message safe to show to users: the reason from the list (which also gives its callable code), and
 * a message, by default the reason's own. Never put internal details here.
 */
export class AppError extends HttpsError {
  declare readonly details: ErrorDetails;
  readonly reason: Reason;
  constructor(reason: Reason, message: string = REASONS[reason].message, issues?: FieldIssue[]) {
    // `issues` only when there are some: tests and older web builds compare details as `{ reason }`.
    super(REASONS[reason].kind, message, issues?.length ? { reason, issues } : { reason });
    this.reason = reason;
  }
}

/** The one problem of a refusal about the field at `path` ("" for the input as a whole); none without a path. */
const issueAt = (path: string | undefined, message: string): FieldIssue[] | undefined => (path === undefined ? undefined : [{ path, label: fieldLabel(path ? path.split('.') : []), message }]);

export const errors = {
  unauthenticated: () => new AppError('UNAUTHENTICATED'),
  inactiveUser: () => new AppError('USER_INACTIVE'),
  forbidden: (message?: string) => new AppError('FORBIDDEN', message),
  /**
   * An input the handler refuses after it parsed (a rule across fields, a lookup). With `path` (e.g. "address.postalCode")
   * the problem is shown at that field too.
   */
  invalid: (message: string, path?: string) => new AppError('INVALID_INPUT', message, issueAt(path, message)),
  /** An input that failed its schema: every field's problem (core/issues.ts), summed up in the message. */
  invalidFields: (issues: FieldIssue[]) => new AppError('INVALID_INPUT', issuesSummary(issues), issues),
  notFound: (what: string) => new AppError('NOT_FOUND', `${what} was not found.`),
  /**
   * A business rule refuses; the message, when given, says what is wrong here and what to do. With `path`, the rule is
   * about that field (a mobile number another member uses, a branch code taken) and the form shows it there too.
   */
  conflict: (reason: RuleReason, message?: string, path?: string) => new AppError(reason, message, issueAt(path, message ?? REASONS[reason].message)),
  /** An hourly limit is used up (core/limits.ts). */
  rateLimited: () => new AppError('RATE_LIMITED'),
  /** The caller's roles ask for the second sign-in step and this sign-in hasn't passed it yet (core/secondStep.ts). */
  secondStepRequired: () => new AppError('SECOND_STEP_REQUIRED'),
  /** The action's module isn't On where the call is about (core/modules.ts); the message names the module. */
  moduleOff: (message: string) => new AppError('MODULE_OFF', message),
  /** An action whose handler decided nothing about who may call it (core/rbac.ts `Actor.decided`): a bug in it, never the caller's doing. */
  noAccessCheck: () => new AppError('NO_ACCESS_CHECK'),
  busy: () => new AppError('BUSY'),
  afterPending: () => new AppError('AFTER_PENDING'),
  requestIdReused: (message?: string) => new AppError('REQUEST_ID_REUSED', message),
  unknownAction: () => new AppError('UNKNOWN_ACTION'),
  internal: () => new AppError('INTERNAL'),
};
