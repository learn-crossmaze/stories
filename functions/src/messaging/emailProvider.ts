import { logger } from 'firebase-functions';

import { IN_PRODUCTION } from '../core/modules.js';
import { transientStatus } from '../core/retry.js';

/**
 * Who sends StoryMaze's email (docs/EMAIL.md, D32): Zoho ZeptoMail, a transactional email service, through its HTTP
 * API. A Super Admin saves the sender and the API key under Settings → Master Control → Email (messaging/emailSettings.ts).
 * The emulators and the tests never reach ZeptoMail: they use the log-only provider, which logs each email and keeps
 * it in `logOnlyEmail.sent` for the tests to read.
 */
export interface EmailMessage {
  to: string;
  toName?: string;
  fromAddress: string;
  fromName: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  /** Files sent with it (a purchase order's PDF to its vendor), each base64. */
  attachments?: EmailAttachment[];
}

export interface EmailAttachment {
  name: string;
  contentType: string;
  /** The file's bytes, base64. */
  content: string;
}

export interface EmailProvider {
  readonly kind: 'zeptomail' | 'log';
  /** Sends it; resolves to the provider's id for it. Fails with an EmailError. */
  send(m: EmailMessage): Promise<{ messageId: string | null }>;
}

/** EmailError codes when the provider gave no answer: `NETWORK`, it couldn't be reached (nothing went); `NO_ANSWER`, it may have sent it. */
export const EMAIL_NO_ANSWER = 'NO_ANSWER';

export class EmailError extends Error {
  override name = 'EmailError';
  constructor(
    /** HTTP status (0: no answer). */
    readonly status: number,
    /** The provider's own code (e.g. ZeptoMail's TM_3201), NETWORK or NO_ANSWER. */
    readonly code: string,
    message: string,
  ) {
    super(message);
  }

  /**
   * Whether asking again may work: the provider couldn't be reached, timed out on its side (408), asked us to slow
   * down (429) or failed on its side (5xx). Any other refusal stays the same however often it is sent. A send that got
   * no answer after it went is not retried: the email may have gone, and a second try would send it twice.
   */
  get worthRetrying(): boolean {
    return this.code !== EMAIL_NO_ANSWER && transientStatus(this.status);
  }
}

/** ZeptoMail's API hosts: one per data centre. StoryMaze's account is in India. */
export const EMAIL_HOSTS = ['api.zeptomail.in', 'api.zeptomail.com', 'api.zeptomail.eu'] as const;
export type EmailHost = (typeof EMAIL_HOSTS)[number];

const TIMEOUT_MS = 10_000;
/** Network error codes that mean the request never reached the provider (it couldn't connect). */
const NOT_REACHED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

/** Takes the key out of what the provider says, and any email address, so neither reaches a log or a screen. */
function scrub(text: string, key: string): string {
  let out = key ? text.split(key).join('[key]') : text;
  // Simple and linear: a run of non-space characters around an @.
  out = out.replace(/[^\s@;,"'<>]+@[^\s@;,"'<>]+/g, '[email]');
  return out.slice(0, 300);
}

/** ZeptoMail's send-mail API (POST /v1.1/email) with a Mail Agent's send-mail token. */
export class ZeptoMailProvider implements EmailProvider {
  readonly kind = 'zeptomail' as const;
  private readonly key: string;

  constructor(
    apiKey: string,
    private readonly host: EmailHost = 'api.zeptomail.in',
  ) {
    // The token may be pasted with its scheme in front, as ZeptoMail shows it.
    this.key = apiKey.trim().replace(/^Zoho-enczapikey\s+/i, '');
  }

  async send(m: EmailMessage): Promise<{ messageId: string | null }> {
    let res: Response;
    try {
      res = await fetch(`https://${this.host}/v1.1/email`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Zoho-enczapikey ${this.key}` },
        body: JSON.stringify(zeptoBody(m)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const code = (e as { cause?: { code?: unknown } }).cause?.code;
      if (typeof code === 'string' && NOT_REACHED.has(code)) throw new EmailError(0, 'NETWORK', "The email service couldn't be reached. Try again in a minute.");
      throw new EmailError(0, EMAIL_NO_ANSWER, "The email service didn't answer in time.");
    }
    const json = (await res.json().catch(() => ({}))) as {
      request_id?: string;
      message?: string;
      error?: { code?: string; message?: string; details?: { code?: string; message?: string; target?: string }[] };
    };
    if (!res.ok) {
      const e = json.error ?? {};
      const detail = (e.details ?? [])
        .slice(0, 3)
        .map((d) => [d.message, d.target].filter(Boolean).join(': '))
        .filter(Boolean)
        .join('; ');
      const said = scrub([e.message ?? json.message, detail].filter(Boolean).join(' ').trim(), this.key);
      const message =
        res.status === 401 || res.status === 403
          ? `The email service refused the API key${said ? ` (${said})` : ''}. Paste the Mail Agent's send-mail token again under Settings → Master Control → Email.`
          : said || `The email service answered ${res.status}.`;
      throw new EmailError(res.status, e.details?.[0]?.code ?? e.code ?? String(res.status), message);
    }
    return { messageId: json.request_id ?? null };
  }
}

/** The request body ZeptoMail takes. */
export function zeptoBody(m: EmailMessage) {
  return {
    from: { address: m.fromAddress, name: m.fromName },
    to: [{ email_address: { address: m.to, ...(m.toName ? { name: m.toName } : {}) } }],
    ...(m.replyTo ? { reply_to: [{ address: m.replyTo }] } : {}),
    subject: m.subject,
    htmlbody: m.html,
    textbody: m.text,
    ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ name: a.name, mime_type: a.contentType, content: a.content })) } : {}),
  };
}

/**
 * The provider of the emulators and the tests: it sends nothing, logs each email (without its body) and keeps it in
 * `sent`. A test can make the next sends fail (`failNext`).
 */
export class LogOnlyEmailProvider implements EmailProvider {
  readonly kind = 'log' as const;
  readonly sent: EmailMessage[] = [];
  private failures: EmailError[] = [];

  async send(m: EmailMessage): Promise<{ messageId: string | null }> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    this.sent.push(m);
    logger.info('email (log only, not sent)', { subject: m.subject, from: m.fromAddress });
    return { messageId: `log-${this.sent.length}` };
  }

  /** The next sends fail with these errors, in order. */
  failNext(...errors: EmailError[]) {
    this.failures.push(...errors);
  }

  reset() {
    this.sent.length = 0;
    this.failures = [];
  }
}

export const logOnlyEmail = new LogOnlyEmailProvider();

/** The provider for a saved key: ZeptoMail on the live project, the log-only provider in the emulators. */
export function emailProvider(apiKey: string, host: EmailHost): EmailProvider {
  return IN_PRODUCTION ? new ZeptoMailProvider(apiKey, host) : logOnlyEmail;
}
