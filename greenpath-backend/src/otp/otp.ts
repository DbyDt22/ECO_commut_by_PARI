import { randomInt, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../db/client.js';
import { sendOtpEmail } from '../email/mailer.js';
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_SEND_TIMEOUT_MS,
  OTP_TTL_SECONDS,
  attemptsRemaining,
  codeStatus,
  cooldownRemainingSeconds,
  isActive,
  isWellFormedCode,
  otpDevHookEnabled,
  withTimeout,
} from './otp-rules.js';

type OtpRow = {
  id: string;
  email: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
  created_at: Date;
};

/** Timers the app shows (expiry countdown, resend countdown). */
export type OtpTiming = { expiresInSeconds: number; resendInSeconds: number };

type SendFailed = { ok: false; reason: 'send_failed'; error: string };

export type RequestResult =
  | ({ ok: true; sent: true } & OtpTiming)
  | { ok: true; sent: false; reason: 'no_account' }
  | { ok: false; reason: 'cooldown'; retryAfterSeconds: number }
  | SendFailed;

// ---- Dev-only test hook ---------------------------------------------------
// The database only ever holds a bcrypt hash, so automated smoke tests need
// another way to read the code. The plaintext is kept in memory ONLY when
// otpDevHookEnabled() (NODE_ENV !== 'production' AND OTP_DEV_HOOK=1);
// otherwise nothing is stored and GET /api/dev/last-otp is never registered.
export { otpDevHookEnabled };
const devCodes = new Map<string, string>();
export function devLastOtp(email: string): string | undefined {
  return otpDevHookEnabled() ? devCodes.get(email) : undefined;
}

async function latestCode(email: string): Promise<OtpRow | undefined> {
  const result = await pool.query<OtpRow>(
    `SELECT * FROM otp_requests WHERE email = $1 ORDER BY created_at DESC LIMIT 1`,
    [email],
  );
  return result.rows[0];
}

async function issueCode(email: string): Promise<({ ok: true; sent: true } & OtpTiming) | SendFailed> {
  const code = String(randomInt(100000, 1000000));
  const id = randomUUID();

  await pool.query(
    `INSERT INTO otp_requests (id, email, code_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
    [id, email, await bcrypt.hash(code, 10), OTP_TTL_SECONDS],
  );

  try {
    await withTimeout(sendOtpEmail(email, code, 'verify', OTP_TTL_SECONDS / 60), OTP_SEND_TIMEOUT_MS, 'OTP email send');
  } catch (error) {
    // The user never received this code, so it must not count against the
    // resend cooldown or be the one verify checks: remove it. The account
    // itself is untouched; the app offers "Resend" straight away.
    await pool.query('DELETE FROM otp_requests WHERE id = $1', [id]);
    return { ok: false, reason: 'send_failed', error: (error as Error).message };
  }

  if (otpDevHookEnabled()) devCodes.set(email, code);
  return { ok: true, sent: true, expiresInSeconds: OTP_TTL_SECONDS, resendInSeconds: OTP_RESEND_COOLDOWN_SECONDS };
}

/**
 * Sends a new code (right after registering, the resend button, the safety
 * verify sheet). Enforces the per-email cooldown. Unknown emails get the
 * same outward answer as known ones (no account enumeration) and no email.
 */
export async function requestOtp(email: string): Promise<RequestResult> {
  const last = await latestCode(email);
  const wait = cooldownRemainingSeconds(last?.created_at);
  if (wait > 0) return { ok: false, reason: 'cooldown', retryAfterSeconds: wait };

  const user = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
  if (user.rows.length === 0) return { ok: true, sent: false, reason: 'no_account' };

  return issueCode(email);
}

export type EnsureResult = ({ ok: true; sent: boolean } & OtpTiming) | SendFailed;

/**
 * Login of an unverified user: keep the current code if it can still be
 * used, otherwise send a fresh one. Not blocked by the resend cooldown when
 * the old code is dead (expired or locked), so the user always has a code.
 */
export async function ensureActiveOtp(email: string): Promise<EnsureResult> {
  const last = await latestCode(email);
  const now = new Date();
  if (last && isActive(last, now)) {
    return {
      ok: true,
      sent: false,
      expiresInSeconds: Math.max(0, Math.ceil((last.expires_at.getTime() - now.getTime()) / 1000)),
      resendInSeconds: cooldownRemainingSeconds(last.created_at, now),
    };
  }
  return issueCode(email);
}

export type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'no_code' | 'expired' | 'too_many_attempts' | 'wrong_code';
      attemptsRemaining?: number;
    };

export async function verifyOtp(email: string, code: string): Promise<VerifyResult> {
  const row = await latestCode(email);
  if (!row || row.consumed_at) return { ok: false, reason: 'no_code' };

  const status = codeStatus(row);
  if (status === 'expired') return { ok: false, reason: 'expired' };
  if (status === 'too_many_attempts') return { ok: false, reason: 'too_many_attempts', attemptsRemaining: 0 };

  // Reserve the attempt atomically BEFORE comparing, so parallel guesses can
  // never exceed the cap: each one has to win this UPDATE to be checked.
  const reserved = await pool.query<{ attempts: number }>(
    `UPDATE otp_requests SET attempts = attempts + 1
     WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2
     RETURNING attempts`,
    [row.id, OTP_MAX_ATTEMPTS],
  );
  if (reserved.rows.length === 0) {
    const fresh = await latestCode(email);
    const now = fresh && fresh.id === row.id ? codeStatus(fresh) : 'consumed';
    if (now === 'expired') return { ok: false, reason: 'expired' };
    if (now === 'too_many_attempts') return { ok: false, reason: 'too_many_attempts', attemptsRemaining: 0 };
    return { ok: false, reason: 'no_code' };
  }
  const used = reserved.rows[0].attempts;

  const matches = isWellFormedCode(code) && (await bcrypt.compare(code, row.code_hash));
  if (!matches) {
    const left = attemptsRemaining(used);
    return left === 0
      ? { ok: false, reason: 'too_many_attempts', attemptsRemaining: 0 }
      : { ok: false, reason: 'wrong_code', attemptsRemaining: left };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const consumed = await client.query(
      `UPDATE otp_requests SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id`,
      [row.id],
    );
    if (consumed.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'no_code' };
    }
    await client.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  devCodes.delete(email);
  return { ok: true };
}
