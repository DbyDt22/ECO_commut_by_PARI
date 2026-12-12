import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUndeliverable } from './mailer.js';

// The whole point of this split: a demo address must never reach SMTP (it
// bounces into the sending mailbox), and a real one must never be diverted.

test('the demo and smoke-test domains are undeliverable', () => {
  for (const address of [
    'admin@demo.greenpath',
    'm4-admin-1795970446512@test.greenpath',
    'someone@wallet.test.greenpath',
    'a@example.com',
    'b@example.org',
    'c@test.com',
    'd@my.invalid',
    'e@host.localhost',
    'f@box.local',
    'g@service.test',
  ]) {
    assert.equal(isUndeliverable(address), true, address);
  }
});

test('real addresses are left alone', () => {
  for (const address of [
    'someone@gmail.com',
    'another.person@gmail.com',
    'someone@outlook.com',
    'staff@greenpath.lk',
    'person@exampleco.com', // not example.com
    'person@attest.com', // ends in "test.com" as text, different domain
  ]) {
    assert.equal(isUndeliverable(address), false, address);
  }
});

test('a malformed address counts as undeliverable rather than being sent', () => {
  for (const address of ['', 'no-at-sign', 'trailing@']) {
    assert.equal(isUndeliverable(address), true, JSON.stringify(address));
  }
});

test('the domain match ignores case', () => {
  assert.equal(isUndeliverable('Admin@DEMO.GreenPath'), true);
});
