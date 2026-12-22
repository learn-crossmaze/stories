import { placeholders } from '../core/notifyRegistry.js';

/**
 * Turns an event's email wording into the email itself (docs/EMAIL.md §4): {{placeholders}} filled, a plain-text
 * part and an HTML part, with the organization's name (and logo, where it has one) at the top, its brand colour on
 * the button and its name and branch in the footer. Every value and every word of the wording is escaped in the HTML,
 * so nothing a member or staff member typed can become markup.
 */
export interface EmailBrand {
  /** The organization's name, as the sender and in the footer. */
  orgName: string;
  /** '#rrggbb', or null for StoryMaze's own. */
  color: string | null;
  /** An https URL of its logo, or null. */
  logoUrl: string | null;
  /** The branch it is about, for the footer. */
  branchName?: string | null;
  /** Where replies go (the branch's email), shown in the footer. */
  replyTo?: string | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** StoryMaze's own colour, used when an organization's would be hard to read on white. */
export const STORIES_COLOR = '#b4502b';
/** Where a staff notice's link opens: the staff console. */
export const STAFF_APP_URL = 'https://app.storymaze.in';
/** A member's link: the member area. */
export const MEMBER_AREA_URL = 'https://storymaze.in/account';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Fills {{placeholders}} with plain values (unknown ones are left empty). */
export const fillText = (template: string, values: Record<string, string>) => template.replace(PLACEHOLDER, (_, k: string) => values[k] ?? '');

/** The placeholders a wording uses that `known` doesn't list. */
export const unknownPlaceholders = (template: string, known: readonly string[]) => placeholders(template).filter((p) => !known.includes(p));

/** Relative luminance of a '#rrggbb' colour (WCAG 2). */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The colour for the header and button: the organization's when white text on it is easy to read (4.5:1), else StoryMaze's. */
export function buttonColor(color: string | null): string {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return STORIES_COLOR;
  return 1.05 / (luminance(color) + 0.05) >= 4.5 ? color.toLowerCase() : STORIES_COLOR;
}

/** Plain text as HTML paragraphs: a blank line starts a new paragraph, a single line break stays a line break. */
function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px">${p.split('\n').map(escapeHtml).join('<br>')}</p>`)
    .join('');
}

/** A subject on one line, never empty. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * Renders an email from its wording and values. `button` adds a link to open (a staff notice's page, the member
 * area); its URL must be https, else it is left out.
 */
export function renderEmail(input: { subject: string; body: string; values: Record<string, string>; brand: EmailBrand; button?: { label: string; url: string } | null }): RenderedEmail {
  const { brand, values } = input;
  const subject = oneLine(fillText(input.subject, values)) || brand.orgName;
  const body = fillText(input.body, values).trim();
  const button = input.button && /^https:\/\/[^\s"'<>]+$/.test(input.button.url) ? input.button : null;
  const footer = [brand.orgName, brand.branchName].filter(Boolean).join(' · ');

  const text = [body, button ? `${button.label}: ${button.url}` : '', `--\n${footer}${brand.replyTo ? `\nReply to ${brand.replyTo}` : ''}`].filter(Boolean).join('\n\n');

  const color = buttonColor(brand.color);
  const logo = brand.logoUrl && /^https:\/\/[^\s"'<>]+$/.test(brand.logoUrl) ? brand.logoUrl : null;
  const header = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(brand.orgName)}" height="48" style="display:block;max-height:48px;border:0">`
    : `<div style="font-size:20px;font-weight:700;color:${color}">${escapeHtml(brand.orgName)}</div>`;
  const cta = button
    ? `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">${escapeHtml(button.label)}</a></p>`
    : '';
  const html = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>',
    escapeHtml(subject),
    '</title></head><body style="margin:0;padding:0;background:#f6f4f1">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f4f1"><tr><td align="center" style="padding:24px 12px">',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;border-top:4px solid ${color}">`,
    `<tr><td style="padding:24px 28px 8px">${header}</td></tr>`,
    `<tr><td style="padding:8px 28px 8px;font:16px/1.5 Arial,Helvetica,sans-serif;color:#222222">${paragraphs(body)}${cta}</td></tr>`,
    `<tr><td style="padding:16px 28px 24px;border-top:1px solid #eeeeee;font:13px/1.5 Arial,Helvetica,sans-serif;color:#666666">${escapeHtml(footer)}`,
    brand.replyTo ? `<br>Reply to ${escapeHtml(brand.replyTo)}` : '',
    '</td></tr></table></td></tr></table></body></html>',
  ].join('');
  return { subject, text, html };
}
