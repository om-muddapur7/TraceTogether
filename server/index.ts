import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express, { type Request, type Response } from 'express';
import { createClerkClient } from '@clerk/backend';
import Stripe from 'stripe';
import { WebSocket, WebSocketServer } from 'ws';
import { maxPrompt, type Access, type ChatGPTStatus, type Config, type InviteRoster, type Message, type Plan, type RoomState, type ServerEvent } from '../src/protocol.ts';
import { authMode, defaultProvider, host, models, origin, port, prices } from './config.ts';
import { generate, modelFailureMessage } from './model.ts';
import { extractEdits, projectStore, WorkspaceError, type PromptContext } from './workspace.ts';
import { entitlementStore, verifiedPurchase } from './entitlements.ts';
import { chatgptAccounts, ChatGPTFailure } from './chatgpt.ts';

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
const messages = (id: string): Message[] => (messagesByRoom.all(id) as Pick<Message, 'id' | 'role' | 'author' | 'text'>[]).map(message => ({
  ...message,
  ...(message.role === 'assistant' ? projects.readMeta(message.id) : { agent: projects.readContext(message.id)?.agent }),
}));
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
const projects = projectStore(db, transaction);
const entitlements = entitlementStore(db);
const ownerAccount = (id: string) => members(id)[0]?.account ?? null;
const billingTiers = new Map<string, { tier: 'free' | 'pro' | 'studio'; expires: number }>();
const billingRequests = new Map<string, Promise<void>>();
function roomUsage(id: string) {
  const account = ownerAccount(id);
  const entry = account ? billingTiers.get(account) : undefined;
  return entitlements.usage(id, account, entry?.tier);
}
const fallbackAgent = { provider: defaultProvider, mode: 'debug', files: [] } as const;
const defaultContext = (): PromptContext => ({ agent: { ...fallbackAgent, files: [] }, files: [] });

const env = process.env;
const clerk = authMode === 'clerk'
  ? createClerkClient({ secretKey: env.CLERK_SECRET_KEY, publishableKey: env.CLERK_PUBLISHABLE_KEY })
  : null;
const clerkBilling = clerk && env.CLERK_BILLING_ENABLED !== 'false' ? clerk.billing : null;
const stripe = clerk && !clerkBilling && env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { timeout: 15_000, maxNetworkRetries: 0 })
  : null;
const loopback = new URL(origin);
const chatgpt = env.CHATGPT_PLAN_ENABLED !== 'false' && !stripe && !clerkBilling && host === '127.0.0.1' &&
  loopback.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(loopback.hostname) &&
  Number(loopback.port || 80) === port ? chatgptAccounts(db, port, (seat, status: ChatGPTStatus) => {
    for (const peer of peers.get(seat.room) ?? []) {
      if (peer.member.id === seat.id) send(peer.socket, { type: 'chatgpt-status', status });
    }
  }) : null;
const config: Config = {
  clerkKey: clerk ? env.CLERK_PUBLISHABLE_KEY! : null,
  demoModel: defaultProvider === 'demo',
  defaultProvider,
  models,
  chatgptPlan: Boolean(chatgpt),
  clerkBilling: Boolean(clerkBilling),
  checkout: { pro: Boolean(stripe && prices.pro), studio: Boolean(stripe && prices.studio) },
};
class Rejection extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function refreshRoomBilling(id: string, reload = false) {
  const account = ownerAccount(id);
  if (!account || !clerkBilling || (!reload && (billingTiers.get(account)?.expires ?? 0) > Date.now())) return;
  const pending = billingRequests.get(account);
  if (pending) return pending;
  const refresh = clerkBilling.getUserBillingSubscription(account).then(subscription => {
    const now = Date.now();
    const current = subscription.subscriptionItems.filter(item =>
      item.status === 'active' || (item.status === 'canceled' && (item.periodEnd ?? 0) > now));
    const tier = current.some(item => item.plan?.slug === 'studio') ? 'studio'
      : current.some(item => item.plan?.slug === 'pro') ? 'pro' : 'free';
    billingTiers.set(account, { tier, expires: now + 15_000 });
  }).catch((error: unknown) => {
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404) {
      billingTiers.set(account, { tier: 'free', expires: Date.now() + 15_000 });
      return;
    }
    throw new Rejection(503, 'Could not verify the room owner’s plan. Try again shortly.');
  }).finally(() => { billingRequests.delete(account); });
  billingRequests.set(account, refresh);
  return refresh;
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

function participants(id: string) {
  const online = new Set(Array.from(peers.get(id) ?? [], (peer) => peer.member.id));
  return members(id).map(({ id, name }) => ({ id, name, online: online.has(id) }));
}
function invitedRoom(id: string) {
  const found = tokenShape.test(id) && room(id);
  if (!found) throw new Rejection(404, 'This invite link is invalid.');
  return found;
}
function snapshot(id: string): RoomState {
  const current = room(id)!;
  const partial = active.get(id) ?? null;
  return {
    controllerId: current.controllerId,
    participants: participants(id),
    messages: messages(id),
    partial,
    failure: partial ? null : current.failure,
    project: projects.snapshot(id),
    usage: roomUsage(id),
  };
}
function send(socket: WebSocket, event: ServerEvent) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 12_000_000) {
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
app.get('/auth/callback', async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' });
  if (!chatgpt || req.get('host') !== new URL(`http://127.0.0.1:${port}`).host) {
    res.status(404).type('text').send('ChatGPT plan sign-in is unavailable at this address.');
    return;
  }
  const returningRoom = await chatgpt.complete(new URL(req.originalUrl, origin).searchParams);
  if (returningRoom === null) {
    res.status(400).type('text').send('This ChatGPT sign-in link is invalid or was already used. Return to TraceTogether and start again.');
    return;
  }
  res.redirect(303, new URL(`/room/${encodeURIComponent(returningRoom)}`, origin).href);
});
async function fulfillCheckout(sessionId: string, expectedAccount?: string) {
  const session = await stripe!.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
  if (expectedAccount && session.client_reference_id !== expectedAccount) throw new Rejection(404, 'Checkout session unavailable.');
  const purchase = verifiedPurchase(session, prices);
  if (purchase) {
    entitlements.grant(purchase.account, purchase.plan);
    for (const id of peers.keys()) if (members(id)[0]?.account === purchase.account) sync(id);
  }
  return { status: session.payment_status, tier: entitlements.tierFor(session.client_reference_id) };
}
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  const signature = req.get('stripe-signature');
  if (!stripe || !secret) throw new Rejection(404, 'Stripe webhooks are unavailable.');
  let event: Stripe.Event;
  try {
    if (!signature || !Buffer.isBuffer(req.body)) throw new Error('Signature or body missing.');
    event = stripe.webhooks.constructEvent(req.body, signature, secret);
  } catch {
    throw new Rejection(400, 'Invalid Stripe webhook signature.');
  }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    await fulfillCheckout(event.data.object.id);
  }
  res.sendStatus(200);
});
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
app.get('/api/rooms/:id/invite', async (req, res) => {
  await accountFor(bearer(req));
  const current = invitedRoom(req.params.id);
  const roster = participants(current.id);
  const preview: InviteRoster = {
    participants: roster.map(({ id, name, online }) => ({ name, online, controller: id === current.controllerId })),
    full: roster.length >= 2,
  };
  res.json(preview);
});
app.post('/api/rooms/:id/join', async (req, res) => {
  const account = await accountFor(bearer(req));
  const name = displayName(req.body?.name);
  const id = req.params.id;
  invitedRoom(id);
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
  const existingTier = entitlements.tierFor(account);
  if (existingTier === 'studio' || existingTier === plan) throw new Rejection(409, 'Your account already has this plan or a higher plan.');
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ price, quantity: 1 }],
    client_reference_id: account,
    metadata: { plan, application: 'tracetogether' },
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
  res.json(await fulfillCheckout(req.params.id, account));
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
const wss = new WebSocketServer({ noServer: true, maxPayload: 8_000_000 });
server.on('upgrade', (req: IncomingMessage, socket, head) => {
  if (req.url !== '/socket' || req.headers.origin !== origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

async function runGeneration(id: string, promptId: string, partial: Message, context: PromptContext, chatgptAccess?: () => Promise<string>) {
  try {
    for await (const text of generate(messages(id), context, chatgptAccess)) {
      partial.text += text;
      if (partial.text.length > 160_000) throw new Error('Response exceeds room limit.');
      broadcast(id, { type: 'delta', id: partial.id, text });
    }
    if (!partial.text.trim()) throw new Error('Empty reply.');
    const { text, edits } = extractEdits(partial.text, context.files, context.target);
    transaction(() => {
      insertMessage.run(partial.id, id, partial.role, null, text);
      projects.writeMeta(partial.id, context.agent, edits);
      projects.releaseContextFiles(promptId);
      setFailure.run(null, id);
    });
  } catch (error) {
    const message = modelFailureMessage(context.agent.provider, error);
    console.error('Generation failed:', message);
    setFailure.run(message, id);
  } finally {
    active.delete(id);
    sync(id);
  }
}
function handleAction(member: Member, action: Record<string, unknown>, socket: WebSocket) {
  const id = member.room;
  const current = room(id)!;
  if (action.type === 'chatgpt-connect' || action.type === 'chatgpt-disconnect') {
    if (!chatgpt) throw new Rejection(403, 'ChatGPT plan sign-in is unavailable on this server.');
    if (action.type === 'chatgpt-connect') send(socket, { type: 'chatgpt-link', url: chatgpt.start(member) });
    else void chatgpt.disconnect(member);
    return;
  }
  if (action.type === 'history') {
    const versions = projects.history(id, action.path);
    send(socket, { type: 'history', path: versions[0].path, versions });
    return;
  }
  if (current.controllerId !== member.id) throw new Rejection(403, 'Only the current controller can do that.');
  if (action.type === 'set-limit') {
    const limit = action.limit;
    const { ceiling } = roomUsage(id);
    if (limit !== null && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > ceiling)) {
      throw new Rejection(400, `Choose a room limit between 1 and ${ceiling}.`);
    }
    entitlements.setLimit(id, limit);
    sync(id);
    return;
  }
  if (action.type === 'handoff') {
    const other = members(id).find((item) => item.id !== member.id);
    if (!other) throw new Rejection(409, 'Invite another developer before handing off control.');
    db.prepare('UPDATE rooms SET controllerId = ? WHERE id = ?').run(other.id, id);
    sync(id);
    return;
  }
  if (action.type === 'project' || action.type === 'import' || action.type === 'save' || action.type === 'apply' || action.type === 'restore') {
    switch (action.type) {
      case 'project': projects.rename(id, action.name); break;
      case 'import': projects.import(id, action.files); break;
      case 'save': projects.save(id, action, action.version); break;
      case 'restore': projects.restore(id, action.path, action.version, action.currentVersion); break;
      case 'apply': {
        const message = messages(id).find(item => item.role === 'assistant' && item.id === action.messageId);
        const edit = typeof action.index === 'number' ? message?.edits?.[action.index] : undefined;
        if (!edit) throw new WorkspaceError('This proposed edit is unavailable.');
        projects.save(id, edit, edit.version);
        break;
      }
    }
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
  const previous = action.type === 'retry' ? messages(id).at(-1) : undefined;
  const previousContext = previous ? projects.readContext(previous.id) : undefined;
  if (previousContext?.agent.provider === 'chatgpt' && action.agent === undefined && previousContext.agent.planParticipantId !== member.id) {
    throw new WorkspaceError('Choose a model and retry with your current settings after the handoff.');
  }
  const seatModels = [...models, ...(chatgpt?.status(member).models ?? []).map(item => ({
    id: 'chatgpt' as const, name: item.name, model: item.id, available: true,
  }))];
  const context = previous && action.agent === undefined ? previousContext ?? defaultContext()
    : projects.context(id, action.agent, defaultContext().agent, seatModels, previous?.text ?? prompt, previousContext?.target?.path);
  const provider = context.agent.provider;
  const configured = seatModels.find(item => item.id === provider && item.available &&
    (provider !== 'chatgpt' || item.model === context.agent.modelId));
  if (!configured || (context.model && context.model !== configured.model)) {
    throw new WorkspaceError('The original model is unavailable. Choose a model and retry with the current settings.');
  }
  const chatgptAccess = provider === 'chatgpt' ? chatgpt?.inference(member, configured.model) : undefined;
  if (provider === 'chatgpt') {
    if (!chatgptAccess) throw new WorkspaceError('Connect your ChatGPT account and choose one of its models.');
    context.agent.planParticipantId = member.id;
  }
  context.model = provider === 'demo' ? undefined : configured.model;
  const promptId = previous?.id ?? randomUUID();
  transaction(() => {
    const usage = roomUsage(id);
    if (usage.used >= usage.limit) throw new Rejection(429, 'This room has reached its AI request limit. The controller can review the room limit.');
    entitlements.consume(id);
    if (action.type === 'prompt') {
      insertMessage.run(promptId, id, 'user', member.id, prompt);
    }
    projects.writeContext(promptId, context);
    setFailure.run('The assistant response was interrupted. The controller can retry the last prompt.', id);
  });
  const partial: Message = { id: randomUUID(), role: 'assistant', author: null, text: '', agent: context.agent };
  active.set(id, partial);
  sync(id);
  void runGeneration(id, promptId, partial, context, chatgptAccess);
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
        if (clerkBilling && (data.type === 'prompt' || data.type === 'retry' || data.type === 'set-limit')) {
          if (room(peer.member.room)?.controllerId !== peer.member.id) {
            throw new Rejection(403, 'Only the current controller can do that.');
          }
          const previousTier = roomUsage(peer.member.room).tier;
          await refreshRoomBilling(peer.member.room);
          if (socket.readyState !== WebSocket.OPEN) return;
          if (previousTier !== roomUsage(peer.member.room).tier) sync(peer.member.room);
        }
        handleAction(peer.member, data, socket);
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
      if (chatgpt) send(socket, { type: 'chatgpt-status', status: chatgpt.status(member) });
      if (clerkBilling) {
        await refreshRoomBilling(member.room, true);
        if (socket.readyState === WebSocket.OPEN) sync(member.room);
      }
    } catch (error) {
      const message = error instanceof Rejection || error instanceof WorkspaceError || error instanceof ChatGPTFailure ? error.message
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
  app.get(['/', '/room/:id', '/invite/:id'], (_req, res) => { res.sendFile(resolve('dist/index.html')); });
} else {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: {
      include: [
        'codemirror', '@codemirror/state', '@codemirror/view', '@codemirror/language', '@lezer/highlight',
        '@codemirror/lang-javascript', '@codemirror/lang-json', '@codemirror/lang-css',
        '@codemirror/lang-html', '@codemirror/lang-python',
      ],
    },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}
server.listen(port, host, () => console.log(`TraceTogether available at ${origin}`));
