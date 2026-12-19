import { useEffect } from 'react';
import { useLocation } from 'react-router';

import { AppearanceSettings } from '../shared/AppearanceSettings';
import { useAuth } from '../auth/AuthContext';
import { IdCardPanel } from '../shared/IdCard';
import { day } from '../shared/format';
import { PhoneLink } from '../shared/PhoneLink';
import { t } from '../strings';
import { mt } from '../strings/member';
import { SELECTED_KEY, useMemberData } from './memberData';
import { MemberSwitcher } from './common';
import { maskAadhaar } from '../shared/aadhaar';
import { cardInfo, clearCards, loadCards } from './offlineCard';
import { InviteFriends, referralOn } from './Referral';
import { documentsOn, MyDocuments } from './MyDocuments';

// Profile, ID card and appearance settings.

export function ProfilePage() {
  const { user, repo } = useAuth();
  const { current, overview } = useMemberData();
  const { hash } = useLocation();
  // Offline (or the account didn't load): the ID card saved on this device the last time it did.
  const saved = !current && overview.error && user ? loadCards(user.uid) : null;
  const savedCard = saved && (saved.cards.find((c) => c.memberId === sessionStorageGet(SELECTED_KEY)) ?? saved.cards[0]);
  // "Show my ID card" links here with #id-card: scroll to it once the membership has loaded.
  useEffect(() => {
    if (hash === '#id-card' && current) document.getElementById('id-card')?.scrollIntoView({ block: 'start' });
  }, [hash, current]);
  return (
    <>
      <header className="page-header">
        <h1>{t.navProfile}</h1>
      </header>
      <section className="profile">
        {user?.displayName && <h2>{user.displayName}</h2>}
        {user?.email && <p className="muted">{t.profileSignedInAs(user.email)}</p>}
        <button
          type="button"
          className="btn btn-outlined"
          onClick={() => {
            clearCards();
            void repo.signOut();
          }}
        >
          {t.signOut}
        </button>
      </section>
      {saved && savedCard && (
        <section className="section" id="id-card">
          <h2>{t.idCardTitle}</h2>
          <p className="notice notice-warn small" role="status">
            {mt.idCardOffline(day(saved.savedAt))}
          </p>
          <IdCardPanel info={savedCard} />
        </section>
      )}
      {current && (
        <section className="section" id="id-card">
          <MemberSwitcher />
          <h2>{t.idCardTitle}</h2>
          <p className="muted">{t.idCardIntro}</p>
          <IdCardPanel info={cardInfo(current)} />
        </section>
      )}
      {current && referralOn(current) && <InviteFriends key={current.memberId} m={current} />}
      {current && documentsOn(current) && <MyDocuments key={`docs-${current.memberId}`} m={current} />}
      {current && (
        <section className="section">
          <h2>{t.meMembershipDetails}</h2>
          <dl className="facts">
            <dt>{t.meName}</dt>
            <dd>{current.member.fullName}</dd>
            <dt>{t.meMemberCode}</dt>
            <dd className="mono">{current.member.code}</dd>
            <dt>{t.meDob}</dt>
            <dd>{day(new Date(current.member.dob))}</dd>
            <dt>{t.meMobile}</dt>
            <dd>{current.member.phone ?? '—'}</dd>
            <dt>{t.meEmail}</dt>
            <dd>{current.member.email ?? '—'}</dd>
            {current.member.partnerName && (
              <>
                <dt>{mt.partner}</dt>
                <dd>{current.member.partnerName}</dd>
              </>
            )}
            {current.member.aadhaarLast4 && (
              <>
                <dt>{t.meAadhaar}</dt>
                <dd className="mono">{maskAadhaar(current.member.aadhaarLast4)}</dd>
              </>
            )}
            {current.member.guardian && (
              <>
                <dt>{t.meGuardian}</dt>
                <dd>
                  {current.member.guardian.name} ({current.member.guardian.relationship})
                </dd>
              </>
            )}
            <dt>{t.meLibrary}</dt>
            <dd>
              {current.orgName} · {current.branch.name}
              {current.branch.phone && (
                <div className="small">
                  <PhoneLink number={current.branch.phone} name={current.branch.name} />
                </div>
              )}
              {current.branch.address && (
                <div className="muted small">
                  {[current.branch.address.line1, current.branch.address.city, current.branch.address.postalCode].filter(Boolean).join(', ')}
                </div>
              )}
            </dd>
            <dt>{t.meBorrowedSoFar}</dt>
            <dd>{t.meLifetime(current.member.lifetimeLoans, current.member.lifetimeExchanges)}</dd>
          </dl>
          <p className="muted small">{t.meChangeDetails}</p>
        </section>
      )}
      <section className="section">
        <h2>{t.navAppearance}</h2>
        <p className="muted">{t.apIntro}</p>
        <AppearanceSettings />
      </section>
    </>
  );
}

const sessionStorageGet = (key: string) => {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
};
