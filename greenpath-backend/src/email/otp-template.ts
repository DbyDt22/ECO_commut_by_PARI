// GreenPath one-time-code email (verification and password reset):
// plain-text + HTML versions with the code, how long it is valid and the
// clock time it expires, and an "ignore if this wasn't you" line.
// Inline styles and tables only, so it renders in Gmail and iOS Mail.

export type OtpPurpose = 'verify' | 'reset';

export type OtpEmailInput = {
  code: string;
  purpose: OtpPurpose;
  ttlMinutes: number;
  now?: Date;
  timeZone?: string; // IANA zone for the "expires at" time; defaults to MAIL_TIMEZONE or Asia/Colombo
  bannerLine?: string; // demo-redirect notice, shown above the content when set
};

export type OtpEmail = { subject: string; text: string; html: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatExpiryTime(expiresAt: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(expiresAt);
  } catch {
    return expiresAt.toISOString().slice(11, 16) + ' UTC';
  }
}

export function buildOtpEmail(input: OtpEmailInput): OtpEmail {
  const now = input.now ?? new Date();
  const timeZone = input.timeZone ?? process.env.MAIL_TIMEZONE ?? 'Asia/Colombo';
  const expiresAt = new Date(now.getTime() + input.ttlMinutes * 60_000);
  const expiryClock = formatExpiryTime(expiresAt, timeZone);
  const isReset = input.purpose === 'reset';

  const subject = isReset
    ? `${input.code} is your GreenPath password reset code`
    : `${input.code} is your GreenPath verification code`;
  const heading = isReset ? 'Reset your password' : 'Verify your work email';
  const intro = isReset
    ? 'Use this code to reset your GreenPath password:'
    : 'Use this code to finish signing up for GreenPath:';
  const validity = `This code expires in ${input.ttlMinutes} minutes (at ${expiryClock}).`;
  const ignore = isReset
    ? "If you didn't ask to reset your password, you can ignore this email. Your password stays the same."
    : "If this wasn't you, you can safely ignore this email. No account will be verified without this code.";
  const spacedCode = input.code.split('').join(' ');

  const text = [
    input.bannerLine ? `${input.bannerLine}\n` : null,
    'GreenPath',
    '',
    heading,
    '',
    intro,
    '',
    `    ${spacedCode}`,
    '',
    validity,
    'Never share this code with anyone. GreenPath staff will never ask for it.',
    '',
    ignore,
  ]
    .filter((line) => line !== null)
    .join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#F4FAF7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1B302B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4FAF7;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:16px;overflow:hidden">
${input.bannerLine ? `<tr><td style="padding:10px 24px;background:#FFF7E6;font-size:12px;color:#7A5B00"><em>${escapeHtml(input.bannerLine)}</em></td></tr>` : ''}
<tr><td style="background:#004F46;padding:18px 24px;color:#FFFFFF;font-size:20px;font-weight:700;letter-spacing:0.5px">Green<span style="color:#8CF000">Path</span></td></tr>
<tr><td style="padding:28px 24px 8px">
<h1 style="margin:0 0 12px;font-size:22px;color:#00443E">${escapeHtml(heading)}</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:22px;color:#1B302B">${escapeHtml(intro)}</p>
<div style="background:#E7F6F1;border-radius:12px;padding:18px 12px;text-align:center;font-size:34px;font-weight:700;letter-spacing:10px;color:#00443E;font-family:'SF Mono',Menlo,Consolas,monospace">${escapeHtml(input.code)}</div>
<p style="margin:20px 0 6px;font-size:14px;line-height:21px;color:#1B302B">${escapeHtml(validity)}</p>
<p style="margin:0 0 20px;font-size:13px;line-height:20px;color:#6A8078">Never share this code with anyone. GreenPath staff will never ask for it.</p>
</td></tr>
<tr><td style="padding:16px 24px 24px;border-top:1px solid #D8E6DF;font-size:12px;line-height:18px;color:#6A8078">${escapeHtml(ignore)}</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

  return { subject, text, html };
}
