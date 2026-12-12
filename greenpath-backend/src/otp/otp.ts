import { randomInt, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../db/client.js';
import { sendOtpEmail } from '../email/mailer.js';

type OtpRow = {
  id: string;
  email: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
  created_at: Date;
};

type RequestResult =
  | { ok: true }
  | { ok: false; reason: 'cooldown'; retryAfterSeconds: number };

export async function requestOtp(email: string): Promise<RequestResult> {
  const recent = await pool.query<OtpRow>(
    `SELECT created_at FROM otp_requests
     WHERE email = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [email],
  );

  if (recent.rows.length > 0) {
    const elapsedMs =
      Date.now() - recent.rows[0].created_at.getTime();

    if (elapsedMs < 30_000) {
      return {
        ok: false,
        reason: 'cooldown',
        retryAfterSeconds: Math.ceil((30_000 - elapsedMs) / 1000),
      };
    }
  }

  const userCheck = await pool.query(
    'SELECT 1 FROM users WHERE email = $1',
    [email],
  );

  if (userCheck.rows.length === 0) {
    return { ok: true };
  }

  const code = String(randomInt(100000, 1000000));
  const codeHash = await bcrypt.hash(code, 10);
  const id = randomUUID();

  await pool.query(
    `INSERT INTO otp_requests (id, email, code_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '5 minutes')`,
    [id, email, codeHash],
  );

  await sendOtpEmail(email, code, 'verify');

  return { ok: true };
}

type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'no_code'
        | 'expired'
        | 'too_many_attempts'
        | 'wrong_code';
    };

export async function verifyOtp(
  email: string,
  code: string,
): Promise<VerifyResult> {
  const result = await pool.query<OtpRow>(
    `SELECT * FROM otp_requests
     WHERE email = $1 AND consumed_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [email],
  );

  const row = result.rows[0];

  if (!row) {
    return { ok: false, reason: 'no_code' };
  }

  if (new Date() > row.expires_at) {
    return { ok: false, reason: 'expired' };
  }

  if (row.attempts >= 5) {
    return { ok: false, reason: 'too_many_attempts' };
  }

  const matches = await bcrypt.compare(code, row.code_hash);

  if (!matches) {
    await pool.query(
      'UPDATE otp_requests SET attempts = attempts + 1 WHERE id = $1',
      [row.id],
    );

    return { ok: false, reason: 'wrong_code' };
  }

  await pool.query(
    `UPDATE otp_requests SET consumed_at = now() WHERE id = $1`,
    [row.id],
  );

  await pool.query(
    `UPDATE users SET email_verified = true WHERE email = $1`,
    [email],
  );

  return { ok: true };
}
