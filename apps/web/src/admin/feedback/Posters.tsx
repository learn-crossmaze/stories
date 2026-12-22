// Members → QR posters (docs/FEEDBACK.md §5): an A4 poster or A5 flyer with a QR code people scan with their phone's
// camera: to join the library with their branch already chosen, to give feedback on the website's feedback page, or to
// message or call the branch. It wears the organization's logo and colour (Master control → Branding), the StoryMaze
// ones where none is set, and is printed, or saved as a PDF, from the browser: the print styles leave out the
// menu, the top bar and the controls, and the page is sized to the poster while it prints.
import { PageTitle } from '../../shared/pageTitle';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { env } from '../../config/env';
import { feedbackPageUrl, listForms } from '../../data/feedback';
import { brandingOf, type Branch, type Org } from '../../data/org';
import { isBrandColor, textOn } from '../../shared/brandColor';
import { internationalDigits, isMobile, phoneText, telLink, whatsappLink } from '../../shared/PhoneLink';
import { EmptyState, Icon, NoOrgState } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fb } from '../../strings/feedback';
import { SelectField, TextField } from '../components/Dialog';
import { Notice, QrCode } from '../components/kit';
import { useWorkspace } from '../Workspace';

export type PosterKind = 'join' | 'feedback' | 'contact';
export type PosterSize = 'A4' | 'A5';
const KINDS: PosterKind[] = ['join', 'feedback', 'contact'];

/** The StoryMaze look, for an organization that has not set its own. */
export const STORIES_BRAND = { color: '#b4502b', logoUrl: '/logo.svg', name: 'StoryMaze' } as const;

/** What a poster shows of the organization: its logo, colour and name, each falling back to StoryMaze's. */
export function posterBrand(org: Pick<Org, 'name' | 'branding'>) {
  const b = brandingOf(org);
  const color = isBrandColor(b.color) ? b.color : STORIES_BRAND.color;
  return { color, onColor: textOn(color), logoUrl: b.logoUrl ?? STORIES_BRAND.logoUrl, name: b.shortName || org.name || STORIES_BRAND.name };
}

/**
 * The member area's sign-up, with the library and branch chosen once the visitor has an account (member/
 * JoinMembership.tsx reads them from the Membership page's address).
 */
export const joinUrl = (memberUrl: string, orgId: string, branchId: string) =>
  `${memberUrl}/sign-in?create=1&next=${encodeURIComponent(`/membership?org=${encodeURIComponent(orgId)}&branch=${encodeURIComponent(branchId)}`)}`;

/** What a poster's code opens: null when there is nothing to open (a branch without a phone number). */
export function posterTarget(kind: PosterKind, orgId: string, branchId: string, phone: string): string | null {
  if (kind === 'join') return joinUrl(env.memberUrl, orgId, branchId);
  if (kind === 'feedback') return feedbackPageUrl(env.siteUrl, orgId, branchId);
  if (!phone.trim()) return null;
  // A mobile opens a WhatsApp chat; a landline is called instead.
  return isMobile(phone) ? whatsappLink(phone) : internationalDigits(phone) ? telLink(phone) : null;
}

const DEFAULTS: Record<PosterKind, { headline: string; line: (branch: string) => string }> = {
  join: { headline: fb.joinHeadline, line: fb.joinLine },
  feedback: { headline: fb.feedbackHeadline, line: () => fb.feedbackLine },
  contact: { headline: fb.contactHeadline, line: () => fb.contactLine },
};

/** Prints the poster alone, on a page its own size with no margin; the page goes back as it was afterwards. */
function printPoster(size: PosterSize, title: string) {
  const page = document.createElement('style');
  page.textContent = `@page { size: ${size} portrait; margin: 0; }`;
  document.head.append(page);
  document.body.classList.add('printing-poster');
  // A PDF is saved under the page's title.
  const before = document.title;
  document.title = title;
  const done = () => {
    page.remove();
    document.body.classList.remove('printing-poster');
    document.title = before;
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

export function Poster({ org, branch, kind, size, headline, line, phone }: { org: Org; branch: Branch; kind: PosterKind; size: PosterSize; headline: string; line: string; phone: string }) {
  const brand = posterBrand(org);
  const target = posterTarget(kind, org.id, branch.id, phone);
  const city = branch.address?.city;
  return (
    <article className={`poster poster-${size.toLowerCase()}`} style={{ ['--poster-brand' as string]: brand.color, ['--poster-on-brand' as string]: brand.onColor }} aria-label={fb.preview}>
      <header className="poster-head">
        <img className="poster-logo" src={brand.logoUrl} alt="" />
        <span className="poster-org">{brand.name}</span>
      </header>
      <div className="poster-body">
        <h2 className="poster-headline">{headline}</h2>
        {line && <p className="poster-line">{line}</p>}
        {target && <QrCode value={target} className="poster-qr" />}
        {target && <p className="poster-scan">{fb.scanHint}</p>}
        {kind === 'contact' && phone.trim() && <p className="poster-call">{fb.call(phoneText(phone))}</p>}
      </div>
      <footer className="poster-foot">
        <strong>{branch.name}</strong>
        {city && <span> · {city}</span>}
        {branch.contact?.phone && kind !== 'contact' && <span> · {phoneText(branch.contact.phone)}</span>}
      </footer>
    </article>
  );
}

/** Whether a branch has a form for everyone open now (otherwise a feedback poster leads to an empty page). */
function useOpenForm(orgId: string, branchId: string, on: boolean) {
  const forms = useAsync(() => (on && branchId ? listForms(orgId, branchId) : Promise.resolve(null)), [orgId, branchId, on]);
  return forms.data ? forms.data.some((f) => f.status === 'PUBLISHED' && f.open && f.audience === 'ANYONE') : null;
}

function PosterMaker({ org, branches }: { org: Org; branches: Branch[] }) {
  const [params] = useSearchParams();
  const asked = params.get('kind') as PosterKind | null;
  const [kind, setKind] = useState<PosterKind>(asked && KINDS.includes(asked) ? asked : 'join');
  const [branchId, setBranchId] = useState(() => branches.find((b) => b.id === params.get('branch'))?.id ?? branches[0].id);
  const [size, setSize] = useState<PosterSize>('A4');
  const branch = branches.find((b) => b.id === branchId) ?? branches[0];
  // The words start as each kind's own, and go back to them when the kind or the branch changes.
  const [headline, setHeadline] = useState(DEFAULTS[kind].headline);
  const [line, setLine] = useState(DEFAULTS[kind].line(branch.name));
  const [phone, setPhone] = useState(branch.contact?.phone ?? '');
  useEffect(() => {
    setHeadline(DEFAULTS[kind].headline);
    setLine(DEFAULTS[kind].line(branch.name));
    setPhone(branch.contact?.phone ?? '');
  }, [kind, branch]);
  const openForm = useOpenForm(org.id, branch.id, kind === 'feedback');
  const target = posterTarget(kind, org.id, branch.id, phone);
  const kindLabel = { join: fb.kindJoin, feedback: fb.kindFeedback, contact: fb.kindContact }[kind];
  return (
    <div className="poster-maker">
      <div className="poster-controls no-print">
        <SelectField
          label={fb.posterKind}
          value={kind}
          onChange={setKind}
          options={KINDS.map((k) => ({ value: k, label: { join: fb.kindJoin, feedback: fb.kindFeedback, contact: fb.kindContact }[k] }))}
        />
        <SelectField label={fb.colBranch} value={branch.id} onChange={setBranchId} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
        <SelectField
          label={fb.size}
          value={size}
          onChange={setSize}
          options={[
            { value: 'A4', label: fb.sizeA4 },
            { value: 'A5', label: fb.sizeA5 },
          ]}
        />
        <TextField label={fb.headline} value={headline} onChange={setHeadline} />
        <TextField label={fb.line} value={line} onChange={setLine} />
        {kind === 'contact' && <TextField label={fb.whatsapp} hint={fb.whatsappHint} type="tel" value={phone} onChange={setPhone} />}
        {kind === 'contact' && !target && <Notice tone="warn">{fb.noPhone}</Notice>}
        {kind === 'feedback' && openForm === false && <Notice tone="warn">{fb.noFeedbackForm}</Notice>}
        {target && (
          <p className="small poster-target">
            <a href={target} target="_blank" rel="noopener noreferrer">
              {target}
            </a>
          </p>
        )}
        <button type="button" className="btn btn-filled" onClick={() => printPoster(size, `${kindLabel} · ${branch.name}`)}>
          <Icon name="print" /> {fb.print}
        </button>
      </div>
      {/* Wider than a phone's screen: a region the keyboard can reach and scroll. */}
      <div className="poster-preview" role="region" aria-label={fb.preview} tabIndex={0}>
        <Poster org={org} branch={branch} kind={kind} size={size} headline={headline.trim()} line={line.trim()} phone={phone} />
      </div>
    </div>
  );
}

export function PostersPage() {
  const { claims } = useAuth();
  const { org, myBranches } = useWorkspace();
  if (!org) return <NoOrgState />;
  const branches = myBranches.filter((b) => can(claims, 'feedback.manage', org.id, b.id));
  return (
    <>
      <header className="page-header no-print">
        <PageTitle>{fb.navPosters}</PageTitle>
        <p className="muted">{fb.postersIntro}</p>
      </header>
      {branches.length ? <PosterMaker org={org} branches={branches} /> : <EmptyState icon="store" title={t.noBranchTitle} message={t.noBranchMessage} />}
    </>
  );
}
