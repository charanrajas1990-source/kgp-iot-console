import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PasswordSeal } from '../../apps/api/src/http/seal.ts';
import { sealContext } from '../../packages/shared/src/seal.ts';
import { sealBody, sealText } from '../src/seal.ts';

const random = (n: number) => new Uint8Array(randomBytes(n));
test('the server opens what the app seals', () => {
  for (let i = 0; i < 50; i++) {
    const server = new PasswordSeal(randomBytes(32));
    const ctx = sealContext('POST', '/api/auth/login', `n${i}`, '2026-12-27T00:00:00.000Z');
    const text = `pä₹ss ${i} ${randomBytes(i).toString('hex')}`;
    const body = sealBody(random, server, ctx, { email: 'a@b.c', password: text, deep: { newPassword: 'x1' } }) as { email: string; password: string; deep: { newPassword: string } };
    assert.equal(body.email, 'a@b.c');
    assert.ok(!JSON.stringify(body).includes(text));
    server.openBody(body, ctx, true);
    assert.equal(body.password, text);
    assert.equal(body.deep.newPassword, 'x1');
  }
});
test('a sealed password opens only in the request it was made for', () => {
  const server = new PasswordSeal(randomBytes(32));
  const s = sealText(random, server, sealContext('POST', '/api/a', 'n', 't'), 'secret');
  assert.throws(() => server.open(s, sealContext('POST', '/api/b', 'n', 't')));
  assert.throws(() => new PasswordSeal(randomBytes(32)).open(s, sealContext('POST', '/api/a', 'n', 't')));
});
