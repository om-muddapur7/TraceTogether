import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type Stripe from 'stripe';
import { entitlementStore, verifiedPurchase } from '../server/entitlements.ts';

test('paid upgrades increase the room ceiling and count existing use', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE rooms(id TEXT PRIMARY KEY); CREATE TABLE messages(id TEXT PRIMARY KEY, room TEXT, role TEXT); INSERT INTO rooms VALUES ('room'); INSERT INTO messages VALUES ('old', 'room', 'user');");
    const store = entitlementStore(db);
    const usage = () => store.usage('room', 'account');
    assert.deepEqual(usage(), { tier: 'free', used: 1, limit: 30, ceiling: 30, customized: false });
    store.consume('room');
    store.setLimit('room', 10);
    store.grant('account', 'pro');
    assert.deepEqual(usage(), { tier: 'pro', used: 2, limit: 10, ceiling: 150, customized: true });
    store.setLimit('room', null);
    store.grant('account', 'studio');
    store.grant('account', 'pro');
    assert.deepEqual(usage(), { tier: 'studio', used: 2, limit: 500, ceiling: 500, customized: false });
  } finally { db.close(); }
});

test('Clerk plan changes adjust the ceiling while retaining usage and previous purchases', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE rooms(id TEXT PRIMARY KEY); CREATE TABLE messages(id TEXT PRIMARY KEY, room TEXT, role TEXT); INSERT INTO rooms VALUES ('room');");
    const store = entitlementStore(db);
    store.grant('owner', 'pro');
    store.consume('room');
    store.setLimit('room', 250);
    assert.deepEqual(store.usage('room', 'owner', 'studio'),
      { tier: 'studio', used: 1, ceiling: 500, limit: 250, customized: true });
    assert.deepEqual(store.usage('room', 'owner', 'free'),
      { tier: 'pro', used: 1, ceiling: 150, limit: 150, customized: true });
  } finally { db.close(); }
});

test('a Checkout receipt grants only the verified plan and price', () => {
  const prices = { pro: 'pro_price', studio: 'studio_price' };
  const data = {
    payment_status: 'paid', mode: 'payment', client_reference_id: 'account',
    metadata: { plan: 'studio', application: 'tracetogether' },
    line_items: { has_more: false, data: [{ quantity: 1, price: { id: prices.studio } }] },
  };
  const check = (overrides: Record<string, unknown> = {}) =>
    verifiedPurchase({ ...data, ...overrides } as unknown as Stripe.Checkout.Session, prices);
  assert.deepEqual(check(), { account: 'account', plan: 'studio' });
  assert.equal(check({ payment_status: 'unpaid' }), null);
  assert.equal(check({ metadata: { plan: 'pro', application: 'tracetogether' } }), null);
  assert.equal(check({ metadata: { plan: 'studio', application: 'another app' } }), null);
});
