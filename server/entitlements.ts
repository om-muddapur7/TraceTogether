import type { DatabaseSync } from 'node:sqlite';
import type Stripe from 'stripe';
import { planLimits, type Plan, type RoomUsage, type Tier } from '../src/protocol.ts';

const ranks = ['free', 'pro', 'studio'] as const;
export function entitlementStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_entitlements (
      account TEXT PRIMARY KEY, rank INTEGER NOT NULL CHECK (rank IN (1, 2))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS room_usage (
      room TEXT PRIMARY KEY REFERENCES rooms(id), used INTEGER NOT NULL DEFAULT 0, custom_limit INTEGER
    ) STRICT;
    INSERT OR IGNORE INTO room_usage(room, used)
      SELECT rooms.id, count(messages.id) FROM rooms LEFT JOIN messages ON messages.room = rooms.id AND messages.role = 'user'
      GROUP BY rooms.id;
  `);
  const rank = db.prepare('SELECT rank FROM account_entitlements WHERE account = ?');
  const read = db.prepare('SELECT used, custom_limit FROM room_usage WHERE room = ?');
  const increase = db.prepare(`
    INSERT INTO account_entitlements(account, rank) VALUES (?, ?)
    ON CONFLICT(account) DO UPDATE SET rank = max(rank, excluded.rank)
  `);
  const consume = db.prepare('INSERT INTO room_usage(room, used) VALUES (?, 1) ON CONFLICT(room) DO UPDATE SET used = used + 1');
  const setLimit = db.prepare('INSERT INTO room_usage(room, custom_limit) VALUES (?, ?) ON CONFLICT(room) DO UPDATE SET custom_limit = excluded.custom_limit');
  function tierFor(account: string | null): Tier {
    return account ? ranks[Number(rank.get(account)?.rank ?? 0)] ?? 'free' : 'free';
  }
  return {
    tierFor,
    grant(account: string, plan: Plan) { increase.run(account, ranks.indexOf(plan)); },
    usage(room: string, account: string | null, subscription: Tier = 'free'): RoomUsage {
      const purchased = tierFor(account);
      const tier = ranks.indexOf(subscription) > ranks.indexOf(purchased) ? subscription : purchased;
      const row = read.get(room);
      const ceiling = planLimits[tier];
      return { tier, used: Number(row?.used ?? 0), ceiling, customized: row?.custom_limit != null,
        limit: Math.min(ceiling, Number(row?.custom_limit ?? ceiling)) };
    },
    consume(room: string) { consume.run(room); },
    setLimit(room: string, limit: number | null) { setLimit.run(room, limit); },
  };
}

export function verifiedPurchase(session: Stripe.Checkout.Session, prices: Partial<Record<Plan, string>>): { account: string; plan: Plan } | null {
  const plan = session.metadata?.plan;
  const account = session.client_reference_id;
  if ((plan !== 'pro' && plan !== 'studio') || !account || session.metadata?.application !== 'tracetogether' ||
      session.mode !== 'payment' || session.payment_status !== 'paid' || !prices[plan]) return null;
  const items = session.line_items;
  if (!items || items.has_more || items.data.length !== 1 || items.data[0].price?.id !== prices[plan] ||
      items.data[0].quantity !== 1) return null;
  return { account, plan };
}
