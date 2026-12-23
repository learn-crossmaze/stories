// TDS on the payment form (docs/TDS.md §3): the sections the organisation keeps, the one the vendor's work tags (or its
// payments this year) suggest, what the vendor was paid so far in the year, and what the chosen section asks on this
// payment: at the rate for the deductee (20% without a PAN, section 206AA), in whole rupees, once a limit is crossed.
// Shown where TDS is switched on; the payment's own fields stay, so a payment can still be entered by hand.
// Server: functions/src/tds/queries.ts (payAdvice).
import { useEffect, useRef, useState } from 'react';

import { prorateMinor } from '../../data/finance';
import { adviceFor, tdsPayAdvice } from '../../data/tds';
import { money } from '../../shared/format';
import { useAsync } from '../../shared/useAsync';
import { tx } from '../../strings/tds';
import { SelectField } from '../components/Dialog';

const pct = (bp: number) => String(bp / 100);

export interface AdviceChoice {
  section: string;
  rateBp: number;
  tdsMinor: number;
}

/**
 * The TDS part of paying a bill. `owedMinor` of `amountMinor` is what this payment settles; `taxableMinor` is the bill's
 * part before GST, so the TDS is worked out on this payment's share of it. `onUse` fills the payment's section, rate
 * and TDS; it is used once by itself when the advice arrives and the form has none yet.
 */
export function PayAdvice({
  orgId,
  branchId,
  vendorId,
  paidOn,
  owedMinor,
  amountMinor,
  taxableMinor,
  filled,
  onUse,
}: {
  orgId: string;
  branchId: string;
  vendorId: string | null;
  paidOn: string;
  owedMinor: number;
  amountMinor: number;
  taxableMinor: number;
  filled: boolean;
  onUse: (c: AdviceChoice) => void;
}) {
  const advice = useAsync(() => tdsPayAdvice(orgId, branchId, vendorId, paidOn), [orgId, branchId, vendorId, paidOn]);
  const [code, setCode] = useState<string | null>(null);
  const data = advice.data;
  const chosen = code ?? data?.suggested ?? '';
  const section = data?.sections.find((s) => s.code === chosen) ?? null;
  const baseMinor = amountMinor > 0 ? prorateMinor(owedMinor, taxableMinor, amountMinor) : 0;
  const result = section && data ? adviceFor(section, data.vendor?.pan ?? null, baseMinor, data.soFar) : null;
  const used = useRef(false);
  useEffect(() => {
    if (used.current || filled || !section || !result?.due) return;
    used.current = true;
    onUse({ section: section.code, rateBp: result.rateBp, tdsMinor: result.tdsMinor });
  }, [filled, section, result, onUse]);
  if (!data) return null;
  return (
    <div className="span-2 stack-sm">
      <SelectField
        name="tdsChoice"
        label={tx.paySection}
        value={chosen}
        onChange={(c) => {
          setCode(c);
          const s = data.sections.find((x) => x.code === c);
          const r = s ? adviceFor(s, data.vendor?.pan ?? null, baseMinor, data.soFar) : null;
          onUse({ section: s && r?.due ? s.code : '', rateBp: r?.due ? r.rateBp : 0, tdsMinor: r?.tdsMinor ?? 0 });
        }}
        options={[
          { value: '', label: tx.paySectionNone },
          ...data.sections.map((s) => ({
            value: s.code,
            label: `${s.code === data.suggested ? tx.paySuggested(s.code) : s.code}: ${s.name}`,
          })),
        ]}
      />
      {data.vendor && <p className="muted small">{tx.paySoFar(money(data.soFar.yearMinor), money(data.soFar.tdsMinor))}</p>}
      {section && result && (
        <p className={result.due ? 'small' : 'muted small'} role="note">
          {result.due ? `${tx.payDue(section.code, money(result.tdsMinor))} ${tx.payRate(pct(result.rateBp), result.noPan)}` : tx.payBelow(section.code)}
          {result.crossesYear && ` ${tx.payCrosses(section.code, money(section.perYearMinor))}`}
        </p>
      )}
      {result && result.catchUpMinor > 0 && (
        <p className="notice notice-warn" role="note">
          {tx.payCatchUp(money(result.catchUpMinor))}
        </p>
      )}
    </div>
  );
}
