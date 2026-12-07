import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium, type Page } from 'playwright';
import { WebSocket } from 'ws';
import type { Access, ServerEvent } from '../src/protocol.ts';

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

async function waitFor(check: () => boolean | Promise<boolean>, description: string) {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    assert(Date.now() < deadline, `Timed out waiting for ${description}`);
    await delay(50);
  }
}

async function stop(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}

function observe(page: Page) {
  const events: ServerEvent[] = [];
  page.on('websocket', socket => {
    if (!socket.url().endsWith('/socket')) return;
    socket.on('framereceived', ({ payload }) => events.push(JSON.parse(payload.toString()) as ServerEvent));
  });
  return events;
}

async function connectRaw(origin: string, access: Access) {
  const socket = new WebSocket(origin.replace('http', 'ws') + '/socket', { origin });
  const events: ServerEvent[] = [];
  socket.on('message', raw => events.push(JSON.parse(raw.toString()) as ServerEvent));
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'connect', room: access.room, credential: access.credential }));
  await waitFor(() => events.some(event => event.type === 'state'), 'a raw socket snapshot');
  return { socket, events };
}

test('two isolated Chromium profiles complete the shared debugging demo', { timeout: 90_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tracetogether-'));
  const dbPath = join(directory, 'rooms.sqlite');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  let logs = '';
  async function boot() {
    child = spawn(process.execPath, ['server/index.ts'], {
      env: {
        ...process.env, AUTH_MODE: 'demo', MODEL_MODE: 'demo',
        HOST: '127.0.0.1', APP_ORIGIN: origin, PORT: String(port), DB_PATH: dbPath, DEMO_CHUNK_MS: '65',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', chunk => { logs += chunk.toString(); });
    child.stderr?.on('data', chunk => { logs += chunk.toString(); });
    await waitFor(async () => {
      assert(child?.exitCode === null, logs);
      return fetch(origin + '/api/config').then(response => response.ok, () => false);
    }, 'TraceTogether startup');
  }
  t.after(async () => { await stop(child); await rm(directory, { force: true, recursive: true }); });
  await boot();

  const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const executablePath = process.env.BROWSER_EXECUTABLE || (existsSync(localChrome) ? localChrome : undefined);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const profileA = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const profileB = await browser.newContext();
  const a = await profileA.newPage();
  const b = await profileB.newPage();
  const framesA = observe(a);
  const framesB = observe(b);
  const assistants = (page: Page) => page.locator('[data-message="assistant"]:not([data-streaming])');
  const partial = (page: Page) => page.locator('[data-streaming="true"] .message-text');
  const prompt = (page: Page) => page.getByRole('textbox', { name: 'Debugging prompt' });
  const accessFrom = (page: Page) => page.evaluate(() =>
    JSON.parse(localStorage.getItem(`tracetogether:demo:${location.pathname.split('/').at(-1)}`)!) as Access);

  await a.goto(origin);
  await a.getByLabel('Display name').fill('Alex');
  await a.getByRole('button', { name: 'Create room' }).click();
  await a.getByRole('heading', { name: 'Debugging room' }).waitFor();
  await a.getByRole('button', { name: 'Copy invite' }).click();
  await a.getByRole('button', { name: 'Invite copied' }).waitFor();
  const invite = await a.evaluate(() => navigator.clipboard.readText());
  assert.equal(invite, a.url());
  await b.goto(invite);
  await b.getByLabel('Display name').fill('Blair');
  await b.getByRole('button', { name: 'Join room' }).click();
  await b.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  await waitFor(() => prompt(a).isEnabled(), 'the creator prompt box');
  assert(await prompt(b).isDisabled());
  assert.match(await prompt(b).getAttribute('placeholder') ?? '', /Alex has control/);
  const third = await fetch(`${invite.replace('/room/', '/api/rooms/')}/join`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Third' }),
  });
  assert.equal(third.status, 409);
  t.diagnostic('Create, clipboard invite, join from an isolated profile, and third-participant rejection passed.');

  const rawB = await connectRaw(origin, await accessFrom(b));
  const rawA = await connectRaw(origin, await accessFrom(a));
  t.after(() => { rawA.socket.terminate(); rawB.socket.terminate(); });
  rawB.socket.send(JSON.stringify({ type: 'prompt', text: 'Unauthorized prompt' }));
  rawB.socket.send(JSON.stringify({ type: 'handoff' }));
  await waitFor(() => rawB.events.filter(event => event.type === 'error' && /Only the current controller/.test(event.message)).length === 2,
    'server rejection of a non-controller prompt and handoff');
  assert.equal(await a.locator('[data-message="user"]').count(), 0);

  await a.getByRole('button', { name: 'Try a sample trace' }).click();
  await prompt(a).fill((await prompt(a).inputValue()) + '\n<img src=x onerror=alert(1)>');
  await a.getByRole('button', { name: 'Send prompt' }).click();
  await waitFor(() => framesA.some(event => event.type === 'delta') && framesB.some(event => event.type === 'delta'),
    'live stream deltas on both browser profiles');
  assert.equal(await a.locator('[data-message="user"] img').count(), 0);
  assert.match(await a.locator('[data-message="user"]').innerText(), /<img src=x/);
  rawA.socket.send(JSON.stringify({ type: 'prompt', text: 'Concurrent prompt' }));
  await waitFor(() => rawA.events.some(event => event.type === 'error' && /already responding/.test(event.message)),
    'server rejection of a second generation');
  const bFrameIndex = framesB.length;
  await b.reload();
  await partial(b).waitFor();
  assert(framesB.slice(bFrameIndex).some(event => event.type === 'state' && Boolean(event.state.partial?.text)),
    'reload snapshot includes the text already streamed');
  await assistants(a).waitFor();
  await assistants(b).waitFor();
  assert.equal(await a.locator('[data-message="user"]').count(), 1);
  assert.equal(await assistants(a).count(), 1);
  assert.deepEqual(await assistants(a).allTextContents(), await assistants(b).allTextContents());
  const deltaIds = new Set([...framesA, ...framesB].flatMap(event => event.type === 'delta' ? [event.id] : []));
  assert.equal(deltaIds.size, 1);
  t.diagnostic('Server authorization, concurrency, one shared response, refresh during streaming, and safe text rendering passed.');

  await a.getByRole('button', { name: 'Hand off control' }).click();
  await waitFor(async () => await prompt(a).isDisabled() && await prompt(b).isEnabled(), 'control handoff on both browsers');
  await prompt(b).fill('How should I test that fix?');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await waitFor(async () => await assistants(a).count() === 2 && await assistants(b).count() === 2,
    'the shared follow-up');
  assert.match(await assistants(b).last().innerText(), /same undefined-list error/);
  await Promise.all([a.reload(), b.reload()]);
  await waitFor(async () => await prompt(b).isEnabled() && await assistants(a).count() === 2 && await assistants(b).count() === 2,
    'transcript and control after both refresh');
  assert(await prompt(a).isDisabled());
  assert.deepEqual(await assistants(a).allTextContents(), await assistants(b).allTextContents());
  t.diagnostic('Control handoff, context-aware follow-up, and refreshing both profiles passed.');

  await prompt(b).fill('Can you recap the test cases?');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await partial(a).waitFor();
  await stop(child);
  await boot();
  await a.getByRole('alert').filter({ hasText: 'interrupted' }).waitFor();
  await b.getByRole('alert').filter({ hasText: 'interrupted' }).waitFor();
  assert.equal(await a.getByRole('button', { name: 'Retry response' }).count(), 0);
  await b.getByRole('button', { name: 'Retry response' }).click();
  await waitFor(async () => await assistants(a).count() === 3 && await assistants(b).count() === 3, 'shared retry completion');
  assert.equal(await b.locator('[data-message="user"]').count(), 3);
  assert.deepEqual(await assistants(a).allTextContents(), await assistants(b).allTextContents());
  t.diagnostic('SQLite restart recovery, shared interruption, and retry without a duplicate user message passed.');
});
