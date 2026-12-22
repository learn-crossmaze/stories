# StoryMaze — Passwords (the password vault)

Each branch's passwords for its **devices**, **Wi-Fi**, **website accounts** and **other** things, kept **sealed** on
the server; each **shown**, one at a time, only to the roles at the branch and the people chosen for it; **every
showing recorded**, with a report for owners of who looked at what. This is the one place StoryMaze gives a stored
secret back to a browser (D82, the stated exception to D23).

- Server: `functions/src/vault/` — `model.ts` (what is stored, where the value is kept, who may see it),
  `entries.ts` (list, save, archive, bring back, choices, the report), `show.ts` (`vault-show`), `index.ts`. The
  machine is `functions/src/machines/vault.ts`.
- Web: `apps/web/src/admin/vault/VaultPage.tsx`, `apps/web/src/data/vault.ts`, `apps/web/src/strings/vault.ts`.
- Help: the "Passwords" guide (`apps/web/src/help/guides/vault.ts`).

## 1. The module and who uses it

The module is `vault` (Off on live until switched on). **While it is off, nobody can have a password shown**: every
`vault-*` call is refused (`MODULE_OFF`).

| Permission     | Who          | What                                                                                                                                                    |
| -------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault.manage` | Branch Owner | Keep the branch's vault: add, change, archive and bring back entries, choose who may see each, see the report; have any of the branch's passwords shown |

Everyone else at the branch sees only the entries shared with them — with one of their roles (a ready-made role or
one of the organization's own) or with them by name — and only what an entry is (name, kind, user name, address,
notes), never who else may see it.

## 2. What is stored

An entry (`orgs/{o}/vaultEntries/{id}`): branch, name, kind, user name, address, notes, the roles and people who may
see it, its status (**Active** or **Archived**, [moves](STATE_MACHINES.md#vault-entry-vaultentry)), how many times it
was shown and by whom last. **The password is not on the entry**: it is sealed with `core/secrets.ts` (AES-GCM, bound
to its document and field) in a document of its own, `orgs/{o}/vaultSecrets/{id}`, which no list reads. A new
password overwrites that document whole: the old value is not kept anywhere. Firestore rules deny every client read
of all three collections.

## 3. Showing a password

`vault-show` is a query that returns one value. In order, it:

1. refuses unless the caller keeps the vault at the entry's branch or the entry is shared with them there (their
   membership, read afresh, covers the branch and holds a chosen role, or they are named) — "This password isn't
   shared with you. Ask the branch owner.";
2. refuses an archived entry (`VAULT_ARCHIVED`);
3. asks for the second sign-in step (`SECOND_STEP_REQUIRED`) where the caller's roles ask for it and this sign-in has
   not passed it (core/secondStep.ts, D34);
4. opens the sealed value (one that can't be opened is refused, `VAULT_UNREADABLE`, and logged by its path only);
5. records the showing — a `vaultShows` document (entry, branch, who, when), the entry's count, and an audit entry
   `vault.show` with no details — and only then returns the value.

It is limited to 30 a person an hour (D21). The page holds the value in memory while it is on screen (a minute at
most), copies it with the browser's clipboard, and never stores it.

## 4. Where the value never goes

Lists and every other result (`vault-list` rows have no value), command results stored for replays (`vault-save`
returns only the entry's id; the request's input is kept only as a keyed digest), audit details (`vault.create` and
`vault.update` say whether the value changed, never what it is), logs and error reports (no message carries it), and
exports (there are none). The emulator tests check each of these with the plain value.

## 5. The report

`vault-report` lists the showings, newest first (300 at most): for an entry, for a branch, or for every branch (with
`vault.manage` for all of them).

## 6. Data and actions

Collections are in docs/DATABASE.md (`vaultEntries`, `vaultSecrets`, `vaultShows`; all function-only). Actions (admin
router): `vault-list`, `vault-save`, `vault-archive`, `vault-restore`, `vault-choices`, `vault-report`, `vault-show`
(30 an hour).
