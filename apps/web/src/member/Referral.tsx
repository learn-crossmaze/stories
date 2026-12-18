// Invite a friend (member area → Profile; docs/ENQUIRIES.md §5): the member's own link to the website's referral page
// and its QR code, the reward their branch gives, and how their friends are doing. Shown where Enquiries is On at the
// member's home branch, for an active membership. Server: `me-referral`.
import { useState } from 'react';

import { env } from '../config/env';
import type { Membership } from '../data/me';
import { myReferral, referralLink } from '../data/enquiries';
import { money } from '../shared/format';
import { QrCode } from '../shared/QrCode';
import { useAsync } from '../shared/useAsync';
import { eq } from '../strings/enquiries';

export const referralOn = (m: Membership) => m.branch.modules?.enquiries === true && m.member.status === 'ACTIVE';

export function InviteFriends({ m }: { m: Membership }) {
  const mine = useAsync(() => myReferral(m), [m.orgId, m.memberId, m.branch.id]);
  const [copied, setCopied] = useState(false);
  const r = mine.data;
  // Not readable just now: the profile carries on without it.
  if (!r) return null;
  if (!r.code) {
    return (
      <section className="section" aria-labelledby="invite-friends">
        <h2 id="invite-friends">{eq.referTitle}</h2>
        <p className="muted">{eq.referInactive}</p>
      </section>
    );
  }
  const link = referralLink(env.siteUrl, r.code);
  const library = m.branding?.shortName || m.orgName;
  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: eq.referTitle, text: eq.referShareText(library), url: link });
        return;
      } catch {
        // Closed without sharing, or not allowed here: copy instead.
      }
    }
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className="section" aria-labelledby="invite-friends">
      <h2 id="invite-friends">{eq.referTitle}</h2>
      <p className="muted">{eq.referIntro}</p>
      {r.reward && <p>{eq.referReward(r.reward, money)}</p>}
      <div className="field">
        <label htmlFor="invite-link">{eq.referLink}</label>
        <input id="invite-link" readOnly value={link} onFocus={(e) => e.target.select()} />
      </div>
      <p className="row">
        <button type="button" className="btn btn-filled" onClick={() => void share()}>
          {typeof navigator.share === 'function' ? eq.referShare : eq.referCopy}
        </button>
        {copied && (
          <span className="muted small" role="status">
            {eq.referCopied}
          </span>
        )}
      </p>
      <figure className="invite-qr">
        <QrCode value={link} />
        <figcaption className="muted small">{eq.referQr}</figcaption>
      </figure>
      {r.friends > 0 && <p className="muted">{eq.referStats(r.friends, r.joined)}</p>}
      {r.rewards.length > 0 && (
        <>
          <h3>{eq.referRewards}</h3>
          <ul className="plain-list">
            {r.rewards.map((w, i) => (
              <li key={i}>{eq.referRewardFor(w.friendName, w.status === 'USED')}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
