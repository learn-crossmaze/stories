// A scanner phone's pairing link (docs/DEVICES.md §2): `/scan-pair#orgId.scanPhoneId.token`. The phone keeps the link
// and goes on to the Scan screen: someone signs in there first if nobody is, and the phone pairs for them. The link
// is in the address's fragment, so it never reaches a server's logs.
import { useEffect, useState } from 'react';
import { Navigate } from 'react-router';

import { keepScanPairing, pairingParts } from '../data/scanPhoneStore';
import { paths } from '../paths';
import { dv } from '../strings/devices';

export function ScanPairPage() {
  const [link] = useState(() => pairingParts(decodeURIComponent(window.location.hash.slice(1))));
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (!link) return;
    keepScanPairing(`${link.orgId}.${link.scanPhoneId}.${link.token}`);
    setKept(true);
  }, [link]);
  if (!link) {
    return (
      <main className="sign-in">
        <div className="auth-form">
          <h1>{dv.scanTitle}</h1>
          <p className="form-error" role="alert">
            {dv.pairBadLink}
          </p>
        </div>
      </main>
    );
  }
  return kept ? <Navigate to={paths.adminScan} replace /> : <p className="loading">{dv.pairOpening}</p>;
}
