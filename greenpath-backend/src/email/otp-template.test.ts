import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOtpEmail } from './otp-template.js';
import { mayLogOtpCodes } from './mailer.js';

const now = new Date('2026-12-12T08:00:00Z'); // 13:30 in Colombo (UTC+5:30)

test('verification email has GreenPath branding, the code, the 10-minute expiry and its clock time, and an ignore line', () => {
  const email = buildOtpEmail({ code: '482913', purpose: 'verify', ttlMinutes: 10, now, timeZone: 'Asia/Colombo' });

  assert.match(email.subject, /482913 is your GreenPath verification code/);
  for (const body of [email.text, email.html]) {
    assert.match(body, /GreenPath|Green<span[^>]*>Path/);
    assert.match(body, /expires in 10 minutes \(at 13:40/);
    assert.match(body, /If this wasn(?:'|&#39;)t you, you can safely ignore this email/);
  }
  assert.match(email.text, /4 8 2 9 1 3/);
  assert.match(email.html, />482913</);
});

test('password reset email keeps its own wording and 5-minute timer', () => {
  const email = buildOtpEmail({ code: '000111', purpose: 'reset', ttlMinutes: 5, now, timeZone: 'Asia/Colombo' });
  assert.match(email.subject, /password reset code/);
  assert.match(email.text, /expires in 5 minutes \(at 13:35/);
  assert.match(email.text, /didn't ask to reset your password/);
});

test('the demo-redirect banner is escaped in HTML and shown in text', () => {
  const email = buildOtpEmail({ code: '123456', purpose: 'verify', ttlMinutes: 10, now, bannerLine: 'redirected <a@b.test>' });
  assert.match(email.text, /^redirected <a@b\.test>/);
  assert.match(email.html, /redirected &lt;a@b\.test&gt;/);
  assert.doesNotMatch(email.html, /<a@b\.test>/);
});

test('OTP codes may be logged in development but never in production', () => {
  assert.equal(mayLogOtpCodes({ NODE_ENV: 'development' }), true);
  assert.equal(mayLogOtpCodes({}), true);
  assert.equal(mayLogOtpCodes({ NODE_ENV: 'production' }), false);
});
