import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { ChatGPTModel, ChatGPTStatus } from '../src/protocol.ts';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const permission = 'chatgpt.tokens.use.direct';
const dynamicClient = 'dynamic_agent_client';
const lifetime = 5 * 60_000;
const unusableRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused']);
const token = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const jwks = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuer));
const usableToken = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
type Seat = { id: string; room: string };
type Registration = { clientId: string; subject: string };
type Attempt = { state: string; seat: Seat; verifier: string; nonce: string; expires: number; clientId?: string };
type Credentials = { access: string; refresh: string; expires: number };
type Session = Credentials & { clientId: string; models: ChatGPTModel[]; refreshing?: Promise<void> };
type TokenReply = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string; error?: string };

export class ChatGPTFailure extends Error {}

async function verifyIdentity(idToken: string, clientId: string, nonce: string) {
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'nonce'],
  });
  if (payload.nonce !== nonce || !payload.sub) throw new ChatGPTFailure('OpenAI could not verify this sign-in. Try connecting again.');
  return payload.sub;
}

function readCredentials(body: TokenReply, previous?: Credentials): Credentials {
  if ((body.scope !== undefined || !previous) &&
      !(typeof body.scope === 'string' && body.scope.split(/\s+/).includes(permission))) {
    throw new ChatGPTFailure('ChatGPT plan usage was not authorized. Approve plan usage in ChatGPT and connect again.');
  }
  const refresh = body.refresh_token ?? previous?.refresh;
  if (!usableToken(body.access_token) || !usableToken(refresh) ||
      typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in) || body.expires_in <= 0) {
    throw new ChatGPTFailure('OpenAI returned an incomplete authorization. Connect again.');
  }
  return { access: body.access_token, refresh, expires: Date.now() + body.expires_in * 1000 };
}

export function chatgptAccounts(db: DatabaseSync, port: number, notify: (seat: Seat, status: ChatGPTStatus) => void,
  request = fetch, verify = verifyIdentity) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chatgpt_host (slot INTEGER PRIMARY KEY CHECK(slot = 1), id TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS chatgpt_registrations (
      seat TEXT PRIMARY KEY, room TEXT NOT NULL, clientId TEXT NOT NULL, subject TEXT NOT NULL,
      UNIQUE(room, subject)
    ) STRICT;
  `);
  db.prepare('INSERT OR IGNORE INTO chatgpt_host VALUES (1, ?)').run(`urn:uuid:${randomUUID()}`);
  const hostId = db.prepare('SELECT id FROM chatgpt_host WHERE slot = 1').get()!.id as string;
  const registration = db.prepare('SELECT clientId, subject FROM chatgpt_registrations WHERE seat = ?');
  const otherAccount = db.prepare('SELECT 1 FROM chatgpt_registrations WHERE room = ? AND subject = ? AND seat <> ?');
  const save = db.prepare(`INSERT INTO chatgpt_registrations VALUES (?, ?, ?, ?)
    ON CONFLICT(seat) DO UPDATE SET clientId = excluded.clientId, subject = excluded.subject`);
  const sessions = new Map<string, Session>();
  const signInErrors = new Map<string, string>();
  const attempts = new Map<string, Attempt>();
  const processing = new Map<string, Attempt>();
  const provisionalClients = new Map<string, string>();
  const callback = `http://127.0.0.1:${port}/auth/callback`;
  const status = (seat: Seat): ChatGPTStatus => ({ models: sessions.get(seat.id)?.models ?? [], error: signInErrors.get(seat.id) });

  async function post(path: string, fields: Record<string, string>) {
    return request(`${issuer}/api/accounts/oauth/${path}`, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
  }

  async function revoke(clientId: string, refresh: string) {
    try {
      return (await post('revoke', { client_id: clientId, token: refresh, token_type_hint: 'refresh_token' })).ok;
    } catch { return false; }
  }

  function start(seat: Seat) {
    if (sessions.has(seat.id)) throw new ChatGPTFailure('Disconnect your ChatGPT plan before reconnecting.');
    signInErrors.delete(seat.id);
    for (const [state, attempt] of attempts) if (attempt.expires <= Date.now() || attempt.seat.id === seat.id) attempts.delete(state);
    processing.delete(seat.id);
    const registered = registration.get(seat.id) as Registration | undefined;
    const clientId = registered?.clientId ?? provisionalClients.get(seat.id);
    const attempt = { seat, state: token(), verifier: token(), nonce: token(), expires: Date.now() + lifetime, clientId };
    attempts.set(attempt.state, attempt);
    const url = new URL('/api/accounts/authorize', issuer);
    url.search = new URLSearchParams({
      client_id: clientId ?? dynamicClient, ext_agent_host_id: hostId,
      ...(clientId ? {} : { agent_name_hint: 'TraceTogether' }), response_type: 'code', redirect_uri: callback,
      scope: `openid profile email offline_access resource.invoke ${permission}`, resource,
      state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: digest(attempt.verifier),
    }).toString();
    return url.href;
  }

  async function complete(query: URLSearchParams) {
    const state = query.get('state') ?? '';
    const attempt = attempts.get(state);
    if (!attempt || query.getAll('state').length !== 1) return null;
    attempts.delete(state);
    const { seat } = attempt;
    processing.set(seat.id, attempt);
    let granted: Credentials | undefined;
    let clientId: string | undefined;
    try {
      if (Date.now() >= attempt.expires) throw new ChatGPTFailure('This sign-in link expired. Start again from your room.');
      if (query.has('error')) throw new ChatGPTFailure('ChatGPT authorization did not complete. You can try again from your room.');
      const returnedClient = query.get('client_id');
      clientId = attempt.clientId ?? returnedClient ?? '';
      const code = query.get('code');
      if (!code || query.getAll('code').length !== 1 || query.getAll('client_id').length > 1 ||
          !/^[a-zA-Z0-9_-]{1,200}$/.test(clientId) || clientId === dynamicClient ||
          (returnedClient !== null && returnedClient !== clientId)) throw new ChatGPTFailure('OpenAI returned an incomplete sign-in. Start again.');
      const reply = await post('token', { grant_type: 'authorization_code', client_id: clientId, code,
        code_verifier: attempt.verifier, redirect_uri: callback, resource });
      const body = await reply.json() as TokenReply;
      if (!reply.ok) {
        if (body.error === 'invalid_grant' && processing.get(seat.id) === attempt) provisionalClients.set(seat.id, clientId);
        throw new ChatGPTFailure('OpenAI could not exchange the sign-in code. Start again from your room.');
      }
      if (!usableToken(body.id_token)) throw new ChatGPTFailure('OpenAI did not return a verifiable account. Connect again.');
      const subject = digest(await verify(body.id_token, clientId, attempt.nonce));
      granted = readCredentials(body);
      const existing = registration.get(seat.id) as Registration | undefined;
      if (existing && existing.subject !== subject) throw new ChatGPTFailure('Use the ChatGPT account previously connected to this seat.');
      if (otherAccount.get(seat.room, subject, seat.id)) throw new ChatGPTFailure('This account is already connected to the other seat. Choose your own ChatGPT account.');
      const catalog = await request(`${resource}/models`, { headers: { Authorization: `Bearer ${granted.access}` },
        redirect: 'error', signal: AbortSignal.timeout(12_000) });
      if (!catalog.ok) throw new ChatGPTFailure('ChatGPT could not load models for this account. Check plan access and connect again.');
      const data = await catalog.json() as { models?: { slug?: string; display_name?: string; visibility?: string }[] };
      const models = Array.isArray(data.models) ? data.models.flatMap(item =>
        item?.visibility === 'list' && typeof item.slug === 'string' && /^[\w.-]{1,120}$/.test(item.slug) &&
        typeof item.display_name === 'string' && item.display_name.trim()
          ? [{ id: item.slug, name: item.display_name.trim().slice(0, 80) }] : []) : [];
      if (!models.length) throw new ChatGPTFailure('OpenAI returned no available models for this ChatGPT account.');
      if (processing.get(seat.id) !== attempt) return seat.room;
      if (otherAccount.get(seat.room, subject, seat.id)) throw new ChatGPTFailure('This account is already connected to the other seat. Choose your own ChatGPT account.');
      save.run(seat.id, seat.room, clientId, subject);
      provisionalClients.delete(seat.id);
      sessions.set(seat.id, { clientId, models, ...granted });
      granted = undefined;
      notify(seat, status(seat));
    } catch (error) {
      if (processing.get(seat.id) === attempt) {
        signInErrors.set(seat.id, error instanceof ChatGPTFailure ? error.message : 'ChatGPT sign-in could not be verified. Try connecting again.');
        notify(seat, status(seat));
      }
    } finally {
      if (processing.get(seat.id) === attempt) processing.delete(seat.id);
      if (granted && clientId) void revoke(clientId, granted.refresh);
    }
    return seat.room;
  }

  async function disconnect(seat: Seat) {
    for (const [state, attempt] of attempts) if (attempt.seat.id === seat.id) attempts.delete(state);
    processing.delete(seat.id);
    provisionalClients.delete(seat.id);
    signInErrors.delete(seat.id);
    const session = sessions.get(seat.id);
    sessions.delete(seat.id);
    notify(seat, status(seat));
    if (!session) return;
    await session.refreshing?.catch(() => undefined);
    if (!await revoke(session.clientId, session.refresh) && !sessions.has(seat.id)) notify(seat, {
      ...status(seat), error: 'Disconnected locally. You can also revoke access in ChatGPT settings.',
    });
  }

  function inference(seat: Seat, model: string) {
    const session = sessions.get(seat.id);
    if (!session?.models.some(item => item.id === model)) return undefined;
    return async () => {
      const disconnected = () => new ChatGPTFailure('Connect your own ChatGPT account and retry with current settings.');
      if (sessions.get(seat.id) !== session) throw disconnected();
      if (Date.now() >= session.expires - 30_000) {
        session.refreshing ??= (async () => {
          const reply = await post('token', { grant_type: 'refresh_token', client_id: session.clientId,
            refresh_token: session.refresh, resource });
          const body = await reply.json() as TokenReply;
          if (!reply.ok) {
            if (unusableRefresh.has(body.error ?? '') || reply.status === 401 || reply.status === 403) throw disconnected();
            throw new Error('Refresh failed');
          }
          Object.assign(session, readCredentials(body, session));
        })().finally(() => { session.refreshing = undefined; });
        try { await session.refreshing; }
        catch (error) {
          if (!(error instanceof ChatGPTFailure)) throw new ChatGPTFailure('ChatGPT could not refresh your connection. Try again shortly.');
          if (sessions.get(seat.id) === session) {
            sessions.delete(seat.id);
            notify(seat, { ...status(seat), error: error.message });
          }
          throw error;
        }
      }
      if (sessions.get(seat.id) !== session) throw disconnected();
      return session.access;
    };
  }

  return { status, start, complete, disconnect, inference };
}
