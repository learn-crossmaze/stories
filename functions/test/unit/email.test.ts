import { afterEach, describe, expect, it, vi } from 'vitest';

import { CHANNELS, emailVariables, NOTICE_KINDS, NOTIFY_EVENTS, placeholders, SETTABLE_EVENTS } from '../../src/core/notifyRegistry.js';
import { EVENTS } from '../../src/messaging/events.js';
import { EmailError, ZeptoMailProvider, zeptoBody } from '../../src/messaging/emailProvider.js';
import { buttonColor, renderEmail, STORIES_COLOR } from '../../src/messaging/emailRender.js';

// The one list of notifications (core/notifyRegistry.ts), how an email is rendered (messaging/emailRender.ts) and what
// is sent to ZeptoMail (messaging/emailProvider.ts). The sending itself is tested on the emulators (email.test.ts).

describe('notification registry', () => {
  it('names each event once, and every in-app notice kind belongs to one with an in-app channel', () => {
    expect(new Set(NOTIFY_EVENTS.map((e) => e.key)).size).toBe(NOTIFY_EVENTS.length);
    for (const [kind, key] of Object.entries(NOTICE_KINDS)) {
      const e = NOTIFY_EVENTS.find((x) => x.key === key);
      expect(e, kind).toBeTruthy();
      expect(e!.channels.inApp, kind).toBeTruthy();
    }
  });

  it('gives every event a channel, and every email wording only values it can fill', () => {
    for (const e of NOTIFY_EVENTS) {
      expect(
        CHANNELS.some((c) => e.channels[c]),
        e.key,
      ).toBe(true);
      const email = e.channels.email;
      if (!email) continue;
      const known = emailVariables(e).map((v) => v.key);
      expect(
        [...placeholders(email.subject), ...placeholders(email.body)].filter((p) => !known.includes(p)),
        e.key,
      ).toEqual([]);
      expect(email.subject.trim(), e.key).not.toBe('');
    }
  });

  it('keeps today’s behaviour: emails are off until chosen, WhatsApp and in-app notices on as before', () => {
    // Added 2026-12-18: the birthday wishes, off on every channel until an organization chooses them (D46).
    const offUntilChosen = ['birthday_member', 'birthday_staff'];
    // 2026-12-19: except the invitation, which goes only when someone invites a person by email (organization/invites.ts).
    // 2026-12-24: and the joining link, which goes by email only when HR ticks it in Send a joining link (D144).
    const emailOn = ['staff_invite', 'joining_link'];
    for (const e of NOTIFY_EVENTS) {
      if (e.channels.email) expect(e.channels.email.on, e.key).toBe(emailOn.includes(e.key));
      if (offUntilChosen.includes(e.key)) {
        for (const c of CHANNELS) if (e.channels[c]) expect(e.channels[c]!.on, `${e.key} ${c}`).toBe(false);
        continue;
      }
      if (e.channels.inApp) expect(e.channels.inApp.on, e.key).toBe(true);
    }
    // The WhatsApp list is the registry's events with a WhatsApp wording, in the same order and words.
    expect(EVENTS.map((e) => e.key)).toEqual(NOTIFY_EVENTS.filter((e) => e.channels.whatsapp?.body).map((e) => e.key));
    expect(EVENTS.find((e) => e.key === 'renewal_reminder')?.label).toBe('Plan ending soon (renewal reminder)');
    // Meta's category: account updates are utility; the birthday greeting is marketing (2026-12-18, D46).
    expect(EVENTS.filter((e) => e.category === 'MARKETING').map((e) => e.key)).toEqual(['birthday_member']);
    expect(EVENTS.filter((e) => e.category !== 'MARKETING').every((e) => e.category === 'UTILITY')).toBe(true);
    // Staff wishes have no WhatsApp: there they would go as the staff template, a utility one (2026-12-19, D46).
    expect(NOTIFY_EVENTS.find((e) => e.key === 'birthday_staff')!.channels.whatsapp).toBeUndefined();
  });

  it('lists the emails asked for, and the daily summary off until someone turns it on', () => {
    const emails = NOTIFY_EVENTS.filter((e) => e.channels.email).map((e) => e.key);
    expect(emails).toEqual(expect.arrayContaining(['payment_receipt', 'plan_renewed', 'renewal_reminder', 'staff_invite', 'daily_summary', 'leave_decided', 'payslip_ready']));
    const daily = NOTIFY_EVENTS.find((e) => e.key === 'daily_summary')!;
    // Sent since 2026-12-18 (insights/summaryEmail.ts): to the person whose summary is still unread, email only.
    expect(daily.planned).toBeUndefined();
    expect(daily.channels).toEqual({ email: expect.objectContaining({ on: false }) });
    expect(daily.to).toEqual({ kind: 'person' });
    expect(daily.variables.map((v) => v.key)).toEqual(['employee_name', 'branch_name', 'date', 'summary', 'link']);
    // 2026-12-19: the invitation is sent too now (organization/invites.ts), on unless switched off: no email waits any more.
    expect(NOTIFY_EVENTS.filter((e) => e.planned).map((e) => e.key)).toEqual([]);
    expect(NOTIFY_EVENTS.find((e) => e.key === 'staff_invite')!.channels.email?.on).toBe(true);
  });

  it('lets the alerts that something is failing be switched off nowhere in the app', () => {
    for (const key of ['payments_stuck', 'whatsapp_failing', 'email_failing']) {
      expect(NOTIFY_EVENTS.find((e) => e.key === key)?.channels.inApp?.required, key).toBe(true);
    }
    // The staff copy's WhatsApp wording is a template, not a setting.
    expect(SETTABLE_EVENTS.some((e) => e.key === 'staff_alert')).toBe(false);
  });
});

describe('rendering an email', () => {
  const brand = { orgName: 'Stories & Co', color: '#1f6f8b', logoUrl: 'https://cdn.test/logo.png', branchName: 'Central', replyTo: 'central@stories.test' };

  it('fills values, escapes everything a person typed, and keeps plain text beside the HTML', () => {
    const email = renderEmail({
      subject: 'Receipt for {{amount}}',
      body: 'Hello {{member_name}},\n\nThanks <b>a lot</b>.\nSee you',
      values: { amount: '₹500', member_name: '<script>alert(1)</script>' },
      brand,
      button: { label: 'Open', url: 'https://storymaze.in/account' },
    });
    expect(email.subject).toBe('Receipt for ₹500');
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('Thanks &lt;b&gt;a lot&lt;/b&gt;.<br>See you');
    expect(email.html).toContain('Stories &amp; Co · Central');
    expect(email.html).toContain('href="https://storymaze.in/account"');
    expect(email.html).toContain('src="https://cdn.test/logo.png"');
    expect(email.text).toContain('Hello <script>alert(1)</script>,\n\nThanks <b>a lot</b>.');
    expect(email.text).toContain('Open: https://storymaze.in/account');
    expect(email.text).toContain('Reply to central@stories.test');
  });

  it('leaves out a link or logo that is not https, and an unknown value', () => {
    const email = renderEmail({ subject: '  ', body: 'Hi {{nobody}}!', values: {}, brand: { ...brand, logoUrl: 'javascript:alert(1)' }, button: { label: 'Open', url: 'javascript:alert(1)' } });
    expect(email.html).not.toContain('javascript:');
    expect(email.subject).toBe('Stories & Co');
    expect(email.text.startsWith('Hi !')).toBe(true);
  });

  it('uses the organization’s colour only where white text on it is easy to read', () => {
    expect(buttonColor('#1F6F8B')).toBe('#1f6f8b');
    expect(buttonColor('#ffee88')).toBe(STORIES_COLOR);
    expect(buttonColor(null)).toBe(STORIES_COLOR);
    expect(buttonColor('red')).toBe(STORIES_COLOR);
  });
});

describe('ZeptoMail', () => {
  afterEach(() => vi.unstubAllGlobals());
  const message = {
    to: 'asha@example.com',
    toName: 'Asha',
    fromAddress: 'notifications@stories.test',
    fromName: 'Stories',
    replyTo: 'central@stories.test',
    subject: 'Hi',
    html: '<p>Hi</p>',
    text: 'Hi',
  };

  it('sends the body ZeptoMail takes, with the token pasted with or without its scheme', async () => {
    expect(zeptoBody(message)).toEqual({
      from: { address: 'notifications@stories.test', name: 'Stories' },
      to: [{ email_address: { address: 'asha@example.com', name: 'Asha' } }],
      reply_to: [{ address: 'central@stories.test' }],
      subject: 'Hi',
      htmlbody: '<p>Hi</p>',
      textbody: 'Hi',
    });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ request_id: 'r-1' }), { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    const sent = await new ZeptoMailProvider('Zoho-enczapikey secret-token', 'api.zeptomail.eu').send(message);
    expect(sent).toEqual({ messageId: 'r-1' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.zeptomail.eu/v1.1/email');
    expect((init.headers as Record<string, string>).authorization).toBe('Zoho-enczapikey secret-token');
  });

  it('says what went wrong without the key or the address, and which failures may pass', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'TM_3201', message: 'Invalid API Token secret-token for asha@example.com' } }), { status: 401 }));
    const refused = await new ZeptoMailProvider('secret-token').send(message).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EmailError);
    expect((refused as EmailError).message).toContain('refused the API key');
    expect((refused as EmailError).message).not.toContain('secret-token');
    expect((refused as EmailError).message).not.toContain('asha@example.com');
    expect((refused as EmailError).worthRetrying).toBe(false);

    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }));
    const busy = (await new ZeptoMailProvider('k').send(message).catch((e: unknown) => e)) as EmailError;
    expect(busy.worthRetrying).toBe(true);
  });
});
