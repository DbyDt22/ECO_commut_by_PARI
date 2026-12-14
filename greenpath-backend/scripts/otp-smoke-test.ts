// Module 4: registration email OTP, end to end against a RUNNING backend.
//
// The code is read from the dev-only hook GET /api/dev/last-otp, so the
// server must run with OTP_DEV_HOOK=1 (never in production). Restart the
// server between modes; the auth limiter is per IP.
//
//   happy (default) — register → code sent → gated route 403 → wrong code →
//     correct code → verified → gated route works; plus resend cooldown,
//     5-attempt lock, expired code (fresh code on login), unknown email.
//       OTP_DEV_HOOK=1 SMTP_HOST= MAIL_REDIRECT_TO=smoke@example.com npm run dev
//       npx tsx scripts/otp-smoke-test.ts
//
//   send-failure — SMTP refuses connections:
//       OTP_DEV_HOOK=1 SMTP_HOST=127.0.0.1 SMTP_PORT=1 MAIL_REDIRECT_TO=smoke@example.com npm run dev
//       OTP_SMOKE_MODE=send-failure npx tsx scripts/otp-smoke-test.ts
//
//   send-timeout — SMTP never answers (10 s cap must hold):
//       OTP_DEV_HOOK=1 SMTP_HOST=10.255.255.1 MAIL_REDIRECT_TO=smoke@example.com npm run dev
//       OTP_SMOKE_MODE=send-timeout npx tsx scripts/otp-smoke-test.ts
//
//   prod-hook-off — server started with NODE_ENV=production OTP_DEV_HOOK=1:
//       the dev hook must not exist.
//       OTP_SMOKE_MODE=prod-hook-off npx tsx scripts/otp-smoke-test.ts
//
// BASE_URL defaults to http://localhost:4000. Accounts use @test.greenpath,
// which the mailer never delivers to a real mailbox. Exit code 1 on failure.
import pg from 'pg';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const MODE = process.env.OTP_SMOKE_MODE ?? 'happy';
const stamp = Date.now();
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let failures = 0;

function check(name: string, condition: boolean, detail = ''): void {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

async function api(method: string, path: string, body?: unknown, token?: string) {
  const startedAt = Date.now();
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, json, ms: Date.now() - startedAt };
}

const emailFor = (label: string) => `otp-${label}-${stamp}@test.greenpath`;
const PASSWORD = 'smoke-test-password-1';

async function register(label: string, role: 'driver' | 'rider' = 'driver') {
  const email = emailFor(label);
  const res = await api('POST', '/api/auth/register', { fullName: `OTP Smoke ${label}`, email, password: PASSWORD, role });
  return { email, ...res };
}

async function lastCode(email: string): Promise<string | undefined> {
  const res = await api('GET', `/api/dev/last-otp?email=${encodeURIComponent(email)}`);
  return res.status === 200 ? (res.json.code as string) : undefined;
}

async function isVerified(email: string): Promise<boolean | undefined> {
  const result = await db.query<{ email_verified: boolean }>('SELECT email_verified FROM users WHERE email = $1', [email]);
  return result.rows[0]?.email_verified;
}

function wrongCodeFor(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

// Lets the next request skip the 60 s resend cooldown without sleeping.
async function backdateLatestCode(email: string, seconds: number) {
  await db.query(
    `UPDATE otp_requests SET created_at = created_at - make_interval(secs => $2)
     WHERE id = (SELECT id FROM otp_requests WHERE email = $1 ORDER BY created_at DESC LIMIT 1)`,
    [email, seconds],
  );
}

async function happy() {
  // 1. Register: account created unverified, token returned, code emailed at once.
  const a = await register('happy');
  check('register returns 201', a.status === 201, `status ${a.status}`);
  check('register returns a login token', typeof a.json.token === 'string');
  check('register reports the code as sent', a.json.otp?.sent === true, JSON.stringify(a.json.otp));
  check('expiry is 10 minutes and resend cooldown 60 s', a.json.otp?.expiresInSeconds === 600 && a.json.otp?.resendInSeconds === 60);
  check('register (including the email send) finishes within 10 s', a.ms < 10_000, `${a.ms} ms`);
  check('new account starts unverified', (await isVerified(a.email)) === false);
  const code = await lastCode(a.email);
  check('a 6-digit code was issued (dev hook)', !!code && /^\d{6}$/.test(code), code ? 'received' : 'missing');
  const token: string = a.json.token;

  // 2. The verification gate holds before verifying; SOS-style routes are not affected.
  const gated = await api('POST', '/api/vehicles', { plate: `OTP-${stamp % 100000}`, capacity: 4 }, token);
  check('gated route is refused before verifying (403 email_not_verified)', gated.status === 403 && gated.json.code === 'email_not_verified', `status ${gated.status}`);

  // 3. Resend cooldown.
  const resend = await api('POST', '/api/auth/otp/request', { email: a.email });
  check('immediate resend is refused with otp_cooldown', resend.status === 429 && resend.json.code === 'otp_cooldown', `status ${resend.status}`);
  check('cooldown reports seconds remaining (≤ 60)', resend.json.retryAfterSeconds > 0 && resend.json.retryAfterSeconds <= 60, String(resend.json.retryAfterSeconds));

  // 4. Login while unverified goes to verification and reuses the still-valid code.
  const login = await api('POST', '/api/auth/login', { email: a.email, password: PASSWORD });
  check('unverified login is flagged verificationRequired', login.status === 200 && login.json.verificationRequired === true);
  check('unverified login keeps the still-valid code (no new email)', login.json.otp?.sent === false && login.json.otp?.expiresInSeconds > 0, JSON.stringify(login.json.otp));
  check('the code did not change', (await lastCode(a.email)) === code);

  // 5. Wrong code, then the right one.
  const wrong = await api('POST', '/api/auth/otp/verify', { email: a.email, code: wrongCodeFor(code!) });
  check('wrong code is rejected with wrong_code and 4 attempts left', wrong.status === 400 && wrong.json.code === 'wrong_code' && wrong.json.attemptsRemaining === 4, JSON.stringify(wrong.json));
  const right = await api('POST', '/api/auth/otp/verify', { email: a.email, code });
  check('correct code verifies', right.status === 200, `status ${right.status}`);
  check('verify does not return a login token', right.json.token === undefined);
  check('account is now verified in the database', (await isVerified(a.email)) === true);
  const reuse = await api('POST', '/api/auth/otp/verify', { email: a.email, code });
  check('a used code cannot be used again', reuse.status === 400 && reuse.json.code === 'no_code', JSON.stringify(reuse.json));

  const vehicle = await api('POST', '/api/vehicles', { plate: `OTP-${stamp % 100000}`, capacity: 4 }, token);
  check('gated route works after verifying (same token)', vehicle.status === 201 || vehicle.status === 200, `status ${vehicle.status}`);
  const relogin = await api('POST', '/api/auth/login', { email: a.email, password: PASSWORD });
  check('verified login goes straight in (no verificationRequired)', relogin.status === 200 && !relogin.json.verificationRequired && relogin.json.user?.emailVerified === true);

  // 6. Five wrong guesses lock the code; a new code is needed.
  const b = await register('locked', 'rider');
  const bCode = (await lastCode(b.email))!;
  let lastWrong: Awaited<ReturnType<typeof api>> | undefined;
  for (let i = 0; i < 5; i += 1) {
    lastWrong = await api('POST', '/api/auth/otp/verify', { email: b.email, code: wrongCodeFor(bCode) });
  }
  check('5th wrong guess locks the code (too_many_attempts)', lastWrong?.json.code === 'too_many_attempts' && lastWrong?.json.attemptsRemaining === 0, JSON.stringify(lastWrong?.json));
  const afterLock = await api('POST', '/api/auth/otp/verify', { email: b.email, code: bCode });
  check('even the correct code is refused once locked', afterLock.status === 400 && afterLock.json.code === 'too_many_attempts');
  check('locked account is still unverified', (await isVerified(b.email)) === false);
  const lockedLogin = await api('POST', '/api/auth/login', { email: b.email, password: PASSWORD });
  const bNew = await lastCode(b.email);
  check('login after a lock emails a fresh code', lockedLogin.json.otp?.sent === true && !!bNew && bNew !== bCode, JSON.stringify(lockedLogin.json.otp));
  const bOk = await api('POST', '/api/auth/otp/verify', { email: b.email, code: bNew });
  check('the fresh code verifies', bOk.status === 200 && (await isVerified(b.email)) === true);

  // 7. Expired code: rejected; login sends a fresh one.
  const c = await register('expired', 'rider');
  const cCode = (await lastCode(c.email))!;
  await db.query(
    `UPDATE otp_requests SET expires_at = now() - interval '1 second'
     WHERE id = (SELECT id FROM otp_requests WHERE email = $1 ORDER BY created_at DESC LIMIT 1)`,
    [c.email],
  );
  const expired = await api('POST', '/api/auth/otp/verify', { email: c.email, code: cCode });
  check('expired code is rejected with expired', expired.status === 400 && expired.json.code === 'expired', JSON.stringify(expired.json));
  const cLogin = await api('POST', '/api/auth/login', { email: c.email, password: PASSWORD });
  const cNew = await lastCode(c.email);
  check('login with an expired code emails a fresh one (cooldown not in the way)', cLogin.json.verificationRequired === true && cLogin.json.otp?.sent === true && cNew !== cCode);
  check('the fresh code verifies', (await api('POST', '/api/auth/otp/verify', { email: c.email, code: cNew })).status === 200);

  // 8. Resend after the cooldown issues a new code; the old one stops working.
  const d = await register('resend', 'rider');
  const dOld = (await lastCode(d.email))!;
  await backdateLatestCode(d.email, 61);
  const dResend = await api('POST', '/api/auth/otp/request', { email: d.email });
  const dNew = await lastCode(d.email);
  check('resend after 60 s sends a new code with fresh timers', dResend.status === 200 && dResend.json.expiresInSeconds === 600 && dResend.json.resendInSeconds === 60 && dNew !== dOld);
  const dOldTry = await api('POST', '/api/auth/otp/verify', { email: d.email, code: dOld });
  check('the replaced code no longer verifies', dOldTry.status === 400, JSON.stringify(dOldTry.json));

  // 9. Unknown email: same answer, no account enumeration.
  const unknown = await api('POST', '/api/auth/otp/request', { email: emailFor('nobody') });
  check('unknown email gets the same 200 answer', unknown.status === 200 && unknown.json.message?.startsWith('If that email is registered'));
}

async function sendFailure(expectTimeout: boolean) {
  const a = await register(expectTimeout ? 'timeout' : 'smtpdown');
  check('register still returns 201 when the email fails', a.status === 201, `status ${a.status}`);
  check('register reports email_send_failed', a.json.otp?.sent === false && a.json.otp?.code === 'email_send_failed', JSON.stringify(a.json.otp));
  check('register returns a token anyway', typeof a.json.token === 'string');
  if (expectTimeout) {
    check('register gives up after the 10 s cap (never hangs)', a.ms >= 9_000 && a.ms < 13_000, `${a.ms} ms`);
  } else {
    check('register answers quickly when SMTP refuses', a.ms < 10_000, `${a.ms} ms`);
  }
  check('the account is kept (unverified)', (await isVerified(a.email)) === false);
  check('no usable code was stored', (await lastCode(a.email)) === undefined);

  const resend = await api('POST', '/api/auth/otp/request', { email: a.email });
  check('resend reports email_send_failed (502), not a cooldown', resend.status === 502 && resend.json.code === 'email_send_failed', `status ${resend.status}`);

  const login = await api('POST', '/api/auth/login', { email: a.email, password: PASSWORD });
  check('login still works and asks for verification', login.status === 200 && login.json.verificationRequired === true);
  check('login reports email_send_failed', login.json.otp?.code === 'email_send_failed', JSON.stringify(login.json.otp));
  const rows = await db.query('SELECT count(*)::int AS n FROM otp_requests WHERE email = $1', [a.email]);
  check('failed sends leave no code rows behind', rows.rows[0].n === 0, `rows ${rows.rows[0].n}`);
}

async function prodHookOff() {
  const a = await register('prod');
  check('register works in production mode', a.status === 201, `status ${a.status}`);
  const hook = await api('GET', `/api/dev/last-otp?email=${encodeURIComponent(a.email)}`);
  check('dev hook route does not exist in production (404)', hook.status === 404, `status ${hook.status}`);
  check('hook 404 is the generic not-found, not a "no code" answer', hook.json.message !== 'No code recorded for that email.');
}

async function main() {
  console.log(`OTP smoke test (${MODE}) against ${BASE}\n`);
  if (MODE === 'happy') await happy();
  else if (MODE === 'send-failure') await sendFailure(false);
  else if (MODE === 'send-timeout') await sendFailure(true);
  else if (MODE === 'prod-hook-off') await prodHookOff();
  else throw new Error(`Unknown OTP_SMOKE_MODE: ${MODE}`);

  await db.query(`DELETE FROM users WHERE email LIKE $1`, [`otp-%-${stamp}@test.greenpath`]).catch(() => undefined);
  await db.end();
  console.log(failures === 0 ? '\nAll OTP checks passed.' : `\n${failures} OTP check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end().catch(() => undefined);
  process.exit(1);
});
