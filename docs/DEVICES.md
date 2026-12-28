# StoryMaze — Scanner phones and USB scanners

The devices a branch scans with, on Organisation → Devices next to the check-in kiosks ([HRMS.md §8](HRMS.md)): the
phones that open the Scan screen (§2), the USB and Bluetooth scanners at the desks (§3), and the Scan screen itself
(§4). Module `scanners` ([MODULE_SWITCHES.md](MODULE_SWITCHES.md)), new and Off until a Super Admin switches it on.
Decision [D141](DECISIONS.md). Code: `functions/src/devices/` (actions), `functions/src/machines/devices.ts` (states),
`apps/web/src/admin/organization/ScanPhones.tsx`, `UsbScanners.tsx`, `apps/web/src/admin/circulation/ScanPage.tsx`,
`apps/web/src/scan/ScanPair.tsx`.

## 1. Who does what

| Who                                                                       | What                                                                                               |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `devices.manage` at the branch (Owner, Senior Librarian)                  | Add, rename, give to someone, pair again, switch off and delete phones; list USB scanners          |
| A Scan screen right at the branch, and the person it is given to (if any) | Pair a phone (signed in on it): `loans.issue`, `loans.return`, `copies.manage` or `books.transfer` |
| Whoever is signed in on a paired phone                                    | The Scan screen: only what their own rights allow (§4)                                             |

## 2. Scanner phones

A phone is added on Devices → Scanner phones with a name and, if it is someone's own, the person it is given to (one
of the branch's staff who may open the Scan screen there; otherwise anyone at the branch who may). It then **waits to be paired**, as a kiosk does:
its link (`/scan-pair#orgId.scanPhoneId.token`, shown as a QR code) works once, for 30 minutes; the token is a keyed
digest of the phone and the link's number, never stored, so "Pair again" makes every older link useless.

1. The phone opens the link. `/scan-pair` is outside the sign-in gate: it keeps the link in the phone's browser
   (`storymaze.scanPhonePairing`) and goes on to the Scan screen; the address's fragment never reaches a server.
2. Someone signs in on the phone (the person it is given to, if it is given to someone). The sign-in gate sends a
   staff member with a pairing waiting to the Scan screen; someone who may not open it there goes to their usual
   start page, and the phone forgets the link.
3. The Scan screen makes the phone's own secret (32 random bytes) and calls `scanPhones-pair` with the link's token.
   The server checks one of the Scan screen's rights at the phone's branch (`loans.issue`, `loans.return`,
   `copies.manage` or `books.transfer`, as the screen's own page needs) and, if it is given to someone, that it is them
   (`PHONE_NOT_YOURS`); that the link is the current one, not used and not expired (`PAIR_LINK_OFF`); and that the
   branch is not archived. It keeps a keyed digest of the secret, never the secret, and who paired it. The phone keeps
   its key (`storymaze.scanPhone`) and forgets the link either way.
4. While the Scan screen is open it calls `scanPhones-seen` with its key every 5 minutes: the list shows who used it
   last and when (written at most every 2 minutes). A key that is wrong, of a phone switched off, paired again or
   deleted, is refused the same way (`PHONE_OFF`); the phone forgets it and says to ask a manager. Any other failure
   of a later check (no internet, a busy server) leaves the screen as it is, with what is open on it, and says it
   will try again; only the first check, when the screen opens, shows it as not set up.

States (`scanPhone` in [STATE_MACHINES.md](STATE_MACHINES.md)): WAITING → ACTIVE (paired) → REVOKED (switched off,
with a reason) → DELETED; "Pair again" moves an ACTIVE or REVOKED phone back to WAITING with a new link, and its old
key no longer works. A phone in use is switched off before it is deleted (`PHONE_IN_USE`). Every change is audited
(`phone.*`, details read with `devices.manage`).

### Why pairing does not replace signing in (D141)

The phone's key says only **which phone** it is. Every action on the Scan screen is the Desk's own action, run as
the person signed in, with their rights at the branch. So:

- a scanner phone needs no rights of its own, and none can leak: a lost phone's key opens nothing;
- the list shows who used each phone and when, and a manager switches a phone off: its key no longer works, and its
  Scan screen stops the next time it checks (when it opens, and every 5 minutes). The lending actions themselves
  check the person, not the phone, so the person's access is what stops a lost phone at once;
- a lost phone that is still signed in is a lost signed-in session: switch the phone off **and** change that
  person's password or take away their access.

The check-in kiosk is different: nobody signs in on it and it does one thing, record attendance, from a card or a
PIN, so the kiosk's own key is enough there (D140).

## 3. USB and Bluetooth scanners

Devices → USB scanners lists the branch's desk scanners: name, USB or Bluetooth, which desk, model, and the entry in
the asset register ([BRANCH_OPS.md](BRANCH_OPS.md); only the branch's assets of the Scanner category not disposed of
can be picked). `usbScanners-save` adds or edits one, `usbScanners-remove` takes it off the list (with a reason;
the asset stays in the register). Audited as `scanner.*`.

**Test a scanner.** A box the scanner types into, with a QR code on the screen to scan. It shows what was typed, how
long the scan took (a person types far slower than a scanner) and whether it ended with Enter, and what the code is
(a staff card, new or printed before; the kiosk test card; a code to look up). It says the scanner reads QR codes
only for a code that exists nowhere but in a QR code (the test card on the screen, a staff card), scanned at a
scanner's speed: a member number, a copy code or an ISBN may as well be a barcode a 1-D scanner read, so for those
it asks for the QR code on the screen, and text typed by hand or pasted proves nothing. Member cards, staff cards and
book labels are **QR codes**, so a desk scanner must be a 2-D imager: a 1-D laser scanner reads barcodes only and
types nothing for a QR code. The result is noted on the scanner (`usbScanners-recordTest`: reads QR codes, or
barcodes only).

## 4. The Scan screen

Circulation → Scan (`/admin/scan`), for anyone who may issue, take back, shelve or receive books, on a phone paired
at their branch. One box with the camera; phone-sized; added to the home screen from the browser (the console's
manifest has a "Scan" shortcut).

| Scanned                                               | What it shows and does                                                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A member's card (their number)                        | The member, as at the Circulation desk: issue, take back, renew the plan (members found at their home branch)                                       |
| A label of a copy at this branch                      | The book, its state and shelf; take it back (on loan, `loans.return`), shelve it (available, `copies.manage`)                                       |
| A copy at another branch                              | Where it is; on its way here in a transfer, receive it (`books.transfer`)                                                                           |
| A staff card (`STORYMAZE-STAFF:` or `STORIES-STAFF:`) | Whose card it is and whether it works (`idCards-scan`: a replaced, cancelled or leaver's card says so, D142), then that staff check in at the kiosk |
| The kiosk test card                                   | Says the camera works                                                                                                                               |

No new lending or money rules: every button calls the action the Desk, Inventory or Transfers page calls
(`circulation-*`, `copies-shelve`, `transfers-receive`), checked against the signed-in person's rights.

## 5. Card codes

Staff cards printed from 2026-12-22 carry `STORYMAZE-STAFF:<code>`; cards printed before carry `STORIES-STAFF:<code>`.
Kiosks (`cardCodeOf` in `functions/src/hr/kioskRules.ts`, `cardKey` in `apps/web/src/data/kiosk.ts`) and scanners
take both, so no card needs printing again. Member cards and book labels carry the member's or copy's own code.
