import nodemailer, { type Transporter } from 'nodemailer';
import { log } from '../lib/logger.js';
import { buildOtpEmail, type OtpPurpose } from './otp-template.js';

let transporterPromise: Promise<Transporter> | null = null;
let usingEthereal = false;

// Socket-level limits so a dead or slow SMTP server fails fast instead of
// holding a pooled connection open; the OTP caller also has its own 10 s cap.
const SMTP_TIMEOUTS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 };

async function getTransporter(): Promise<Transporter> {
  if (transporterPromise) {
    return transporterPromise;
  }

  const host = process.env.SMTP_HOST;

  if (host) {
    // pool: true keeps a few authenticated SMTP connections open and reuses
    // them, so an OTP send skips the TCP + TLS + AUTH handshake (the slow
    // part with Gmail) after the first message.
    transporterPromise = Promise.resolve(
      nodemailer.createTransport({
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        ...SMTP_TIMEOUTS,
        host,
        port: Number(process.env.SMTP_PORT) || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: process.env.SMTP_USER
          ? {
              user: process.env.SMTP_USER,
              pass: process.env.SMTP_PASS,
            }
          : undefined,
      }),
    );
  } else {
    usingEthereal = true;
    transporterPromise = nodemailer
      .createTestAccount()
      .then((testAccount) =>
        nodemailer.createTransport({
          pool: true,
          maxConnections: 3,
          host: 'smtp.ethereal.email',
          port: 587,
          secure: false,
          auth: {
            user: testAccount.user,
            pass: testAccount.pass,
          },
          ...SMTP_TIMEOUTS,
        }),
      )
      .catch((error) => {
        // Don't cache a failed Ethereal sign-up forever; try again next send.
        transporterPromise = null;
        throw error;
      });
  }

  return transporterPromise;
}

// Called once at server start: creates the transport (Ethereal account or
// pooled SMTP) and opens + authenticates a connection, so the first sign-up
// doesn't pay the multi-second cold start inside its 10 s send budget.
// Never throws; a failure here just means the first send connects itself.
export async function warmUpMailer(): Promise<void> {
  const startedAt = Date.now();
  try {
    const transporter = await getTransporter();
    await transporter.verify();
    log('info', 'email.warmup', { ok: true, ms: Date.now() - startedAt, transport: usingEthereal ? 'ethereal' : 'smtp' });
  } catch (error) {
    log('warn', 'email.warmup', { ok: false, ms: Date.now() - startedAt, error: (error as Error).message });
  }
}

// Codes may appear in the log only outside production (local dev and the
// Ethereal test inbox), never on a real deployment.
export function mayLogOtpCodes(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production';
}

// "pa•••@gmail.com" — enough to follow a send in the log without the full address.
function maskAddress(address: string): string {
  const [name, domain] = address.split('@');
  return domain ? `${name.slice(0, 2)}•••@${domain}` : '•••';
}

// Addresses that can never accept mail. The seed and the smoke tests create
// accounts on made-up domains, so once a real SMTP host is configured every
// send to one of them bounces back into the sending mailbox ("Address not
// found... the domain couldn't be found"). RFC 2606/6761 reserve the
// example/invalid/localhost/test names; `*.greenpath` and test.com are this
// project's own fixtures.
const UNDELIVERABLE_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'test.com']);
const UNDELIVERABLE_SUFFIXES = ['.greenpath', '.example', '.invalid', '.localhost', '.local', '.test'];

export function isUndeliverable(address: string): boolean {
  const domain = address.split('@')[1]?.trim().toLowerCase();
  if (!domain) return true;
  return (
    UNDELIVERABLE_DOMAINS.has(domain) ||
    UNDELIVERABLE_SUFFIXES.some((suffix) => domain === suffix.slice(1) || domain.endsWith(suffix))
  );
}

// Where a message should actually go. A real address is left alone. A demo
// address goes to MAIL_REDIRECT_TO when that is set, and otherwise is not
// sent at all — skipping beats bouncing, and the code/alert is already in
// the server log above.
function resolveRecipient(to: string): { to: string; redirectedFrom?: string } | null {
  if (!isUndeliverable(to)) {
    return { to };
  }
  const redirect = process.env.MAIL_REDIRECT_TO?.trim();
  return redirect ? { to: redirect, redirectedFrom: to } : null;
}

function skipNotice(to: string): void {
  console.log(
    `[EMAIL SKIPPED] ${to} is a demo/test address with no real mailbox, so nothing was sent ` +
      `(this avoids a bounce). Set MAIL_REDIRECT_TO in .env to receive these instead.`,
  );
}

// Keeps the real intended recipient visible once mail is redirected, so a
// redirected inbox is still readable.
function redirectBanner(redirectedFrom: string | undefined): { subject: string; line: string } {
  if (!redirectedFrom) return { subject: '', line: '' };
  return {
    subject: `[demo → ${redirectedFrom}] `,
    line: `This is a GreenPath demo account's email, redirected here because ${redirectedFrom} has no real mailbox.`,
  };
}

export async function sendOtpEmail(
  to: string,
  code: string,
  purpose: OtpPurpose,
  ttlMinutes = 5,
): Promise<void> {
  const label = purpose === 'reset' ? 'PASSWORD RESET' : 'OTP';
  const from = process.env.MAIL_FROM || 'GreenPath <no-reply@greenpath.app>';

  if (mayLogOtpCodes()) {
    console.log(`[${label}] (dev only) Code for ${to}: ${code}`);
  }

  const recipient = resolveRecipient(to);
  if (!recipient) {
    skipNotice(to);
    log('info', 'email.otp.skipped', { purpose, to: maskAddress(to), reason: 'undeliverable_demo_address' });
    return;
  }
  const banner = redirectBanner(recipient.redirectedFrom);
  const email = buildOtpEmail({ code, purpose, ttlMinutes, bannerLine: banner.line || undefined });

  // Unlike the safety emails below, a failed OTP send is NOT swallowed: the
  // caller must tell the user "Couldn't send code" instead of leaving them
  // waiting for an email that will never arrive.
  const startedAt = Date.now();
  try {
    const transporter = await getTransporter();
    const info = await transporter.sendMail({
      from,
      to: recipient.to,
      subject: banner.subject + email.subject,
      text: email.text,
      html: email.html,
    });

    log('info', 'email.otp.sent', {
      purpose,
      to: maskAddress(recipient.to),
      ms: Date.now() - startedAt,
      ok: true,
      transport: usingEthereal ? 'ethereal' : 'smtp',
    });

    if (usingEthereal) {
      const preview = nodemailer.getTestMessageUrl(info);
      if (preview) {
        console.log(`[EMAIL PREVIEW] Open to view the sent email: ${preview}`);
      }
    }
  } catch (error) {
    log('error', 'email.otp.sent', {
      purpose,
      to: maskAddress(recipient.to),
      ms: Date.now() - startedAt,
      ok: false,
      transport: usingEthereal ? 'ethereal' : 'smtp',
      error: (error as Error).message,
    });
    throw error;
  }
}

export type SosEmailDetails = {
  personName: string;
  levelLabel: string; // e.g. "SOS (pressed by rider)" or "Automatic SOS"
  message: string;
  location: { lat: number; lng: number } | null;
  vehiclePlate: string | null;
  occurredAt: Date;
};

// Module 4: emergency notification. Same delivery path and same "never
// fail the caller" rule as sendOtpEmail — the alert is already stored and
// pushed live over the WebSocket, so email is a best-effort extra channel.
export async function sendSosEmail(to: string, details: SosEmailDetails): Promise<void> {
  const from = process.env.MAIL_FROM || 'ECO COMMUTE <no-reply@ecocommute.app>';
  const mapsLink = details.location
    ? `https://www.google.com/maps?q=${details.location.lat},${details.location.lng}`
    : null;

  const lines = [
    `${details.levelLabel} for ${details.personName}`,
    `Time: ${details.occurredAt.toISOString()}`,
    details.vehiclePlate ? `Vehicle: ${details.vehiclePlate}` : null,
    details.message ? `Message: ${details.message}` : null,
    mapsLink ? `Last known location: ${mapsLink}` : 'Location: unavailable',
  ].filter(Boolean) as string[];

  console.log(`[SOS EMAIL] to ${to}:\n  ${lines.join('\n  ')}`);

  const recipient = resolveRecipient(to);
  if (!recipient) {
    skipNotice(to);
    return;
  }
  const banner = redirectBanner(recipient.redirectedFrom);

  try {
    const transporter = await getTransporter();
    const info = await transporter.sendMail({
      from,
      to: recipient.to,
      subject: `${banner.subject}ECO COMMUTE safety alert: ${details.personName}`,
      text: (banner.line ? `${banner.line}\n\n` : '') + lines.join('\n'),
      html:
        (banner.line ? `<p><em>${escapeHtml(banner.line)}</em></p>` : '') +
        lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
    });

    if (usingEthereal) {
      const preview = nodemailer.getTestMessageUrl(info);
      if (preview) {
        console.log(`[EMAIL PREVIEW] Open to view the SOS email: ${preview}`);
      }
    }
  } catch (error) {
    console.error('SOS email send failed (details are in the server log above):', error);
  }
}

// Module 4: other safety notices to emergency contacts (trip started /
// arrived safely, "I'm safe" after an SOS). Same best-effort rule.
export async function sendSafetyNoticeEmail(to: string, subject: string, lines: string[]): Promise<void> {
  const from = process.env.MAIL_FROM || 'ECO COMMUTE <no-reply@ecocommute.app>';
  console.log(`[SAFETY EMAIL] to ${to}: ${subject}\n  ${lines.join('\n  ')}`);

  const recipient = resolveRecipient(to);
  if (!recipient) {
    skipNotice(to);
    return;
  }
  const banner = redirectBanner(recipient.redirectedFrom);

  try {
    const transporter = await getTransporter();
    const info = await transporter.sendMail({
      from,
      to: recipient.to,
      subject: banner.subject + subject,
      text: (banner.line ? `${banner.line}\n\n` : '') + lines.join('\n'),
      html:
        (banner.line ? `<p><em>${escapeHtml(banner.line)}</em></p>` : '') +
        lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
    });
    if (usingEthereal) {
      const preview = nodemailer.getTestMessageUrl(info);
      if (preview) console.log(`[EMAIL PREVIEW] Open to view the safety email: ${preview}`);
    }
  } catch (error) {
    console.error('Safety email send failed (details are in the server log above):', error);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
