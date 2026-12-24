import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { command } from '../../data/api';
import { AGE_GROUPS, label } from '../../data/common';
import { indexMemberList, listMembers, type Member, memberCounts, type MemberFilters, RENEWAL_DUE_DAYS, type RenewalFilter, renewalState, searchMembers } from '../../data/members';
import { inUse } from '../../shared/moduleUse';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { useAsync } from '../../shared/useAsync';
import { useDebounced } from '../../shared/useDebounced';
import { usePagedQuery } from '../../shared/usePagedQuery';
import { day, relativeDays } from '../../shared/format';
import { reportError } from '../../shared/reportError';
import { paths } from '../../paths';
import { t } from '../../strings';
import { Badge, EmptyState, ErrorState, Icon, SkeletonRows, StatusBadge, TableWrap, type Tone } from '../../shared/ui';
import { Dialog, DialogActions, Form, FormError, IssueAt, TextField, useSubmit } from '../components/Dialog';
import { BranchOrAll, FormSection, ListScope } from '../components/kit';
import { lt } from '../../strings/library';
import { useWorkspace } from '../Workspace';
import { aadhaarError, aadhaarHint, cleanAadhaar } from '../../shared/aadhaar';
import type { Sheet } from '../../shared/xlsx';
import { ft } from '../../strings/files';
import { ExportMenu } from '../components/ExportMenu';
import { collectPages, dateOf, exportName } from '../exports';
import { BulkMenu, ChooseAll, useRowChoice } from '../components/ActionMenu';
import { BulkIdCardsNote, useBulkIdCards } from '../components/BulkIdCards';
import { brandingOf } from '../../data/org';
import { toDate } from '../../data/common';
import type { IdCardInfo } from '../../shared/IdCard';
import { MAX_CARDS } from '../../shared/cardSheet';
import { rc } from '../../strings/records';
import { ml } from '../../strings/memberLetters';
import { MAX_BULK } from '../../data/memberLetters';
import { IssueLettersDialog } from './MemberLetters';
import { pt } from '../../strings/partners';

/** A partner's joining code, as the server takes it (functions/src/core/partners.ts). */
const PARTNER_CODE = /^[A-Z0-9]{4,16}$/;

const age = (dob: string) => {
  const d = new Date(dob);
  const n = new Date();
  let a = n.getFullYear() - d.getFullYear();
  if (n.getMonth() < d.getMonth() || (n.getMonth() === d.getMonth() && n.getDate() < d.getDate())) a--;
  return a;
};

/** Search-as-you-type picker for a member at the current branch. */
export function MemberPicker({ orgId, branchId, onPick, adultsOnly, label: text }: { orgId: string; branchId: string; onPick: (m: Member) => void; adultsOnly?: boolean; label: string }) {
  const [q, setQ] = useState('');
  const debounced = useDebounced(q);
  const results = useAsync(() => (debounced.trim().length >= 2 ? searchMembers(orgId, branchId, debounced) : Promise.resolve([])), [orgId, branchId, debounced]);
  const list = (results.data ?? []).filter((m) => (!adultsOnly || !m.isMinor) && m.status !== 'CLOSED');
  return (
    <div className="field picker">
      <label>
        {text}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={lt.searchMembers} />
      </label>
      {list.length > 0 && (
        <ul className="picker-list">
          {list.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onPick(m)}>
                <strong>{m.fullName}</strong> <span className="mono small">{m.code}</span> <span className="muted small">{m.phone ?? ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Someone to register from their enquiry (Members → Enquiries): the form starts with what they told us. */
export interface FromEnquiry {
  id: string;
  name: string;
  phone: string | null;
  email: string;
}

export function MemberDialog({
  orgId,
  branchId,
  member,
  enquiry,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  member?: Member;
  /** Registers them from this enquiry, which is then marked joined and linked to the new member. */
  enquiry?: FromEnquiry;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [f, setF] = useState({
    fullName: member?.fullName ?? enquiry?.name ?? '',
    dob: member?.dob ?? '',
    phone: (member?.phone ?? enquiry?.phone)?.replace('+91', '') ?? '',
    email: member?.email ?? enquiry?.email ?? '',
    relationship: member?.guardian?.relationship ?? '',
    aadhaar: '',
    partnerCode: '',
  });
  // A new member may be linked to a partner by its joining code, where Partner tie-ups is on at the branch worked at
  // (the one they join; the server refuses an unknown or lapsed code in the words the member app uses). An enquiry's
  // member is linked from their page afterwards.
  const { moduleState } = useWorkspace();
  const askCode = !member && !enquiry && inUse(moduleState('partners'));
  const [whatsapp, setWhatsapp] = useState(!member?.whatsappOptOut);
  const [guardian, setGuardian] = useState<{ id: string; name: string } | null>(member?.guardian ? { id: member.guardian.memberId, name: member.guardian.name } : null);
  const [touched, setTouched] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const minor = /^\d{4}-\d{2}-\d{2}$/.test(f.dob) && age(f.dob) < 18;
  const errors = {
    fullName: f.fullName.trim().length >= 2 ? undefined : t.required,
    dob: /^\d{4}-\d{2}-\d{2}$/.test(f.dob) && new Date(f.dob) < new Date() ? undefined : 'Enter the date of birth.',
    phone: !f.phone.trim() ? (minor ? undefined : lt.mobileHint) : /^[+\d\s-]{10,16}$/.test(f.phone.trim()) ? undefined : 'Enter a valid mobile number.',
    guardian: minor && !guardian ? lt.guardianHint : undefined,
    aadhaar: aadhaarError(f.aadhaar) || undefined,
    partnerCode: askCode && f.partnerCode.trim() && !PARTNER_CODE.test(f.partnerCode.trim().toUpperCase()) ? pt.codeError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = {
      orgId,
      fullName: f.fullName.trim(),
      dob: f.dob,
      phone: f.phone.trim(),
      email: f.email.trim(),
      guardianMemberId: minor ? guardian!.id : null,
      guardianRelationship: minor ? f.relationship.trim() : '',
      // Keep what is on file: the address (entered at sign-up) and, when left empty, the Aadhaar number.
      address: member?.address ?? null,
      aadhaar: cleanAadhaar(f.aadhaar),
      ...(member ? { whatsappOptOut: !whatsapp } : {}),
    };
    const res = member
      ? await command<{ memberId: string }>('members-update', { ...body, memberId: member.id })
      : enquiry
        ? await command<{ memberId: string }>('enquiries-convert', { ...body, enquiryId: enquiry.id, homeBranchId: branchId })
        : await command<{ memberId: string }>('members-register', {
            ...body,
            homeBranchId: branchId,
            ...(askCode && f.partnerCode.trim() ? { partnerCode: f.partnerCode.trim().toUpperCase() } : {}),
          });
    onSaved(res.memberId);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={member ? t.edit : lt.registerMember} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <FormSection title={lt.sectionAbout}>
          <div className="form-grid">
            <div className="span-2">
              <TextField name="fullName" label={lt.fullName} value={f.fullName} onChange={set('fullName')} error={err('fullName')} autoComplete="off" />
            </div>
            <TextField name="dob" label={lt.dob} type="date" value={f.dob} onChange={set('dob')} error={err('dob')} />
            <TextField name="phone" label={lt.mobile} type="tel" value={f.phone} onChange={set('phone')} hint={minor ? undefined : lt.mobileHint} error={err('phone')} />
            <div className="span-2">
              <TextField name="email" label={lt.email} type="email" value={f.email} onChange={set('email')} />
            </div>
            {member && (
              <label className="check span-2">
                <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} /> {lt.whatsappUpdates}
              </label>
            )}
          </div>
        </FormSection>
        <FormSection title={lt.sectionIdentity}>
          <TextField
            name="aadhaar"
            label={lt.aadhaar}
            value={f.aadhaar}
            onChange={set('aadhaar')}
            autoComplete="off"
            hint={aadhaarHint(member?.aadhaarLast4)}
            error={f.aadhaar ? errors.aadhaar : err('aadhaar')}
          />
          {askCode && <TextField name="partnerCode" label={pt.joinCode} value={f.partnerCode} onChange={set('partnerCode')} autoComplete="off" hint={pt.registerCodeHint} error={err('partnerCode')} />}
        </FormSection>
        {minor && (
          <FormSection title={lt.guardian}>
            <div className="guardian-box">
              {guardian ? (
                <p>
                  {lt.guardian}: <strong>{guardian.name}</strong>{' '}
                  <button type="button" className="btn btn-text" onClick={() => setGuardian(null)}>
                    {t.edit}
                  </button>
                </p>
              ) : (
                <MemberPicker orgId={orgId} branchId={branchId} adultsOnly label={lt.guardian} onPick={(m) => setGuardian({ id: m.id, name: m.fullName })} />
              )}
              <IssueAt name="guardianMemberId" value={guardian?.id ?? null} error={touched ? errors.guardian : undefined} />
              <TextField name="guardianRelationship" label={lt.relationship} value={f.relationship} onChange={set('relationship')} hint="e.g. Mother, Father, Guardian" />
            </div>
          </FormSection>
        )}
        <div>
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={member ? t.save : lt.registerMember} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

const RENEWAL_FILTERS: RenewalFilter[] = ['ACTIVE', 'DUE', 'EXPIRED', 'NONE'];
const MEMBER_STATUSES = ['ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
/** Branches whose older members were filled in (or are being) since the app was opened: asked once, not on every visit. */
const listIndexed = new Set<string>();
const RENEWAL_TONE: Record<Exclude<RenewalFilter, ''>, Tone> = { ACTIVE: 'ok', DUE: 'warn', EXPIRED: 'danger', NONE: 'muted' };

/** The members a list shows, as a sheet: the columns of the list, the code and the guardian apart. */
export function memberSheet(rows: Member[]): Sheet {
  const state: Record<Exclude<RenewalFilter, ''>, string> = { ACTIVE: lt.subActive, DUE: lt.subDue(RENEWAL_DUE_DAYS), EXPIRED: lt.subExpired, NONE: lt.subNone };
  return {
    name: lt.membersTitle,
    rows: [
      [ft.memberCode, ft.name, ft.ageGroup, ft.guardian, ft.mobile, ft.plan, ft.renewsOn, ft.subscription, ft.booksOut, ft.status],
      ...rows.map((m) => [
        m.code,
        m.fullName,
        label(m.audience),
        m.guardian?.name ?? '',
        m.phone ?? '',
        m.planName ?? '',
        dateOf(m.renewalDueAt),
        state[renewalState(m)],
        m.activeLoanCount,
        label(m.status),
      ]),
    ],
  };
}

/** Plan and renewal date, with how soon it is (text, never colour alone). */
function RenewalCell({ m }: { m: Member }) {
  const state = renewalState(m);
  if (state === 'NONE') return <span className="muted">{lt.noSubscription}</span>;
  return (
    <>
      <span className="nowrap">{day(m.renewalDueAt)}</span>
      <div>
        <Badge tone={RENEWAL_TONE[state]} className="nowrap">
          {state === 'EXPIRED' ? lt.expiredAgo(relativeDays(m.renewalDueAt)) : relativeDays(m.renewalDueAt)}
        </Badge>
      </div>
    </>
  );
}

/** The members of one branch, or (`branchId` null, "All branches" in the top bar, D181) of every branch. */
function BranchMembers({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const navigate = useNavigate();
  const { org, branch, branches, branchName, moduleState } = useWorkspace();
  const [issuing, setIssuing] = useState<string[] | null>(null);
  const [issuedNote, setIssuedNote] = useState<string | null>(null);
  // The search and the filters are kept in the address (?q=&status=&audience=&renewal=), so Back from a member
  // finds the list as it was left; the dashboard links here with ?renewal=DUE (etc.).
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const debounced = useDebounced(q);
  const status = MEMBER_STATUSES.find((v) => v === params.get('status')) ?? '';
  const audience = AGE_GROUPS.find((v) => v === params.get('audience')) ?? '';
  const renewal = RENEWAL_FILTERS.find((v) => v === params.get('renewal')) ?? '';
  const filters = useMemo<MemberFilters>(() => ({ status, audience, renewal }), [status, audience, renewal]);
  // Each change replaces the address rather than adding to the history: Back leaves the list, not a letter or a filter.
  const setParam = (key: string, value: string) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  // What is typed goes into the address once it has settled.
  const paramsNow = useRef(params);
  paramsNow.current = params;
  useEffect(() => {
    const typed = debounced.trim() ? debounced : '';
    if ((paramsNow.current.get('q') ?? '') !== typed) setParam('q', typed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const [registering, setRegistering] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Registering is at one branch: with every branch shown, the button says to pick one first.
  const manage = can(claims, 'members.manage', orgId, branchId ?? undefined);
  const where = branchId ? branchName(branchId) : t.allBranchesWhere;
  const searching = debounced.trim().length >= 2;
  const set =
    <K extends keyof MemberFilters>(k: K) =>
    (v: MemberFilters[K]) =>
      setParam(k, v);

  // Members registered before the list kept the plan and renewal date on the member are missing from the
  // subscription chips until both are filled in: once per branch, behind the list, which shows at once and is
  // read again (with its counts) only if something was filled in.
  const showing = useRef('');
  showing.current = `${orgId}/${branchId}`;
  useEffect(() => {
    const key = `${orgId}/${branchId}`;
    // Every branch: each branch's older members are filled in when that branch's list is opened.
    if (!branchId || (branch?.id === branchId && branch.memberListIndexedAt) || listIndexed.has(key)) return;
    listIndexed.add(key);
    indexMemberList(orgId, branchId).then(
      (updated) => {
        if (updated > 0 && showing.current === key) setAttempt((n) => n + 1);
      },
      (e: unknown) => {
        // Tried again on the next visit.
        listIndexed.delete(key);
        console.warn('member list index', e);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, branchId]);

  const counts = useAsync(() => memberCounts(orgId, branchId), [orgId, branchId, attempt]);

  // Search matches name, code or mobile; the filters then narrow those matches.
  const searchMatches = async () =>
    (await searchMembers(orgId, branchId, debounced)).filter(
      (m) =>
        (!filters.status || m.status === filters.status) &&
        (!filters.audience || m.audience === filters.audience) &&
        (!filters.renewal || renewalState(m) === filters.renewal || (filters.renewal === 'ACTIVE' && renewalState(m) === 'DUE')),
    );
  const list = usePagedQuery<Member>(async (after) => (searching ? { items: await searchMatches() } : listMembers(orgId, branchId, filters, after)), [orgId, branchId, debounced, filters, attempt]);
  const rows = list.items;
  // Every member the search and filters match, not only the pages loaded so far (up to `cap`).
  const allMatches = async (cap?: number) =>
    searching ? { items: await searchMatches(), capped: false } : await collectPages<Member>((after, size) => listMembers(orgId, branchId, filters, after, size), cap);
  const exportMembers = async () => {
    const { items, capped } = await allMatches();
    return { baseName: exportName('members', branchId ? branchName(branchId) : t.allBranches), sheet: memberSheet(items), capped };
  };

  // Bulk actions on the members chosen with the tick boxes, and ID cards for everyone the list matches.
  const choice = useRowChoice(rows);
  const cards = useBulkIdCards();
  const cardOf = (m: Member): IdCardInfo => ({
    orgName: org?.name ?? '',
    branchName: branchName(m.homeBranchId),
    branchPhone: branches.find((x) => x.id === m.homeBranchId)?.contact.phone ?? null,
    fullName: m.fullName,
    code: m.code,
    validUntil: renewalState(m) === 'ACTIVE' || renewalState(m) === 'DUE' ? (toDate(m.renewalDueAt)?.toISOString() ?? null) : null,
    guardianName: m.guardian?.name ?? null,
    brand: brandingOf(org),
  });
  // Only an active membership has a card to hand out.
  const cardsFor = (list: Member[]) => ({ cards: list.filter((m) => m.status === 'ACTIVE').map(cardOf), skipped: list.filter((m) => m.status !== 'ACTIVE').length });
  const cardsName = exportName('id-cards', branchId ? branchName(branchId) : t.allBranches);
  const bulkActions = [
    {
      key: 'cards',
      label: rc.idCards,
      icon: 'badge' as const,
      disabledReason: choice.rows.length && !choice.rows.some((m) => m.status === 'ACTIVE') ? rc.onlyActive : null,
      onSelect: () => {
        const { cards: list, skipped } = cardsFor(choice.rows);
        cards.make(list, skipped, cardsName);
      },
    },
    // A letter or certificate to each member chosen (docs/MEMBER_LETTERS.md), up to MAX_BULK at a time.
    ...(moduleState('memberLetters') !== 'OFF' && can(claims, 'memberLetters.issue', orgId, branchId ?? undefined)
      ? [
          {
            key: 'letters',
            label: ml.issue,
            icon: 'folder' as const,
            disabledReason: choice.rows.length > MAX_BULK ? ml.tooMany(MAX_BULK) : null,
            onSelect: () => setIssuing(choice.rows.map((m) => m.id)),
          },
        ]
      : []),
  ];
  const cardsListed = () =>
    cards.makeFrom(async () => {
      const { items, capped } = await allMatches(MAX_CARDS);
      return { ...cardsFor(items), over: capped };
    }, cardsName);

  // Enter (a scanned member card ends with one) opens the member straight away: the one whose code was typed
  // in full, or the only match. The filters are not applied, so a scanned card always opens its member.
  const searchBox = useRef<HTMLInputElement>(null);
  const opening = useRef(false);
  const openMatch = async (typed: string) => {
    if (typed.trim().length < 2 || opening.current) return;
    opening.current = true;
    try {
      const found = await searchMembers(orgId, branchId, typed);
      // The box changed (or the page was left) while looking: the list shows what is typed now.
      if (searchBox.current?.value !== typed) return;
      const code = typed.trim().toUpperCase();
      const match = found.find((m) => m.code === code) ?? (found.length === 1 ? found[0] : undefined);
      if (match) void navigate(paths.adminMember(match.id));
    } catch (e) {
      // The list below runs the same search and shows the failure.
      reportError(e, 'load');
    } finally {
      opening.current = false;
    }
  };

  const c = counts.data;
  const chips: { key: RenewalFilter; label: string; n: number | undefined }[] = [
    { key: '', label: lt.allMembers, n: c?.ALL },
    { key: 'ACTIVE', label: lt.subActive, n: c?.ACTIVE },
    { key: 'DUE', label: lt.subDue(RENEWAL_DUE_DAYS), n: c?.DUE },
    { key: 'EXPIRED', label: lt.subExpired, n: c?.EXPIRED },
    { key: 'NONE', label: lt.subNone, n: c?.NONE },
  ];
  const filtered = !!(filters.status || filters.audience || filters.renewal || searching);

  return (
    <>
      <div className="toolbar">
        <input
          ref={searchBox}
          className="search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void openMatch(e.currentTarget.value);
          }}
          placeholder={lt.searchMembers}
          aria-label={lt.searchMembers}
          autoFocus
          data-autofocus
        />
        {manage && (
          <button
            type="button"
            className="btn btn-filled"
            disabled={!branchId}
            title={branchId ? undefined : t.oneBranchHint}
            aria-describedby={branchId ? undefined : 'register-one-branch'}
            onClick={() => setRegistering(true)}
          >
            <Icon name="plus" /> {lt.registerMember}
          </button>
        )}
        {manage && !branchId && (
          <span id="register-one-branch" className="muted small">
            {t.oneBranchHint}
          </span>
        )}
      </div>
      <div className="filter-chips" role="group" aria-label={lt.subscription}>
        {chips.map((chip) => (
          <button key={chip.key || 'all'} type="button" className="chip" aria-pressed={filters.renewal === chip.key} onClick={() => set('renewal')(chip.key)}>
            {chip.label}
            {chip.n !== undefined && <span className="chip-count">{chip.n}</span>}
          </button>
        ))}
      </div>
      <div className="toolbar">
        <select value={filters.status} onChange={(e) => set('status')(e.target.value as MemberFilters['status'])} aria-label={lt.status}>
          <option value="">{lt.allStatuses}</option>
          {MEMBER_STATUSES.map((st) => (
            <option key={st} value={st}>
              {label(st)}
            </option>
          ))}
        </select>
        <select value={filters.audience} onChange={(e) => set('audience')(e.target.value as MemberFilters['audience'])} aria-label={lt.ageGroup}>
          <option value="">{lt.allAges}</option>
          {AGE_GROUPS.map((a) => (
            <option key={a} value={a}>
              {label(a)}
            </option>
          ))}
        </select>
        {filtered && (
          <button
            type="button"
            className="btn btn-text"
            onClick={() => {
              setQ('');
              setParams(
                (now) => {
                  const next = new URLSearchParams(now);
                  for (const key of ['q', 'status', 'audience', 'renewal']) next.delete(key);
                  return next;
                },
                { replace: true },
              );
            }}
          >
            {lt.clearFilters}
          </button>
        )}
        {rows.length > 0 && (
          <div className="list-actions">
            <div className="action-group">
              <BulkMenu
                count={choice.rows.length}
                noneChosen={rc.noneMembers}
                actions={bulkActions}
                listActions={[{ key: 'cardsListed', label: rc.idCardsListed, icon: 'badge', onSelect: cardsListed }]}
              />
              <BulkIdCardsNote state={cards} />
              {issuedNote && (
                <p className="small" role="status">
                  {issuedNote}
                </p>
              )}
            </div>
            <ExportMenu what={lt.membersTitle} build={exportMembers} />
          </div>
        )}
      </div>
      {rows.length > 0 && <ListScope count={rows.length} what={lt.membersShown} where={where} more={list.hasMore} />}
      {list.error && rows.length === 0 ? (
        <ErrorState message={list.error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : list.loading && rows.length === 0 ? (
        <SkeletonRows rows={6} />
      ) : rows.length === 0 ? (
        <EmptyState icon="person" title={filtered ? lt.membersEmpty : lt.membersNone} message="" />
      ) : (
        <>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col" className="choose-col">
                    <ChooseAll choice={choice} label={rc.chooseAllShown} />
                  </th>
                  <th scope="col">{lt.fullName}</th>
                  {!branchId && <th scope="col">{t.branchColumn}</th>}
                  <th scope="col">{lt.memberSince}</th>
                  <th scope="col">{lt.mobile}</th>
                  <th scope="col">{lt.plan}</th>
                  <th scope="col">{lt.renewalDate}</th>
                  <th scope="col">{lt.books}</th>
                  <th scope="col">{lt.status}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td className="choose-col">
                      <input type="checkbox" checked={choice.has(m.id)} onChange={() => choice.toggle(m.id)} aria-label={rc.choose(m.fullName)} />
                    </td>
                    <td>
                      <Link to={paths.adminMember(m.id)}>{m.fullName}</Link>
                      <div className="muted small">
                        {label(m.audience)}
                        {m.guardian && ` · ${lt.guardian}: ${m.guardian.name}`}
                      </div>
                    </td>
                    {!branchId && <td>{branchName(m.homeBranchId)}</td>}
                    <td className="mono">{m.code}</td>
                    <td className="nowrap">
                      <PhoneLink number={m.phone} name={m.fullName} empty="—" />
                    </td>
                    <td>{m.planName ?? '—'}</td>
                    <td>
                      <RenewalCell m={m} />
                    </td>
                    <td>{m.activeLoanCount}</td>
                    <td>
                      <StatusBadge status={m.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {list.error && (
            <p className="form-error" role="alert">
              {list.error}
            </p>
          )}
          {list.hasMore && (
            <button type="button" className="btn btn-outlined load-more" disabled={list.loading} onClick={list.loadMore}>
              {list.loading ? t.loading : t.loadMore}
            </button>
          )}
        </>
      )}
      {registering && branchId && (
        <MemberDialog orgId={orgId} branchId={branchId} onClose={() => setRegistering(false)} onSaved={(id) => navigate(paths.adminMember(id), { state: { subscribe: true } })} />
      )}
      {issuing && <IssueLettersDialog orgId={orgId} memberIds={issuing} onClose={() => setIssuing(null)} onIssued={setIssuedNote} />}
    </>
  );
}

export function MembersPage() {
  const { org } = useWorkspace();
  return (
    <>
      <header className="page-header">
        <PageTitle>{lt.membersTitle}</PageTitle>
      </header>
      <BranchOrAll>{(branchId) => org && <BranchMembers key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
