import QRCode from 'qrcode';
import { useState } from 'react';

import { QrCode } from './QrCode';
import { contrast, isBrandColor, mix, textOn } from './brandColor';
import type { Branding } from '../data/org';
import { t } from '../strings';
import { rc } from '../strings/records';

/**
 * Member ID card (credit-card size, 85.6 × 54 mm). The QR code holds the member
 * code, so the desk's "Find member" box (scanner or camera) opens the member.
 * Shared by the staff console (print / download, and many on A4 sheets:
 * shared/cardSheet.ts) and the member app (download). Staff have one too, with
 * their employee ID and job.
 */
export interface IdCardInfo {
  /** A member's card (the default) or a staff member's. */
  kind?: 'member' | 'staff';
  /** A staff member's job (designation). */
  role?: string | null;
  orgName: string;
  branchName: string;
  branchPhone?: string | null;
  fullName: string;
  code: string;
  /** What the QR code holds, when not the code: a staff card's code (data/kiosk.ts `staffCardQr`). */
  qr?: string;
  /** End of the paid term, if any ("Valid until"). */
  validUntil?: string | null;
  /** A staff card's own number (docs/HRMS.md §17), printed small so a lost card can be named and cancelled. */
  cardNo?: string | null;
  guardianName?: string | null;
  /** The organization's look (Master Control → Branding): its logo, colour and short name, StoryMaze's own where not set. */
  brand?: Branding | null;
}

/** StoryMaze's own colour, for an organization that hasn't chosen one. */
const INK = '#b4502b';

/** The band's colour, its text colour and the name in it. */
function look(info: IdCardInfo) {
  const color = info.brand?.color;
  const band = isBrandColor(color) ? color : INK;
  return { band, onBand: textOn(band), name: info.brand?.shortName || 'StoryMaze', logoUrl: info.brand?.logoUrl || null };
}
const kicker = (info: IdCardInfo) => (info.kind === 'staff' ? rc.idCardStaff : t.idCardMember);
const dateFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' });
const shortDate = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : dateFmt.format(d);
};

export function IdCard({ info }: { info: IdCardInfo }) {
  const valid = shortDate(info.validUntil);
  const brand = look(info);
  return (
    <div className="id-card" role="img" aria-label={t.idCardAlt(info.fullName, info.code)}>
      <div className="id-card-band" style={{ background: brand.band, color: brand.onBand }}>
        <span className="id-card-brand">
          {brand.logoUrl && <img className="id-card-logo" src={brand.logoUrl} alt="" />}
          <span className="id-card-brand-name">{brand.name}</span>
        </span>
        <span className="id-card-org">{info.orgName}</span>
      </div>
      <div className="id-card-body">
        <div className="id-card-text">
          <span className="id-card-kicker">{kicker(info)}</span>
          <span className="id-card-name">{info.fullName}</span>
          <span className="id-card-code" style={{ color: codeInk(brand.band) }}>
            {info.code}
          </span>
          {info.role && <span className="id-card-meta">{info.role}</span>}
          <span className="id-card-meta">{info.branchName}</span>
          {info.guardianName && <span className="id-card-meta">{t.idCardGuardian(info.guardianName)}</span>}
          {valid && <span className="id-card-meta">{t.idCardValid(valid)}</span>}
          {info.cardNo && <span className="id-card-meta">{rc.idCardNo(info.cardNo)}</span>}
        </div>
        <QrCode value={info.qr ?? info.code} className="id-card-qr" />
      </div>
      <div className="id-card-foot">{info.branchPhone ? t.idCardFootPhone(info.branchPhone) : t.idCardFoot}</div>
    </div>
  );
}

/** The card with Download (PNG) and Print buttons. */
export function IdCardPanel({ info }: { info: IdCardInfo }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="id-card-panel">
      <div className="id-card-print">
        <IdCard info={info} />
      </div>
      <div className="row no-print">
        <button
          type="button"
          className="btn btn-filled"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await downloadIdCard(info);
            } catch (e) {
              console.error(e);
              setError(t.errorGeneric);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t.loading : t.idCardDownload}
        </button>
        <button type="button" className="btn btn-outlined" onClick={printIdCard}>
          {t.idCardPrint}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Prints just the card (the rest of the page is hidden by the `printing-card` print styles). */
export function printIdCard() {
  document.body.classList.add('printing-card');
  const done = () => {
    document.body.classList.remove('printing-card');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

/** Draws the card at 300 dpi (1011 × 638 px) and saves it as a PNG. */
export async function downloadIdCard(info: IdCardInfo) {
  const canvas = await drawIdCard(info);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('could not create the image');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `StoryMaze-ID-${info.code}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Pictures the cards share (the logo, loaded once for a sheet of many): by address. */
const images = new Map<string, Promise<HTMLImageElement | null>>();

/** The card at 300 dpi (1011 × 638 px), its corners see-through. */
export async function drawIdCard(info: IdCardInfo): Promise<HTMLCanvasElement> {
  const W = 1011;
  const H = 638;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  await Promise.all(['600 60px Fraunces', '400 30px Inter', '600 30px Inter'].map((f) => document.fonts?.load(f).catch(() => undefined)));

  const r = 36;
  ctx.beginPath();
  ctx.roundRect(0, 0, W, H, r);
  ctx.fillStyle = '#fbf7f0';
  ctx.fill();
  const brand = look(info);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = brand.band;
  ctx.fillRect(0, 0, W, 130);
  ctx.restore();

  // The logo comes from Storage: drawn only if it loads and the browser lets the canvas be saved with it (the bucket
  // must allow this site, docs/DEPLOYMENT.md); otherwise the card is saved with the name alone.
  let nameX = 48;
  if (brand.logoUrl && !images.has(brand.logoUrl))
    images.set(
      brand.logoUrl,
      loadImage(brand.logoUrl, true).catch(() => null),
    );
  const logo = brand.logoUrl ? await images.get(brand.logoUrl)! : null;
  if (logo && logo.naturalWidth && logo.naturalHeight && canExport(logo)) {
    const scale = Math.min(84 / logo.naturalHeight, 220 / logo.naturalWidth);
    const w = logo.naturalWidth * scale;
    const h = logo.naturalHeight * scale;
    ctx.drawImage(logo, 48, 65 - h / 2, w, h);
    nameX = 48 + w + 20;
  }
  ctx.fillStyle = brand.onBand;
  ctx.font = '600 58px Fraunces, Georgia, serif';
  ctx.textBaseline = 'middle';
  const name = fit(ctx, brand.name, Math.max(120, 528 - nameX));
  ctx.fillText(name, nameX, 66);
  const orgX = nameX + ctx.measureText(name).width + 40;
  ctx.font = '500 28px Inter, system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(fit(ctx, info.orgName, Math.max(200, W - 48 - orgX)), W - 48, 68);
  ctx.textAlign = 'left';

  const qrSize = 330;
  const qrX = W - qrSize - 40;
  const qrY = 160;
  const qr = await loadImage(await QRCode.toDataURL(info.qr ?? info.code, { margin: 1, width: qrSize, errorCorrectionLevel: 'M', color: { dark: '#1e2a2f', light: '#ffffff' } }));
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(qrX - 10, qrY - 10, qrSize + 20, qrSize + 20);
  ctx.drawImage(qr, qrX, qrY, qrSize, qrSize);

  const textW = qrX - 48 - 40;
  let y = 190;
  ctx.fillStyle = '#4a565b';
  ctx.font = '600 24px Inter, system-ui, sans-serif';
  ctx.fillText(kicker(info).toUpperCase(), 48, y);
  y += 62;
  ctx.fillStyle = '#1e2a2f';
  ctx.font = '600 52px Fraunces, Georgia, serif';
  for (const line of wrap(ctx, info.fullName, textW, 2)) {
    ctx.fillText(line, 48, y);
    y += 60;
  }
  ctx.fillStyle = codeInk(brand.band);
  ctx.font = '600 40px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText(info.code, 48, y + 4);
  y += 62;
  ctx.fillStyle = '#4a565b';
  ctx.font = '400 28px Inter, system-ui, sans-serif';
  const valid = shortDate(info.validUntil);
  for (const line of [
    info.role ?? null,
    info.branchName,
    info.guardianName ? t.idCardGuardian(info.guardianName) : null,
    valid ? t.idCardValid(valid) : null,
    info.cardNo ? rc.idCardNo(info.cardNo) : null,
  ]) {
    if (!line) continue;
    ctx.fillText(fit(ctx, line, textW), 48, y);
    y += 40;
  }

  ctx.fillStyle = '#4a565b';
  ctx.font = '400 24px Inter, system-ui, sans-serif';
  ctx.fillText(fit(ctx, info.branchPhone ? t.idCardFootPhone(info.branchPhone) : t.idCardFoot, W - 96), 48, H - 40);
  return canvas;
}

/** The member code in the band's colour, darkened if needed so it reads on the card. */
function codeInk(band: string) {
  for (let t = 0; t <= 1; t += 0.1) {
    const c = mix(band, '#1e2a2f', t);
    if (contrast(c, '#fbf7f0') >= 4.5) return c;
  }
  return '#1e2a2f';
}

/** False when the image would taint the canvas (another site's image the browser won't let the page read back). */
function canExport(img: HTMLImageElement) {
  try {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const c = probe.getContext('2d');
    if (!c) return false;
    c.drawImage(img, 0, 0, 1, 1);
    c.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

function loadImage(src: string, crossOrigin = false): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Shortens text with an ellipsis to fit the width. */
function fit(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > width) s = s.slice(0, -1);
  return `${s}…`;
}

/** Breaks text into at most `max` lines that fit the width (the last one shortened). */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length > max ? [...lines.slice(0, max - 1), fit(ctx, lines.slice(max - 1).join(' '), width)] : lines.map((l) => fit(ctx, l, width));
}
