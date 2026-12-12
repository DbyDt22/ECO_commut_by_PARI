import nodemailer, { type Transporter } from 'nodemailer';

let transporterPromise: Promise<Transporter> | null = null;
let usingEthereal = false;

async function getTransporter(): Promise<Transporter> {
  if (transporterPromise) {
    return transporterPromise;
  }

  const host = process.env.SMTP_HOST;

  if (host) {
    transporterPromise = Promise.resolve(
      nodemailer.createTransport({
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
          host: 'smtp.ethereal.email',
          port: 587,
          secure: false,
          auth: {
            user: testAccount.user,
            pass: testAccount.pass,
          },
        }),
      );
  }

  return transporterPromise;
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

type OtpPurpose = 'verify' | 'reset';

export async function sendOtpEmail(
  to: string,
  code: string,
  purpose: OtpPurpose,
): Promise<void> {
  const isReset = purpose === 'reset';
  const label = isReset ? 'PASSWORD RESET' : 'OTP';
  const subject = isReset
    ? 'Your ECO COMMUTE password reset code'
    : 'Your ECO COMMUTE verification code';
  const action = isReset ? 'reset your password' : 'verify your email';
  const from = process.env.MAIL_FROM || 'ECO COMMUTE <no-reply@ecocommute.app>';

  console.log(`[${label}] Code for ${to}: ${code}`);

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
      text:
        (banner.line ? `${banner.line}\n\n` : '') +
        `Your ECO COMMUTE code to ${action} is: ${code}\n\n` +
        `This code expires in 5 minutes. ` +
        `If you didn't request it, you can safely ignore this email.`,
      html:
        (banner.line ? `<p><em>${escapeHtml(banner.line)}</em></p>` : '') +
        `<p>Your ECO COMMUTE code to ${action} is:</p>` +
        `<p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>` +
        `<p>This code expires in 5 minutes. ` +
        `If you didn't request it, you can safely ignore this email.</p>`,
    });

    if (usingEthereal) {
      const preview = nodemailer.getTestMessageUrl(info);
      if (preview) {
        console.log(`[EMAIL PREVIEW] Open to view the sent email: ${preview}`);
      }
    }
  } catch (error) {
    console.error(
      'Email send failed (the code is in the server log above):',
      error,
    );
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
