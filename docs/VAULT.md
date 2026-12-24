# StoryMaze — Passwords (the password vault)

The passwords of each branch's **devices and accounts** — CCTV, Wi-Fi, routers, scanners, card and UPI machines,
printers, kiosks, alarms, lockers, email and social accounts, websites, domains, software, courier, government, bank
and utility accounts (20 kinds) — and of the **whole organisation**, each with an optional **PIN, PUK or recovery
codes**, kept **sealed** on the server. Opening one needs a **code emailed to the person, every time**; every opening
is recorded, and who opened what is a report of its own. This is the one place StoryMaze gives a stored secret back to
a browser (D82, the stated exception to D23; the emailed code per opening is D161).

- Server: `functions/src/vault/` — `model.ts` (what is stored, where the secrets are kept, who may see and open what),
  `entries.ts` (list, save, archive, bring back, choices, the report), `open.ts` (`vault-sendCode`, `vault-open`),
  `index.ts`. The machine is `functions/src/machines/vault.ts`.
- Web: Operations → Passwords (`/ops/passwords`; the old `/ops/vault` opens it) —
  `apps/web/src/admin/vault/VaultPage.tsx`, `apps/web/src/data/vault.ts`, `apps/web/src/strings/vault.ts`.
- Help: the "Passwords" guide (`apps/web/src/help/guides/vault.ts`).

## 1. The module and who uses it

The module is `vault` (Off on live until switched on), and may be switched off at one branch. **Where it is off, nobody
can open a password**: every `vault-*` call about that branch or one of its entries is refused (`MODULE_OFF`). The list
and the report across every branch go ahead while it is On somewhere, and leave out the entries and openings of the
branches where it is off (§5); switched off for the whole organisation, they are refused too.

Rights are checked at the entry's **place**: its branch, or every branch (`*`) for an entry of the whole organisation.

| Permission     | Ready-made roles               | What                                                                                                                                                        |
| -------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault.view`   | Branch Owner, Senior Librarian | See every entry where it is kept (what it is, where it is, its user name), never a password nor who opened it                                               |
| `vault.reveal` | Branch Owner                   | Open any password where it is kept, each time with an emailed code (sensitive: given to a custom role, it asks for the second sign-in step like the others) |
| `vault.manage` | Branch Owner                   | Keep the passwords: add, change, archive and bring back entries, choose who else may open each; open them and see who opened them                           |
| `vault.audit`  | Branch Owner                   | See who opened which password, and when (the report, and each row's "Last opened")                                                                          |

The rights work **alongside each entry's sharing**: an entry can also be shared with roles (ready-made or the
organisation's own) and with named people. Someone may **open** an entry when they hold `vault.reveal` or
`vault.manage` at its place, or when it is shared with them there (their membership, read afresh, covers the place
and holds a chosen role, or they are named). So a custom role "Facility person" with `vault.reveal` at a branch opens
every entry at that branch, shared or not, but not another branch's and not the whole organisation's. Someone with
none of the rights sees only the entries shared with them, and only what an entry is (name, kind, where it is, user
name, address, notes), never who else may open it. Who opened an entry last, when and how many times is part of the
openings: a row carries it only for those with `vault.audit` or `vault.manage` at its place, not for those who only see
(`vault.view`) or open (`vault.reveal`) every entry, nor for those it is shared with.

Sharing is optional: an entry shared with nobody is opened only by those whose role gives `vault.reveal` or
`vault.manage` at its place. A role chosen for an entry of the whole organisation opens it for that role's holders at
every branch, so the form says so beside the choice.

An entry of the whole organisation is kept by those with `vault.manage` at every branch, and may be shared with staff
of any of its branches.

## 2. What is stored

An entry (`orgs/{o}/vaultEntries/{id}`): its place (`branchId`, or `null` for the whole organisation), name, kind,
user name, address, where it is, notes, whether a PIN is kept (`hasExtra`), the roles and people who may open it, its
status (**Active** or **Archived**, [moves](STATE_MACHINES.md#vault-entry-vaultentry)), how many times it was opened
and by whom last. **Neither secret is on the entry**: the password (`value`) and the PIN, PUK or recovery codes
(`extra`) are sealed with `core/secrets.ts` (AES-GCM, each bound to its document and field) in a document of their
own, `orgs/{o}/vaultSecrets/{id}`, which no list reads. A new password or PIN overwrites its field, and "take the PIN
away" deletes it: the earlier value is not kept anywhere. Codes waiting to be used are in `orgs/{o}/vaultCodes/{uid}`
(one a person, as a keyed digest only). Firestore rules deny every client read of all four collections.

## 3. Opening a password

Two queries — never commands, whose results are kept for replays (core/callable.ts), which would show a password
again without a new code and keep the code in a stored result.

**`vault-sendCode`** emails a 6-digit code to the address on the person's StoryMaze profile. In order, it:

1. refuses unless the person may open the entry (§1) — "This password isn't shared with you. Ask the branch owner.";
2. refuses an archived entry (`VAULT_ARCHIVED`);
3. refuses while email is not set up (`EMAIL_NOT_CONFIGURED`: no code could reach them) and for an account with no
   email address (`NO_EMAIL_ADDRESS`);
4. stores the code's keyed digest (with the organisation, the person, the entry and a nonce), when it was sent, when it
   expires (5 minutes) and its tries (none yet) in `vaultCodes/{uid}`, replacing any earlier code of theirs;
5. sends the email (naming the password and its place, never the password), and takes the code back if it fails
   (`EMAIL_ERROR`), so the person can ask again at once.

**`vault-open`** takes the code, and in one transaction:

1. refuses unless the person may open the entry, an archived entry (`VAULT_ARCHIVED`), and a sign-in that has not
   passed the second step where the person's roles ask for it (`SECOND_STEP_REQUIRED`, core/secondStep.ts, D34);
2. refuses when no code of theirs is waiting, or it was sent for another entry (`NO_CODE`), has expired
   (`CODE_EXPIRED`) or has used its 5 tries (`CODE_TRIES_USED`);
3. counts a wrong code as a try and answers `{ opened: false, triesLeft }`; the fifth wrong try uses the code up and is
   audited (`vault.codeLocked`);
4. opens the sealed password and PIN (a secret that can't be opened is refused, `VAULT_UNREADABLE`, logged by its path
   only, with nothing recorded and the code kept);
5. uses the code up, and records the opening — a `vaultShows` document (entry, place, who, when), the entry's count
   and last opener, and an audit entry `vault.show` with no details;
6. returns the password, the PIN (or none) and how long the page shows them (60 seconds), only after that committed.

So every opening needs a fresh code: a code works once, for one person and one entry, for 5 minutes and 5 tries; the
same code sent twice at once opens once. `vault-sendCode` is limited to 20 a person an hour and `vault-open` to 30 (D21).
The page holds what it opened in memory for the minute (or until "Hide now"), copies it with the browser's clipboard,
and never stores it.

## 4. Where a secret never goes

Lists and every other result (`vault-list` rows have neither secret), command results stored for replays (`vault-save`
returns only the entry's id; the request's input is kept only as a keyed digest), audit details (`vault.create` and
`vault.update` say whether the password or the PIN changed, never what they are), logs and error reports (no message
carries them), emails (the code's email names the entry, never its secrets) and exports (there are none). The emulator
tests check each of these with the plain values.

## 5. The list and the report

`vault-list` lists one branch's entries, or (no branch) every entry the person can see across the organisation: those
of every branch they may see, and the whole organisation's. Each row says whether the person may open, change or see
who opened it. Archived entries are listed only to those who keep the passwords where they are.

Across branches it reads only the places the person works at: the whole organisation's entries and their branches'
(`branchId in …`, 30 branches a query), or every entry for staff of every branch and a Super Admin, whose rights reach
every branch. So another branch's entries never take up the list. At most 500 entries come back; past that the result
says `cut: true` and the page asks the person to choose a branch. Entries of a branch where Passwords is off are left
out.

`vault-report` lists the openings, newest first (300 at most): for an entry, for a branch, or for every branch, to those
with `vault.audit` or `vault.manage` there (every branch for the whole list). Across every branch, the openings of a
branch where Passwords is off are left out.

## 6. Data and actions

Collections are in docs/DATABASE.md (`vaultEntries`, `vaultSecrets`, `vaultShows`, `vaultCodes`; all function-only).
Actions (admin router): `vault-list`, `vault-save`, `vault-archive`, `vault-restore`, `vault-choices`, `vault-report`,
`vault-sendCode` (20 an hour), `vault-open` (30 an hour). The audit actions are `vault.create`, `vault.update`,
`vault.archive`, `vault.restore`, `vault.show` and `vault.codeLocked`; their details are read with `vault.manage`.

Before 2026-12-24 a password was shown by `vault-show` without a code, to those who kept the vault and those it was
shared with. Entries saved before then have no `where` or PIN and keep their branch; their earlier showings stay in
`vaultShows` and the audit as `vault.show`.
