// Module 4: the `otp` block the backend returns from register and from login
// of an unverified account, and how it is handed to the verify screen as
// route params (Expo Router params are strings).

export type OtpBlock =
  | { sent: boolean; expiresInSeconds: number; resendInSeconds: number; code?: undefined }
  | { sent: false; code: 'email_send_failed'; message: string }
  | { sent: false; code: 'otp_cooldown'; resendInSeconds: number };

/** active = a valid code is in the inbox; failed = the email didn't go out; cooldown = wait, then resend. */
export type OtpStatus = 'active' | 'failed' | 'cooldown';

export type VerifyParams = {
  email: string;
  otpStatus: OtpStatus;
  expiresIn?: string;
  resendIn?: string;
};

export function verifyParamsFor(email: string, otp: OtpBlock | undefined): VerifyParams {
  if (!otp) {
    // Older backend: no block. Let the screen request a code itself.
    return { email, otpStatus: 'cooldown', resendIn: '0' };
  }
  if (otp.code === 'email_send_failed') return { email, otpStatus: 'failed' };
  if (otp.code === 'otp_cooldown') return { email, otpStatus: 'cooldown', resendIn: String(otp.resendInSeconds) };
  return {
    email,
    otpStatus: 'active',
    expiresIn: String(otp.expiresInSeconds),
    resendIn: String(otp.resendInSeconds),
  };
}

export function secondsParam(value: string | string[] | undefined, fallback: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
