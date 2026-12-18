'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLimits, slowDown } = require('../server/cbs-limits');

const origin = { atlasId: 1, ip: '192.0.2.1', session: 'sample' };
const signup = { ...origin, joining: true };
const tip = { ...origin, tips: 1 };

test('classmates on shared Wi-Fi can sign up together and slots refill gradually', () => {
  let ms = 0;
  const allow = createLimits(() => ms);
  for (let i = 0; i < 15; i++) assert.ok(allow({ ...signup, session: String(i) }));
  assert.equal(allow(signup), false);
  assert.equal(allow({ ...signup, ip: '::ffff:192.0.2.1' }), false);
  assert.ok(allow({ ...signup, ip: '192.0.2.2' }));
  assert.ok(allow({ ...signup, atlasId: 2 }));
  assert.ok(allow(tip));
  ms = 9999;
  assert.equal(allow(signup), false);
  ms = 10000;
  assert.ok(allow(signup));
  assert.equal(allow(signup), false);
  ms += 180000;
  for (let i = 0; i < 15; i++) assert.ok(allow(signup));
});

test('a tip burst is limited per author, separately from new signups', () => {
  let ms = 0;
  const allow = createLimits(() => ms);
  for (let i = 0; i < 8; i++) assert.ok(allow(tip));
  assert.equal(allow({ ...tip, ip: '192.0.2.2' }), false);
  assert.ok(allow({ ...tip, session: 'other' }));
  assert.ok(allow(signup));
  ms = 5000;
  assert.ok(allow(tip));
  assert.equal(allow(tip), false);
});

test('a shared tip limit spans authors and equivalent IPv6 networks', () => {
  let ms = 0;
  const allow = createLimits(() => ms);
  for (let i = 0; i < 5; i++) {
    assert.ok(allow({ ...tip, tips: 8, ip: '2001:db8::' + i, session: String(i) }));
  }
  const visitor = { ...tip, ip: '2001:0db8:0000:0000:0000:0000:0000:ffff' };
  assert.equal(allow(visitor), false);
  assert.ok(allow({ ...visitor, ip: '2001:db8:0:1::1', session: 'other' }));
  ms = 1500;
  assert.ok(allow(visitor));
  assert.equal(allow(visitor), false);
});

test('a rejected batch charges neither signups nor tips', () => {
  const allow = createLimits(() => 0);
  assert.ok(allow({ ...tip, tips: 8 }));
  for (let i = 0; i < 30; i++) assert.equal(allow({ ...signup, tips: 1 }), false);
  for (let i = 0; i < 15; i++) assert.ok(allow(signup));
  assert.equal(allow({ ...signup, session: 'other', tips: 8 }), false);
  assert.ok(allow({ ...tip, session: 'other', tips: 8 }));
});

test('temporary limits give a retry time and keep the message out of caches', () => {
  const headers = {};
  const response = {
    set(key, value) { headers[key] = value; },
    status(value) { this.code = value; return this; },
    json(body) { this.body = body; },
  };
  slowDown(response);
  assert.equal(response.code, 429);
  assert.equal(headers['Retry-After'], '60');
  assert.match(headers['Cache-Control'], /no-store/);
  assert.match(response.body.error, /minute/i);
});
