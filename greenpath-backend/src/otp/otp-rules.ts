// Module 4: corporate email verification — the rules for one OTP code,
// kept free of the database and mailer so they can be unit-tested directly.

export const OTP_TTL_SECONDS = 10 * 60; // a code is valid for 10 minutes
export const OTP_RESEND_COOLDOWN_SECONDS = 60; // at most one new code per minute per email
export const OTP_MAX_ATTEMPTS = 5; // wrong guesses allowed per code, then a new code is needed
export const OTP_SEND_TIMEOUT_MS = 10_000; // sign-up must never hang on slow SMTP

/** Seconds until a new code may be requested, given when the last one was issued (0 = allowed now). */
export function cooldownRemainingSeconds(lastIssuedAt: Date | null | undefined, now: Date = new Date()): number {
  if (!lastIssuedAt) return 0;
  const remainingMs = OTP_RESEND_COOLDOWN_SECONDS * 1000 - (now.getTime() - lastIssuedAt.getTime());
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

export type CodeState = {
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
};

export type CodeStatus = 'usable' | 'expired' | 'too_many_attempts' | 'consumed';

/** Whether a stored code can still be checked. Order matters: consumed, then expired, then the attempt cap. */
export function codeStatus(row: CodeState, now: Date = new Date()): CodeStatus {
  if (row.consumed_at) return 'consumed';
  if (now.getTime() >= row.expires_at.getTime()) return 'expired';
  if (row.attempts >= OTP_MAX_ATTEMPTS) return 'too_many_attempts';
  return 'usable';
}

/** A code that can still be verified, so logging in again should not send a fresh one. */
export function isActive(row: CodeState | null | undefined, now: Date = new Date()): boolean {
  return !!row && codeStatus(row, now) === 'usable';
}

export function attemptsRemaining(attemptsUsed: number): number {
  return Math.max(0, OTP_MAX_ATTEMPTS - attemptsUsed);
}

/** Only a well-formed 6-digit code is worth a bcrypt comparison (and an attempt). */
export function isWellFormedCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** The plaintext-code test hook exists only for local testing: both conditions are required. */
export function otpDevHookEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' && env.OTP_DEV_HOOK === '1';
}

/** Rejects after `ms` with an Error whose `code` is 'ETIMEDOUT', so callers treat it like any send failure. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${ms} ms`) as Error & { code?: string };
      error.code = 'ETIMEDOUT';
      reject(error);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
