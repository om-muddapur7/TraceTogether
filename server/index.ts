import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express, { type Request, type Response } from 'express';
import { createClerkClient } from '@clerk/backend';
import Stripe from 'stripe';
import { WebSocket, WebSocketServer } from 'ws';
import { maxPrompt, type Access, type Config, type Message, type Plan, type RoomState, type ServerEvent } from '../src/protocol.ts';
import { authMode, host, modelMode, origin, port, prices } from './config.ts';
import { generate } from './model.ts';

const file = resolve(process.env.DB_PATH || 'data/tracetogether.sqlite');
mkdirSync(dirname(file), { recursive: true });
const db = new DatabaseSync(file);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY, controllerId TEXT NOT NULL, failure TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS participants (
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), name TEXT NOT NULL,
    credentialHash TEXT NOT NULL UNIQUE, account TEXT, UNIQUE(room, account)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS messages (
    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, room TEXT NOT NULL REFERENCES rooms(id),
    role TEXT NOT NULL CHECK(role IN ('user','assistant')), author TEXT, text TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS messages_room_order ON messages(room, sequence);
  CREATE INDEX IF NOT EXISTS participants_room ON participants(room);
`);

type Member = { id: string; room: string; name: string; account: string | null };
type Room = { id: string; controllerId: string; failure: string | null };
type Peer = { socket: WebSocket; member: Member };
const peers = new Map<string, Set<Peer>>();
const active = new Map<string, Message>();
const roomById = db.prepare('SELECT * FROM rooms WHERE id = ?');
const membersByRoom = db.prepare('SELECT id, room, name, account FROM participants WHERE room = ? ORDER BY rowid');
const messagesByRoom = db.prepare('SELECT id, role, author, text FROM messages WHERE room = ? ORDER BY sequence');
const insertMessage = db.prepare('INSERT INTO messages(id, room, role, author, text) VALUES(?, ?, ?, ?, ?)');
const setFailure = db.prepare('UPDATE rooms SET failure = ? WHERE id = ?');
const room = (id: string) => roomById.get(id) as Room | undefined;
const members = (id: string) => membersByRoom.all(id) as Member[];
const messages = (id: string) => messagesByRoom.all(id) as Message[];
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const tokenShape = /^[A-Za-z0-9_-]{43}$/;
function transaction<T>(work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const env = process.env;
const clerk = authMode === 'clerk'
  ? createClerkClient({ secretKey: env.CLERK_SECRET_KEY, publishableKey: env.CLERK_PUBLISHABLE_KEY })
  : null;
const stripe = clerk && env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { timeout: 15_000, maxNetworkRetries: 0 })
  : null;
const config: Config = {
  clerkKey: clerk ? env.CLERK_PUBLISHABLE_KEY! : null,
  demoModel: modelMode === 'demo',
  checkout: { pro: Boolean(stripe && prices.pro), studio: Boolean(stripe && prices.studio) },
};
class Rejection extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function accountFor(token: unknown): Promise<string | null> {
  if (!clerk) return null;
  if (typeof token !== 'string' || !token || token.length > 8192) {
    throw new Rejection(401, 'Sign in to continue.');
  }
  const request = new globalThis.Request(origin, { headers: { Authorization: `Bearer ${token}` } });
  const state = await clerk.authenticateRequest(request, {
    authorizedParties: [origin],
    acceptsToken: 'session_token',
  });
  const auth = state.toAuth();
  if (!state.isAuthenticated || !auth?.userId) throw new Rejection(401, 'Your session expired. Sign in and try again.');
  return auth.userId;
}
function bearer(req: Request) {
  return req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
}

function snapshot(id: string): RoomState {
  const current = room(id)!;
  const partial = active.get(id) ?? null;
  const online = new Set(Array.from(peers.get(id) ?? [], (peer) => peer.member.id));
  return {
    controllerId: current.controllerId,
    participants: members(id).map(({ id, name }) => ({ id, name, online: online.has(id) })),
    messages: messages(id),
    partial,
    failure: partial ? null : current.failure,
  };
}
function send(socket: WebSocket, event: ServerEvent) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 2_000_000) {
    socket.terminate();
    return;
  }
  socket.send(JSON.stringify(event));
}
function broadcast(id: string, event: ServerEvent) {
  for (const peer of peers.get(id) ?? []) send(peer.socket, event);
}
function sync(id: string) {
  if (peers.get(id)?.size) broadcast(id, { type: 'state', state: snapshot(id) });
}
function displayName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 32 || /[\r\n\t]/.test(value)) {
    throw new Rejection(400, 'Enter a display name between 1 and 32 characters.');
  }
  return value.trim();
}
function addMember(id: string, name: string, account: string | null, participantId: string): Access {
  const credential = randomToken();
  db.prepare('INSERT INTO participants(id, room, name, credentialHash, account) VALUES(?, ?, ?, ?, ?)')
    .run(participantId, id, name, hash(credential), account);
  return { room: id, participantId, credential };
}

const app = express();
app.disable('x-powered-by');
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST' && req.get('origin') !== origin) {
    res.status(403).json({ error: 'Request origin is invalid.' });
    return;
  }
  next();
});
app.use('/api', express.json({ limit: '8kb' }));
app.get('/api/config', (_req, res) => { res.json(config); });
app.post('/api/rooms', async (req, res) => {
  const account = await accountFor(bearer(req));
  const name = displayName(req.body?.name);
  const id = randomToken();
  const participantId = randomUUID();
  const access = transaction(() => {
    db.prepare('INSERT INTO rooms(id, controllerId) VALUES(?, ?)').run(id, participantId);
    return addMember(id, name, account, participantId);
  });
  res.status(201).json(access);
});
app.post('/api/rooms/:id/join', async (req, res) => {
  const account = await accountFor(bearer(req));
  const name = displayName(req.body?.name);
  const id = req.params.id;
  if (!tokenShape.test(id) || !room(id)) throw new Rejection(404, 'This invite link is invalid.');
  const access = transaction(() => {
    const existing = members(id);
    if (account && existing.some((member) => member.account === account)) {
      throw new Rejection(409, 'This account already joined. Reopen the room in the original browser or use a second account.');
    }
    if (existing.length >= 2) throw new Rejection(409, 'This room already has two developers.');
    return addMember(id, name, account, randomUUID());
  });
  sync(id);
  res.status(201).json(access);
});
app.post('/api/checkout', async (req, res) => {
  const account = await accountFor(bearer(req));
  const plan = req.body?.plan as Plan;
  if (plan !== 'pro' && plan !== 'studio') throw new Rejection(400, 'Choose a paid plan.');
  const price = prices[plan];
  if (!account || !stripe || !price) throw new Rejection(503, 'Checkout is unavailable in this environment.');
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ price, quantity: 1 }],
    client_reference_id: account,
    metadata: { plan },
    success_url: `${origin}/?plans=success&checkout={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?plans=cancel`,
  });
  if (!session.url) throw new Rejection(502, 'Stripe could not open checkout. Try again.');
  res.json({ url: session.url });
});
app.get('/api/checkout/:id', async (req, res) => {
  const account = await accountFor(bearer(req));
  if (!account || !stripe || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(req.params.id)) {
    throw new Rejection(404, 'Checkout session unavailable.');
  }
  const session = await stripe.checkout.sessions.retrieve(req.params.id);
  if (session.client_reference_id !== account) throw new Rejection(404, 'Checkout session unavailable.');
  res.json({ status: session.payment_status });
});
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Unknown endpoint.' }); });
app.use('/api', (error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  if (error instanceof Rejection) {
    res.status(error.status).json({ error: error.message });
  } else if (error instanceof SyntaxError || (error as { status?: number }).status === 413) {
    res.status(400).json({ error: 'Invalid request body.' });
  } else {
    console.error('API request failed:', error instanceof Error ? error.name : 'Unknown error');
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  }
});

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 96_000 });
server.on('upgrade', (req: IncomingMessage, socket, head) => {
  if (req.url !== '/socket' || req.headers.origin !== origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

async function runGeneration(id: string, partial: Message) {
  try {
    for await (const text of generate(messages(id))) {
      partial.text += text;
      broadcast(id, { type: 'delta', id: partial.id, text });
    }
    if (!partial.text.trim()) throw new Error('Empty reply.');
    transaction(() => {
      insertMessage.run(partial.id, id, partial.role, null, partial.text);
      setFailure.run(null, id);
    });
  } catch (error) {
    console.error('Generation failed:', error instanceof Error ? error.name : 'Unknown error');
    setFailure.run('The assistant response failed. The controller can retry the last prompt.', id);
  } finally {
    active.delete(id);
    sync(id);
  }
}
function handleAction(member: Member, action: Record<string, unknown>) {
  const id = member.room;
  const current = room(id)!;
  if (current.controllerId !== member.id) throw new Rejection(403, 'Only the current controller can do that.');
  if (action.type === 'handoff') {
    const other = members(id).find((item) => item.id !== member.id);
    if (!other) throw new Rejection(409, 'Invite another developer before handing off control.');
    db.prepare('UPDATE rooms SET controllerId = ? WHERE id = ?').run(other.id, id);
    sync(id);
    return;
  }
  if (action.type !== 'prompt' && action.type !== 'retry') throw new Rejection(400, 'Unknown room action.');
  if (active.has(id)) throw new Rejection(409, 'The assistant is already responding.');
  if (action.type === 'retry' && !current.failure) throw new Rejection(409, 'There is no failed response to retry.');
  if (action.type === 'prompt' && current.failure) throw new Rejection(409, 'Retry the failed response before sending another prompt.');
  const prompt = typeof action.text === 'string' ? action.text.trim() : '';
  if (action.type === 'prompt' && (!prompt || prompt.length > maxPrompt)) {
    throw new Rejection(400, `Enter a prompt between 1 and ${maxPrompt.toLocaleString('en-US')} characters.`);
  }
  transaction(() => {
    if (action.type === 'prompt') insertMessage.run(randomUUID(), id, 'user', member.id, prompt);
    setFailure.run('The assistant response was interrupted. The controller can retry the last prompt.', id);
  });
  const partial: Message = { id: randomUUID(), role: 'assistant', author: null, text: '' };
  active.set(id, partial);
  sync(id);
  void runGeneration(id, partial);
}

const alive = new WeakSet<WebSocket>();
const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (!alive.delete(socket)) socket.terminate();
    else socket.ping();
  }
}, 25_000);
heartbeat.unref();
wss.on('connection', (socket) => {
  alive.add(socket);
  socket.on('pong', () => alive.add(socket));
  socket.on('error', () => socket.terminate());
  let peer: Peer | undefined;
  let authenticating = false;
  const authTimeout = setTimeout(() => socket.close(4401), 10_000);
  socket.on('message', async (raw, binary) => {
    try {
      if (binary) throw new Rejection(400, 'Room messages must be JSON.');
      const data = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Rejection(400, 'Invalid message.');
      if (peer) {
        handleAction(peer.member, data);
        return;
      }
      if (authenticating) return;
      authenticating = true;
      if (data.type !== 'connect' || typeof data.room !== 'string' || !tokenShape.test(data.room) ||
          typeof data.credential !== 'string' || !tokenShape.test(data.credential)) {
        throw new Rejection(401, 'This browser has no valid room credential.');
      }
      const account = await accountFor(data.token);
      const member = db.prepare('SELECT id, room, name, account FROM participants WHERE room = ? AND credentialHash = ?')
        .get(data.room, hash(data.credential)) as Member | undefined;
      if (!member || member.account !== account) throw new Rejection(401, 'This browser has no valid room credential.');
      if (socket.readyState !== WebSocket.OPEN) return;
      clearTimeout(authTimeout);
      peer = { socket, member };
      const group = peers.get(member.room) ?? new Set<Peer>();
      group.add(peer);
      peers.set(member.room, group);
      sync(member.room);
    } catch (error) {
      const message = error instanceof Rejection ? error.message
        : error instanceof SyntaxError ? 'Invalid message.' : 'The room could not process that action.';
      send(socket, { type: 'error', message });
      if (!peer) socket.close(4401);
    }
  });
  socket.on('close', () => {
    clearTimeout(authTimeout);
    if (!peer) return;
    const id = peer.member.room;
    const group = peers.get(id)!;
    group.delete(peer);
    if (!group.size) peers.delete(id);
    sync(id);
  });
});

if (process.argv.includes('--static')) {
  app.use(express.static('dist'));
  app.get(['/', '/room/:id'], (_req, res) => { res.sendFile(resolve('dist/index.html')); });
} else {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({ server: { middlewareMode: true, hmr: false }, appType: 'spa' });
  app.use(vite.middlewares);
}
server.listen(port, host, () => console.log(`TraceTogether available at ${origin}`));
