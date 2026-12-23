# StoryMaze — Incident register

Anything that went wrong at a branch — an **injury**, **damage**, a **theft**, a **complaint**, a **safety** problem
or something **other** — recorded with when and where it happened, how serious it is, the people involved (members,
staff and visitors, by name), what happened and what was done at once; given to someone to **handle**; followed up
with **actions** that have an owner and a due date; with **photos and files**; and **closed with an outcome**. A
sensitive incident is **restricted** to owners and HR and the people handling it. Each opening of an incident and of
each of its files is audited (D83).

- Server: `functions/src/incidents/` — `model.ts` (what is stored, who may see and handle an incident, the summary
  documents), `incidents.ts` (record, change, give to someone, restrict, close, open again, the lists, the incident's
  page, the report), `actions.ts` (follow-up actions), `files.ts` (photos and files), `index.ts`. The machine is
  `functions/src/machines/incidents.ts`.
- Web: `apps/web/src/admin/incidents/` (`IncidentsPage.tsx`, `IncidentPage.tsx`, `IncidentForm.tsx`),
  `apps/web/src/data/incidents.ts`, `apps/web/src/strings/incidents.ts`.
- Help: the "Incidents" guide (`apps/web/src/help/guides/incidents.ts`).

## 1. The module and who uses it

The module is `incidents` (Off on live until switched on).

| Permission             | Who                                                                  | What                                                                           |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `incidents.record`     | Branch Owner, Senior Librarian, Librarian, Delivery person, HR Admin | Record an incident at the branch                                               |
| `incidents.view`       | Branch Owner, Senior Librarian, HR Admin                             | See the branch's incidents (not restricted ones) and the report                |
| `incidents.manage`     | Branch Owner, Senior Librarian, HR Admin                             | Handle them: give one to someone, add and remove actions, close and open again |
| `incidents.restricted` | Branch Owner, HR Admin                                               | See restricted incidents and mark one restricted or lift it                    |

Every permission is checked at the incident's own branch. **The people handling an incident** — whoever recorded it,
its handler and the owners of its actions (`involved`) — see it whatever their permissions, and find it under
_Mine_, while they are still staff at its branch: once their membership ends or is suspended, or they move to another
branch, their part in it no longer counts. Anyone at the branch may be chosen as handler or owner; the handler
chooses an action's owner from the branch's staff as a manager does (`incidents-staff`, asked about the incident).
Someone who may not see an incident is told it was not found. Whoever recorded it may change it while nobody has taken it in hand; after that its handler and those who
manage the branch's incidents may.

## 2. An incident

An incident is numbered from its branch's series (`INC-{BRANCH}-{SEQ:5}`, `core/counters.ts`). Its day may not be in
the future. People named from a record (a member, an employee) are checked against it and named as it says; the
member and employee ids are kept (`memberIds`, `employeeIds`) so that deleting a mistaken record refuses while an
incident names it (`RECORD_IN_USE`). Anyone else is kept by the name typed.

Its **kind** is one of the organisation's incident types (**Settings → Master Control → Incident types**,
`orgs/{o}/config/control` `incidents`, D95): the standard kinds, each of which can be switched off, and up to 30 of the
organisation's own. A new incident, or a change of kind, takes one switched on; an incident keeps a kind switched off
later, and the report counts it under its own name.

States ([moves](STATE_MACHINES.md#incident-incident)): **Reported** → **Being handled** (given to someone) →
**Closed** (with an outcome; only once every action is done or removed, `INCIDENT_ACTIONS_OPEN`); a reported incident
may be closed at once; a closed one is opened again with a reason (back to _Being handled_). Nothing changes on a
closed incident (`INCIDENT_CLOSED`).

**Follow-up actions** (at most 30): what is to be done, who does it (someone at the branch, told by a notice), by
when. Its owner, its handler or a manager marks it done; a handler or manager removes it with a reason.

**Photos and files** (at most 20, PDF, JPEG or PNG of 5 MB, recognised by their first bytes): kept privately in
Storage (`incidents/{orgId}/{incidentId}/{file}`, the file register `incidentFile`) and read only through
`incidents-file`, which checks who is asking and audits the opening.

## 3. Restricted incidents

Whoever records an incident may mark it restricted at once; those with `incidents.restricted` mark it or lift it
later, with a reason. A restricted incident is seen only by them and the people handling it, managed only by
managers who also see restricted ones, and its notices go only to them. Its audit entries are filed under
`incident.restricted.*`, whose details need `incidents.restricted` to read (`AUDIT_DETAIL_NEEDS`, D22); the others
under `incident.*` need `incidents.view`. Audit details never hold the account of what happened, the outcome, an
action's text, a file's name or the people's names: an entry keeps the number, kind, severity, day and status, and
for a change the ids and counts it touched (the handler's and an action owner's user id, an action's id, due day and
whether it is done, a file's id, type and size). The reason a change asks for (opening again, removing an action or a
file, restricting) is on the line every audit reader sees, as for every audited change, so it is written without
names.

## 4. Notices

| When                    | To                                                                                           | Notice                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| An incident is recorded | those who manage the branch's incidents (for a restricted one: who also see restricted ones) | _An incident was recorded_ (`incident_reported`)               |
| It is given to someone  | its handler                                                                                  | _An incident was given to you to handle_ (`incident_assigned`) |
| An action is added      | its owner (unless they added it)                                                             | the same notice (`incident_assigned`, kind `incident.action`)  |

Notices are sent after the commit, keyed by the request (D24), and link to `/ops/incidents/{incidentId}`.

## 5. The report

`incidents-report` counts the incidents of a branch (or of every branch, with `incidents.view` for all of them) by
kind and severity over up to 24 months, from one summary document per branch and month (`incidentStats`, kept in
the same transaction as each change), and how many are open now. Restricted incidents are counted: a count says
nothing about any one.

## 6. Data and actions

Collections are in docs/DATABASE.md (`incidents`, `incidentFiles`, `incidentStats`; all function-only). Actions
(admin router, all `incidents-*`): `record`, `update`, `assign`, `restrict`, `close`, `reopen`, `list`, `mine`, `get`
(audited), `staff`, `report`, `addAction`, `setActionDone`, `removeAction`, `addFile`, `removeFile`, `file`
(audited).
