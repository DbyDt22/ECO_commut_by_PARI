import { test } from 'node:test';
import assert from 'node:assert/strict';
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

const T0 = new Date('2026-12-12T08:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const code = (over: Partial<{ expires_at: Date; attempts: number; consumed_at: Date | null }> = {}) => ({
  expires_at: at(OTP_TTL_SECONDS),
  attempts: 0,
  consumed_at: null,
  ...over,
});

test('timers match the spec: 10 min expiry, 60 s resend cooldown, 5 attempts, 10 s send cap', () => {
  assert.equal(OTP_TTL_SECONDS, 600);
  assert.equal(OTP_RESEND_COOLDOWN_SECONDS, 60);
  assert.equal(OTP_MAX_ATTEMPTS, 5);
  assert.equal(OTP_SEND_TIMEOUT_MS, 10_000);
});

// ---- expiry ----------------------------------------------------------------
test('expiry: a code is usable until just before 10 minutes, expired at exactly 10 minutes', () => {
  assert.equal(codeStatus(code(), at(0)), 'usable');
  assert.equal(codeStatus(code(), at(OTP_TTL_SECONDS - 1)), 'usable');
  assert.equal(codeStatus(code(), at(OTP_TTL_SECONDS)), 'expired');
  assert.equal(codeStatus(code(), at(OTP_TTL_SECONDS + 3600)), 'expired');
});

test('expiry wins over the attempt cap, and a consumed code is never reusable', () => {
  assert.equal(codeStatus(code({ attempts: OTP_MAX_ATTEMPTS }), at(OTP_TTL_SECONDS)), 'expired');
  assert.equal(codeStatus(code({ consumed_at: at(5) }), at(10)), 'consumed');
  assert.equal(codeStatus(code({ consumed_at: at(5) }), at(OTP_TTL_SECONDS + 1)), 'consumed');
});

test('isActive: only a usable code counts as active (login reuses it instead of sending a new one)', () => {
  assert.equal(isActive(code(), at(30)), true);
  assert.equal(isActive(code(), at(OTP_TTL_SECONDS)), false);
  assert.equal(isActive(code({ attempts: OTP_MAX_ATTEMPTS }), at(30)), false);
  assert.equal(isActive(code({ consumed_at: at(1) }), at(30)), false);
  assert.equal(isActive(undefined, at(30)), false);
});

// ---- attempt cap -------------------------------------------------------------
test('attempt cap: 4 wrong guesses still usable, the 5th locks the code', () => {
  assert.equal(codeStatus(code({ attempts: 4 }), at(10)), 'usable');
  assert.equal(codeStatus(code({ attempts: 5 }), at(10)), 'too_many_attempts');
  assert.equal(codeStatus(code({ attempts: 9 }), at(10)), 'too_many_attempts');
});

test('attemptsRemaining counts down to zero and never goes negative', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(attemptsRemaining), [5, 4, 3, 2, 1, 0, 0]);
});

// ---- cooldown ----------------------------------------------------------------
test('cooldown: no previous code means a new one may be sent immediately', () => {
  assert.equal(cooldownRemainingSeconds(null, at(0)), 0);
  assert.equal(cooldownRemainingSeconds(undefined, at(0)), 0);
});

test('cooldown: 60 s after the last code, rounded up, then 0', () => {
  assert.equal(cooldownRemainingSeconds(at(0), at(0)), 60);
  assert.equal(cooldownRemainingSeconds(at(0), at(0.2)), 60);
  assert.equal(cooldownRemainingSeconds(at(0), at(1)), 59);
  assert.equal(cooldownRemainingSeconds(at(0), at(59.5)), 1);
  assert.equal(cooldownRemainingSeconds(at(0), at(60)), 0);
  assert.equal(cooldownRemainingSeconds(at(0), at(3600)), 0);
});

// ---- wrong code ----------------------------------------------------------------
test('wrong code: anything other than exactly six digits is rejected before any comparison', () => {
  for (const ok of ['000000', '123456', '999999']) assert.equal(isWellFormedCode(ok), true, ok);
  for (const bad of ['', '12345', '1234567', '12345a', ' 123456', '12 456', '１２３４５６']) {
    assert.equal(isWellFormedCode(bad), false, JSON.stringify(bad));
  }
});

// ---- send timeout + dev hook ----------------------------------------------------
test('withTimeout rejects a slow send with ETIMEDOUT, and passes a fast one through', async () => {
  const slow = new Promise((resolve) => setTimeout(resolve, 200));
  await assert.rejects(withTimeout(slow, 20, 'send'), (error: Error & { code?: string }) => error.code === 'ETIMEDOUT');
  assert.equal(await withTimeout(Promise.resolve('sent'), 50), 'sent');
  await assert.rejects(withTimeout(Promise.reject(new Error('smtp down')), 50), /smtp down/);
});

test('the dev code hook needs BOTH a non-production NODE_ENV and OTP_DEV_HOOK=1', () => {
  assert.equal(otpDevHookEnabled({ NODE_ENV: 'development', OTP_DEV_HOOK: '1' }), true);
  assert.equal(otpDevHookEnabled({ OTP_DEV_HOOK: '1' }), true);
  assert.equal(otpDevHookEnabled({ NODE_ENV: 'production', OTP_DEV_HOOK: '1' }), false);
  assert.equal(otpDevHookEnabled({ NODE_ENV: 'development' }), false);
  assert.equal(otpDevHookEnabled({ NODE_ENV: 'development', OTP_DEV_HOOK: 'true' }), false);
  assert.equal(otpDevHookEnabled({}), false);
});
