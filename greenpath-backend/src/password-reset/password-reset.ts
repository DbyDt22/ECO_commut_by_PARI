import bcrypt from 'bcryptjs';
import { randomInt, randomUUID } from 'node:crypto';
import { pool } from '../db/client.js';
import { sendOtpEmail } from '../email/mailer.js';

// Same timers as the email-verification OTP flow, for consistency.
const CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RESEND_COOLDOWN_MS = 30 * 1000; // 30 seconds
const MAX_ATTEMPTS = 5;

type ResetRow = {
  id: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
  created_at: Date;
};

export type RequestResetResult =
  | { ok: true }
  | { ok: false; reason: 'cooldown'; retryAfterSeconds: number };

// Generates a 6-digit reset code, stores its hash, and (for now) logs it
// to the server console in place of actually sending an email. Returns
// { ok: true } even if the email has no account, so this can't be used
// to discover which emails are registered.
export async function requestPasswordReset(
  email: string,
): Promise<RequestResetResult> {
  const latest = await pool.query<Pick<ResetRow, 'created_at'>>(
    `SELECT created_at FROM password_reset_requests
     WHERE email = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [email],
  );

  const lastSentAt = latest.rows[0]?.created_at;

  if (lastSentAt) {
    const elapsedMs = Date.now() - new Date(lastSentAt).getTime();

    if (elapsedMs < RESEND_COOLDOWN_MS) {
      return {
        ok: false,
        reason: 'cooldown',
        retryAfterSeconds: Math.ceil(
          (RESEND_COOLDOWN_MS - elapsedMs) / 1000,
        ),
      };
    }
  }

  const userResult = await pool.query('SELECT 1 FROM users WHERE email = $1', [
    email,
  ]);

  // Silently succeed for unknown emails. Only registered addresses get
  // a code, but the response looks the same either way.
  if (userResult.rowCount === 0) {
    return { ok: true };
  }

  const code = String(randomInt(100000, 1000000));
  const codeHash = await bcrypt.hash(code, 10);

  await pool.query(
    `INSERT INTO password_reset_requests (id, email, code_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), email, codeHash, new Date(Date.now() + CODE_TTL_MS)],
  );

  // sendOtpEmail now throws on failure (registration needs that). Password
  // reset keeps its previous best-effort behaviour: the failure is already
  // logged by the mailer, and the response stays the same either way.
  try {
    await sendOtpEmail(email, code, 'reset', CODE_TTL_MS / 60_000);
  } catch {
    /* logged in mailer as email.otp.sent ok=false */
  }

  return { ok: true };
}

export type ResetPasswordResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'no_code'
        | 'expired'
        | 'too_many_attempts'
        | 'wrong_code'
        | 'weak_password';
    };

// Checks a submitted code against the most recent unconsumed reset
// request for this email. On success, updates the user's password
// hash and consumes the code so it cannot be replayed.
export async function resetPassword(
  email: string,
  code: string,
  newPassword: string,
): Promise<ResetPasswordResult> {
  const result = await pool.query<ResetRow>(
    `SELECT * FROM password_reset_requests
     WHERE email = $1 AND consumed_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [email],
  );

  const resetRequest = result.rows[0];

  if (!resetRequest) {
    return { ok: false, reason: 'no_code' };
  }

  if (new Date(resetRequest.expires_at).getTime() < Date.now()) {
    return { ok: false, reason: 'expired' };
  }

  if (resetRequest.attempts >= MAX_ATTEMPTS) {
    return { ok: false, reason: 'too_many_attempts' };
  }

  const matches = await bcrypt.compare(code, resetRequest.code_hash);

  if (!matches) {
    await pool.query(
      'UPDATE password_reset_requests SET attempts = attempts + 1 WHERE id = $1',
      [resetRequest.id],
    );

    return { ok: false, reason: 'wrong_code' };
  }

  // Same rules as registration: checked here too, since this path
  // never goes through the register endpoint's validation.
  if (
    newPassword.length < 8 ||
    Buffer.byteLength(newPassword, 'utf8') > 72
  ) {
    return { ok: false, reason: 'weak_password' };
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);

  await pool.query('UPDATE users SET password_hash = $1 WHERE email = $2', [
    passwordHash,
    email,
  ]);

  await pool.query(
    'UPDATE password_reset_requests SET consumed_at = now() WHERE id = $1',
    [resetRequest.id],
  );

  return { ok: true };
}
