import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createProviderServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { WebSocket } from 'ws';
import { strFromU8, unzipSync } from 'fflate';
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

test('separate ChatGPT authorizations route shared prompts to the controller’s plan', { timeout: 85_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tracetogether-chatgpt-'));
  const providerLog = join(directory, 'requests.jsonl');
  await writeFile(providerLog, '');
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const child = spawn(process.execPath, ['--import', './tests/mock-chatgpt.ts', 'server/index.ts'], {
    env: { ...process.env, AUTH_MODE: 'demo', MODEL_MODE: 'demo', HOST: '127.0.0.1', APP_ORIGIN: origin,
      PORT: String(port), DB_PATH: join(directory, 'rooms.sqlite'), TEST_CHATGPT_LOG: providerLog,
      CHATGPT_PLAN_ENABLED: 'true', DEMO_CHUNK_MS: '1', OPENAI_API_KEY: '', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stderr?.on('data', chunk => { logs += chunk.toString(); });
  t.after(async () => { await stop(child); await rm(directory, { force: true, recursive: true }); });
  await waitFor(async () => {
    assert(child.exitCode === null, logs);
    return fetch(origin + '/api/config').then(response => response.ok, () => false);
  }, 'local ChatGPT preview startup');
  const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || (existsSync(localChrome) ? localChrome : undefined) });
  t.after(() => browser.close());
  const profileA = await browser.newContext();
  const profileB = await browser.newContext();
  const a = await profileA.newPage();
  const b = await profileB.newPage();
  const framesA = observe(a);
  const framesB = observe(b);
  const prompt = (page: Page) => page.getByRole('textbox', { name: 'Debugging prompt' });
  const model = (page: Page) => page.getByLabel('Model', { exact: true });
  const responses = (page: Page) => page.locator('[data-message="assistant"]:not([data-streaming])');
  const records = async () => (await readFile(providerLog, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

  await a.goto(origin);
  const nav = a.getByRole('banner');
  await nav.getByRole('link', { name: 'Plans', exact: true }).click();
  await a.waitForURL('**/#plans');
  assert.equal(await nav.evaluate(element => getComputedStyle(element).position), 'sticky');
  assert.equal(await nav.evaluate(element => getComputedStyle(element).borderRadius), '999px');
  assert((await nav.boundingBox())!.y >= 0);
  await nav.getByRole('link', { name: 'Home', exact: true }).click();
  await nav.getByRole('button', { name: 'Connect AI' }).click();
  const homeAI = a.getByRole('dialog', { name: 'Connect AI' });
  await homeAI.getByRole('heading', { name: 'Gemini' }).waitFor();
  await homeAI.getByRole('heading', { name: 'Claude' }).waitFor();
  assert.equal(await homeAI.getByRole('link', { name: 'Open Google AI Studio' }).getAttribute('href'), 'https://aistudio.google.com/apikey');
  assert.equal(await homeAI.getByRole('link', { name: 'Open Claude Console' }).getAttribute('href'), 'https://platform.claude.com/settings/keys');
  await homeAI.getByRole('link', { name: 'Open a room to connect' }).click();
  await homeAI.waitFor({ state: 'detached' });
  await a.getByLabel('Display name').fill('Alex');
  await a.getByRole('button', { name: 'Create room' }).click();
  await a.waitForURL('**/room/*');
  await b.goto(a.url().replace('/room/', '/invite/'));
  await b.getByLabel('Display name').fill('Blair');
  await b.getByRole('button', { name: 'Join room' }).click();
  await b.waitForURL('**/room/*');

  async function connect(page: Page, profile: BrowserContext, account: string, client: string) {
    const providerUrl = 'https://auth.openai.com/api/accounts/authorize?*';
    const roomUrl = page.url();
    let callback = '';
    await profile.route(providerUrl, async route => {
      const authorization = new URL(route.request().url()).searchParams;
      const target = new URL(authorization.get('redirect_uri')!);
      assert.equal(target.href, `http://127.0.0.1:${port}/auth/callback`);
      assert.equal(authorization.get('agent_name_hint'), 'TraceTogether');
      assert.equal(authorization.get('client_id'), 'dynamic_agent_client');
      assert.equal(authorization.get('code_challenge_method'), 'S256');
      assert.match(authorization.get('ext_agent_host_id') ?? '', /^urn:uuid:/);
      assert.match(authorization.get('scope') ?? '', /chatgpt.tokens.use.direct/);
      const code = Buffer.from(JSON.stringify({ account, nonce: authorization.get('nonce'),
        challenge: authorization.get('code_challenge') })).toString('base64url');
      target.search = new URLSearchParams({ state: authorization.get('state')!, code, client_id: client,
        return_to: 'https://example.invalid' }).toString();
      callback = target.href;
      await route.fulfill({ status: 302, headers: { Location: callback } });
    });
    await page.getByRole('button', { name: 'Connect AI' }).click();
    const response = page.waitForResponse(reply => Boolean(callback) && reply.url() === callback);
    const returned = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame() && frame.url() === roomUrl });
    await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
    const redirect = await response;
    assert.equal(redirect.status(), 303);
    assert.equal(redirect.headers().location, roomUrl);
    await returned;
    await page.getByRole('heading', { name: 'Debugging room' }).waitFor();
    assert.equal(profile.pages().length, 1, 'authorization returns in the original tab');
    assert.equal((await fetch(callback)).status, 400, 'OAuth state can only be used once');
    await profile.unroute(providerUrl);
  }

  await prompt(a).fill('Explain this stack trace.');
  await connect(a, profileA, 'A', 'oaiapp_A');
  await a.getByRole('button', { name: 'Got it' }).click();
  assert.equal(await prompt(a).inputValue(), 'Explain this stack trace.');
  await a.getByText('Your ChatGPT plan is connected').waitFor();
  assert.equal(await b.getByText('Your ChatGPT plan is connected').count(), 0);
  await connect(b, profileB, 'denied', 'oaiapp_denied');
  await b.getByRole('alert').filter({ hasText: 'ChatGPT plan usage was not authorized' }).waitFor();
  await connect(b, profileB, 'A', 'oaiapp_duplicate');
  await b.getByRole('alert').filter({ hasText: 'already connected to the other seat' }).waitFor();
  await connect(b, profileB, 'B', 'oaiapp_B');
  await b.getByRole('button', { name: 'Got it' }).click();
  await b.getByText('Your ChatGPT plan is connected').waitFor();
  assert.deepEqual(await model(a).locator('optgroup option').evaluateAll(options => options.map(item => (item as HTMLOptionElement).value)), ['chatgpt:gpt-A']);
  assert.deepEqual(await model(b).locator('optgroup option').evaluateAll(options => options.map(item => (item as HTMLOptionElement).value)), ['chatgpt:gpt-B']);

  const accessB = await b.evaluate(() => JSON.parse(sessionStorage.getItem(`tracetogether:seat:demo:${location.pathname.split('/').at(-1)}`)!) as Access);
  const raw = await connectRaw(origin, accessB);
  try {
    raw.socket.send(JSON.stringify({ type: 'prompt', text: 'Rejected', agent: { provider: 'chatgpt', modelId: 'gpt-B', mode: 'debug', files: [] } }));
    await waitFor(() => raw.events.some(event => event.type === 'error' && event.message.includes('current controller')), 'unauthorized prompt rejection');
  } finally { raw.socket.close(); }
  assert.equal((await records()).filter(record => record.type === 'prompt').length, 0);

  await model(a).selectOption('chatgpt:gpt-A');
  await prompt(a).fill('Explain this stack trace.');
  await a.getByRole('button', { name: 'Send prompt' }).click();
  await b.locator('[data-streaming=true]').getByText('Shared answer from A.').waitFor();
  const reconnectOffset = framesB.length;
  await b.reload();
  await waitFor(() => framesB.slice(reconnectOffset).some(event => event.type === 'state' && event.state.partial?.text.includes('Shared answer from A.')), 'reconnected partial snapshot');
  await responses(b).getByText('Alex’s plan').waitFor();
  await a.getByRole('button', { name: 'Hand off control' }).click();
  await model(b).selectOption('chatgpt:gpt-B');
  await prompt(b).fill('Can you explain the earlier answer?');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await responses(a).getByText('Blair’s plan').waitFor();
  await responses(b).getByText('Blair’s plan').waitFor();
  const prompts = (await records()).filter(record => record.type === 'prompt');
  assert.deepEqual(prompts.map(record => record.account), ['A', 'B']);
  assert.equal(prompts[1].input.find((entry: { role: string }) => entry.role === 'assistant')?.content, 'Shared answer from A.');
  assert(!(JSON.stringify([framesA, framesB]).includes('rotated-A') || JSON.stringify([framesA, framesB]).includes('access-B')));
  await prompt(b).fill('Exercise plan limit.');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  for (const page of [a, b]) await page.getByRole('alert').filter({ hasText: 'reached its app usage limit' }).waitFor();
  assert.equal(await responses(b).count(), 2, 'a partial reply that fails is not persisted or replaced automatically');
  await model(b).selectOption('demo');
  await b.getByRole('button', { name: 'Retry with current settings' }).click();
  await waitFor(async () => await responses(a).count() === 3, 'shared demo retry');
  assert.equal((await records()).filter(record => record.type === 'prompt').length, 3, 'retry with Demo makes no ChatGPT request');
  await a.getByRole('button', { name: 'Connect AI' }).click();
  await a.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await a.getByRole('button', { name: 'Continue with ChatGPT' }).waitFor();
  await waitFor(async () => (await records()).some(record => record.type === 'revoke' && record.token === 'rotated-A'), 'revocation of rotated refresh token');
  await b.getByText('Your ChatGPT plan is connected').waitFor();
});

test('two isolated Chromium profiles complete the shared debugging demo', { timeout: 150_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tracetogether-'));
  const dbPath = join(directory, 'rooms.sqlite');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const testKey = 'local-test-key';
  const providerPrompts: string[] = [];
  const provider = createProviderServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${testKey}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/responses') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const input = JSON.parse(Buffer.concat(chunks).toString()).input.at(-1).content as string;
      providerPrompts.push(input);
      if (input.startsWith('Reject broad test context.') && input.includes('All saved workspace files')) {
        res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"Mock context limit"}}');
        return;
      }
      if (input.startsWith('Check provider outage.')) {
        res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"message":"Mock provider outage"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const delta = input.startsWith('Generate a file with a greet function.')
        ? 'Here is the function.\n\n```js\nexport const greet = () => "hello";\n```'
        : 'Server-configured model response.';
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`);
      res.end('event: response.completed\ndata: {"type":"response.completed"}\n\n');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => provider.close(() => resolve())));
  const providerAddress = provider.address();
  assert(providerAddress && typeof providerAddress !== 'string');
  const providerBase = `http://127.0.0.1:${providerAddress.port}/v1`;
  let child: ChildProcess | undefined;
  let logs = '';
  async function boot() {
    child = spawn(process.execPath, ['server/index.ts'], {
      env: {
        ...process.env, AUTH_MODE: 'demo', MODEL_MODE: 'demo',
        HOST: '127.0.0.1', APP_ORIGIN: origin, PORT: String(port), DB_PATH: dbPath, DEMO_CHUNK_MS: '65',
        OPENAI_API_KEY: testKey, OPENAI_MODEL: 'local-test-model', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '',
        OPENAI_BASE_URL: providerBase,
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
  const profileA = await browser.newContext({ colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] });
  const profileB = await browser.newContext();
  const a = await profileA.newPage();
  const b = await profileB.newPage();
  for (const [name, page] of [['A', a], ['B', b]] as const) {
    page.on('pageerror', error => t.diagnostic(`Browser ${name}: ${error.message}`));
    page.on('response', response => {
      if (response.status() >= 500) t.diagnostic(`Browser ${name}: HTTP ${response.status()} at ${response.url()}`);
    });
  }
  const framesA = observe(a);
  const framesB = observe(b);
  const assistants = (page: Page) => page.locator('[data-message="assistant"]:not([data-streaming])');
  const partial = (page: Page) => page.locator('[data-streaming="true"] .message-text');
  const prompt = (page: Page) => page.getByRole('textbox', { name: 'Debugging prompt' });
  const accessFrom = (page: Page) => page.evaluate(() => {
    const room = location.pathname.split('/').at(-1);
    return JSON.parse(sessionStorage.getItem(`tracetogether:seat:demo:${room}`)
      ?? localStorage.getItem(`tracetogether:demo:${room}`)!) as Access;
  });

  await a.goto(origin);
  await a.getByLabel('Display name').fill('Alex');
  await a.getByRole('button', { name: 'Create room' }).click();
  await a.getByRole('heading', { name: 'Debugging room' }).waitFor();
  await a.getByRole('button', { name: 'Copy invite' }).click();
  await a.getByRole('button', { name: 'Invite copied' }).waitFor();
  const invite = await a.evaluate(() => navigator.clipboard.readText());
  const roomUrl = a.url();
  assert.equal(invite, roomUrl.replace('/room/', '/invite/'));
  await b.goto(invite);
  await b.getByRole('button', { name: 'Join room' }).waitFor();
  const waitingRoster = b.getByRole('region', { name: 'Room participants' });
  const hostBeforeJoin = waitingRoster.getByRole('listitem').filter({ hasText: 'Alex' });
  await hostBeforeJoin.getByText('Online', { exact: true }).waitFor();
  await hostBeforeJoin.getByText('Control', { exact: true }).waitFor();
  await waitingRoster.getByText('One seat is available.').waitFor();
  assert.equal(await b.getByLabel('Display name').inputValue(), '');
  const joinEndpoint = `${roomUrl.replace('/room/', '/api/rooms/')}/join`;
  const missingName = await fetch(joinEndpoint, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: '   ' }),
  });
  assert.equal(missingName.status, 400);
  await b.goto(origin);
  await b.getByRole('button', { name: 'I have an invite link' }).click();
  assert.equal(await b.getByLabel('Invite link').count(), 0);
  await b.getByLabel('Display name').fill('Blair');
  await b.getByRole('button', { name: 'Continue' }).click();
  await b.getByLabel('Invite link').fill(roomUrl);
  await b.getByRole('button', { name: 'Open link' }).click();
  await b.getByRole('button', { name: 'Join room' }).waitFor();
  assert.equal(await b.getByLabel('Display name').inputValue(), 'Blair');
  await b.getByRole('button', { name: 'Join room' }).click();
  await b.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  const blairPresence = a.getByRole('listitem').filter({ hasText: 'Blair' });
  await blairPresence.getByText('Online', { exact: true }).waitFor();
  await b.goto('about:blank');
  await blairPresence.getByText('Offline', { exact: true }).waitFor();
  await b.goto(roomUrl);
  await b.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  await blairPresence.getByText('Online', { exact: true }).waitFor();
  await waitFor(() => prompt(a).isEnabled(), 'the creator prompt box');
  assert(await prompt(b).isDisabled());
  assert.match(await prompt(b).getAttribute('placeholder') ?? '', /Alex has control/);
  const third = await fetch(joinEndpoint, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Third' }),
  });
  assert.equal(third.status, 409);
  const fullRoster = await fetch(joinEndpoint.replace(/\/join$/, '/invite')).then(response => response.json());
  assert.deepEqual(fullRoster, { full: true, participants: [
    { name: 'Alex', controller: true, online: true },
    { name: 'Blair', controller: false, online: true },
  ] });
  t.diagnostic('Create, clipboard invite, isolated join, presence changes, and third-participant rejection passed.');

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

  await b.getByRole('button', { name: 'Name project' }).click();
  await b.getByLabel('Project name').fill('Pair project');
  await b.getByRole('button', { name: 'Save name' }).click();
  await a.getByText('Pair project', { exact: true }).waitFor();
  await b.getByLabel('Select project files').setInputFiles({
    name: 'scratch.ts', mimeType: 'text/plain', buffer: Buffer.from('const value = 1;'),
  });
  await a.getByRole('button', { name: 'Open scratch.ts' }).click();
  const editorA = a.getByLabel('File editor');
  const editorB = b.getByLabel('File editor');
  await waitFor(async () => await editorA.innerText() === 'const value = 1;', 'shared imported file');
  assert.equal(await editorA.getAttribute('contenteditable'), 'false');
  await editorB.fill('const value = 2;');
  await b.getByText('Saved on this browser', { exact: true }).waitFor();
  assert.equal(await editorA.innerText(), 'const value = 1;');
  await b.reload();
  await b.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  assert.equal(await editorB.innerText(), 'const value = 2;');
  await b.evaluate(() => {
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob instanceof Blob) void blob.text().then(text => {
        document.documentElement.dataset.downloadedFile = text;
      });
      return createObjectURL(blob);
    };
  });
  const savedCopy = b.waitForEvent('download');
  await b.getByRole('button', { name: 'Save to device' }).click();
  const download = await savedCopy;
  assert.equal(download.suggestedFilename(), 'scratch.ts');
  await waitFor(() => b.evaluate(() => document.documentElement.dataset.downloadedFile === 'const value = 2;'), 'local download contents');
  await b.getByRole('button', { name: 'Save file' }).click();
  await waitFor(async () => await editorA.innerText() === 'const value = 2;', 'shared file edit');
  await b.getByRole('checkbox', { name: 'Attach scratch.ts' }).check();
  assert.deepEqual(await b.getByLabel('Model').locator('option').evaluateAll(options =>
    options.map(option => (option as HTMLOptionElement).value)), ['demo', 'openai']);
  const watch = await connectRaw(origin, await accessFrom(a));
  t.after(() => watch.socket.terminate());
  watch.socket.send(JSON.stringify({ type: 'save', path: 'scratch.ts', version: 2, text: 'not authorized' }));
  await waitFor(() => watch.events.some(event => event.type === 'error' && /Only the current controller/.test(event.message)),
    'server rejection of non-controller file changes');
  await prompt(b).fill('What should I inspect in this attached file?');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await waitFor(async () => (await assistants(a).last().innerText()).includes('Start with scratch.ts'), 'attached context response');
  await b.getByLabel('Mode', { exact: true }).selectOption('build');
  await prompt(b).fill('Start a TypeScript project.');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await a.getByRole('button', { name: /src\/main\.ts.*Review/ }).click();
  assert(await a.getByRole('button', { name: 'Apply change' }).isDisabled());
  await a.getByRole('button', { name: 'Close review' }).click();
  await b.getByRole('button', { name: /src\/main\.ts.*Review/ }).click();
  const review = b.getByRole('dialog', { name: 'Review change' });
  assert.match(await review.innerText(), /export function greet/);
  await b.getByRole('button', { name: 'Apply change' }).click();
  await a.getByRole('button', { name: 'Open src/main.ts' }).waitFor();
  await b.reload();
  await b.getByRole('button', { name: 'Open src/main.ts' }).click();
  assert.match(await editorB.innerText(), /export function greet/);
  await b.getByRole('button', { name: /src\/main\.ts.*Review/ }).click();
  assert(await b.getByRole('button', { name: 'Apply change' }).isDisabled());
  t.diagnostic('Workspace import, shared edits, attached context, Build proposals, review permissions, and persistent applied files passed.');
  await b.getByRole('button', { name: 'Close review' }).click();

  const folder = join(directory, 'sample-project');
  await mkdir(join(folder, 'src', 'nested'), { recursive: true });
  await mkdir(join(folder, 'node_modules'), { recursive: true });
  await Promise.all([
    writeFile(join(folder, 'README.md'), '# Sample project'),
    writeFile(join(folder, 'src', 'nested', 'entry.ts'), 'export const answer = 42;'),
    writeFile(join(folder, 'node_modules', 'dependency.js'), 'Excluded dependency'),
    writeFile(join(folder, '.env'), 'SAMPLE_SECRET=demo-test-secret'),
    ...Array.from({ length: 50 }, (_, index) =>
      writeFile(join(folder, 'src', `file-${index}.ts`), `export const item = ${index};`)),
  ]);
  await b.getByLabel('Select project folder').setInputFiles(folder);
  await a.getByRole('button', { name: 'Open sample-project/src/nested/entry.ts' }).click();
  assert.match(await editorA.innerText(), /export const answer = 42/);
  assert.equal(await a.getByRole('button', { name: /dependency\.js|sample-project\/\.env/ }).count(), 0);
  await b.getByRole('status').filter({ hasText: 'Skipped 2' }).waitFor();
  const viewport = b.viewportSize()!;
  for (const size of [viewport, { width: 390, height: 844 }]) {
    await b.setViewportSize(size);
    const overflow = await b.getByRole('region', { name: 'File list' }).evaluate(list => {
      list.scrollTop = list.scrollHeight;
      return {
        fileScroll: list.scrollTop,
        pageHeight: document.documentElement.scrollHeight,
        pageWidth: document.documentElement.scrollWidth,
      };
    });
    assert(overflow.fileScroll > 0);
    assert(overflow.pageHeight <= size.height);
    assert(overflow.pageWidth <= size.width);
  }
  await b.setViewportSize(viewport);
  t.diagnostic('Nested folder import preserves the viewport on desktop and mobile while the explorer scrolls independently.');

  assert.equal(await b.getByRole('button', { name: 'Set up models' }).count(), 0);
  await b.getByLabel('Model', { exact: true }).selectOption('openai');
  assert.equal(await b.getByLabel('Model', { exact: true }).inputValue(), 'openai');
  assert.equal(await a.getByLabel('Model', { exact: true }).locator('option[value=openai]').isDisabled(), false);
  const publicConfig = await fetch(origin + '/api/config').then(response => response.text());
  assert(!publicConfig.includes(testKey));
  assert(!JSON.stringify([...framesA, ...framesB]).includes(testKey));
  await b.getByText('All 54 saved files', { exact: true }).waitFor();
  await b.getByRole('button', { name: 'Open sample-project/src/nested/entry.ts' }).click();
  await editorB.fill('export const LOCAL_DRAFT = true;');
  await prompt(b).fill('Test this server-configured model.');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await waitFor(async () => (await assistants(a).last().innerText()).includes('Server-configured model response.'), 'server-configured model response');
  const wholeWorkspace = providerPrompts[0];
  assert.match(wholeWorkspace, /"path":"scratch\.ts","text":"const value = 2;"/);
  assert.match(wholeWorkspace, /"path":"sample-project\/src\/nested\/entry\.ts","text":"export const answer = 42;"/);
  assert.match(wholeWorkspace, /"path":"sample-project\/src\/file-49\.ts","text":"export const item = 49;"/);
  assert.doesNotMatch(wholeWorkspace, /LOCAL_DRAFT|SAMPLE_SECRET/);
  t.diagnostic('The server-configured model received the full saved workspace by default.');

  await prompt(b).fill('Reject broad test context.');
  await b.getByRole('button', { name: 'Send prompt' }).click();
  await b.getByRole('alert').filter({ hasText: 'The model input is too large' }).waitFor();
  const promptCount = await b.locator('[data-message="user"]').count();
  const responseCount = await assistants(a).count();
  await b.getByRole('checkbox', { name: 'Attach scratch.ts' }).check();
  await b.getByRole('button', { name: 'Retry with selected files' }).click();
  await waitFor(async () => await assistants(a).count() === responseCount + 1, 'response using selected files');
  assert.equal(await b.locator('[data-message="user"]').count(), promptCount);
  assert.match(providerPrompts[2], /Selected saved workspace files/);
  assert.match(providerPrompts[2], /"path":"scratch\.ts","text":"const value = 2;"/);
  assert.doesNotMatch(providerPrompts[2], /sample-project\/src/);
  await b.getByRole('button', { name: 'Use all files' }).click();
  await b.getByText('All 54 saved files', { exact: true }).waitFor();
  t.diagnostic('Retry can narrow the same prompt to a selection without adding a duplicate message.');

  const sameProfileHost = await profileA.newPage();
  const sameProfileGuest = await profileA.newPage();
  await sameProfileHost.goto(origin);
  await sameProfileHost.getByLabel('Display name').fill('Morgan');
  await sameProfileHost.getByRole('button', { name: 'Create room' }).click();
  await sameProfileHost.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  await sameProfileHost.getByRole('button', { name: 'Copy invite' }).click();
  await sameProfileHost.getByRole('button', { name: 'Invite copied' }).waitFor();
  await sameProfileGuest.goto(await sameProfileHost.evaluate(() => navigator.clipboard.readText()));
  await sameProfileGuest.getByRole('button', { name: 'Resume saved seat' }).waitFor();
  await sameProfileGuest.getByLabel('Display name').fill('Taylor');
  await sameProfileGuest.getByRole('button', { name: 'Join room' }).click();
  await sameProfileGuest.getByRole('status').filter({ hasText: 'Live' }).waitFor();
  assert.equal(sameProfileGuest.url(), sameProfileHost.url());
  assert.notEqual((await accessFrom(sameProfileGuest)).participantId, (await accessFrom(sameProfileHost)).participantId);
  await Promise.all([sameProfileHost.reload(), sameProfileGuest.reload()]);
  const taylor = sameProfileHost.getByRole('listitem').filter({ hasText: 'Taylor' });
  await taylor.getByText('Online', { exact: true }).waitFor();
  const morgan = sameProfileGuest.getByRole('listitem').filter({ hasText: 'Morgan' });
  await morgan.getByText('Online', { exact: true }).waitFor();
  await sameProfileGuest.getByText('Taylor (you)', { exact: true }).waitFor();
  await sameProfileHost.getByText('Morgan (you)', { exact: true }).waitFor();
  assert(await sameProfileHost.getByRole('button', { name: 'Hand off control' }).isEnabled());
  t.diagnostic('A copied invite opens a new guest seat in the same browser profile, and each tab keeps its seat after refresh.');

  async function newFile(page: Page, path: string) {
    await page.getByRole('complementary', { name: 'Project files' }).getByRole('button', { name: 'New file' }).click();
    await page.getByLabel('File path').fill(path);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: 'Generate code for this file' }).waitFor();
  }
  await newFile(sameProfileHost, 'scripts/hello.py');
  await prompt(sameProfileHost).fill('Generate a file with a greet function.');
  await sameProfileHost.getByRole('button', { name: 'Send prompt' }).click();
  await sameProfileHost.getByRole('button', { name: /scripts\/hello\.py.*Review/ }).click();
  await sameProfileHost.getByRole('button', { name: 'Apply change' }).click();
  await sameProfileGuest.getByRole('button', { name: 'Open scripts/hello.py' }).click();
  await waitFor(async () => (await sameProfileGuest.getByLabel('File editor').innerText()).includes('def greet(name: str)'),
    'the generated Python starter in both tabs');
  assert.equal(await sameProfileHost.getByRole('button', { name: 'Open src/main.ts' }).count(), 0);

  await newFile(sameProfileHost, 'src/hello.mjs');
  await sameProfileHost.getByRole('button', { name: 'Generate code for this file' }).click();
  assert.match(await prompt(sameProfileHost).inputValue(), /src\/hello\.mjs/);
  await sameProfileHost.getByLabel('Model', { exact: true }).selectOption('openai');
  await prompt(sameProfileHost).fill('Generate a file with a greet function.');
  await sameProfileHost.getByRole('button', { name: 'Send prompt' }).click();
  await sameProfileHost.getByRole('button', { name: /src\/hello\.mjs.*Review/ }).click();
  assert.match(providerPrompts.at(-1)!, /Requested output file: "src\/hello\.mjs"/);
  await sameProfileHost.getByRole('button', { name: 'Apply change' }).click();
  await sameProfileGuest.getByRole('button', { name: 'Open src/hello.mjs' }).click();
  await waitFor(async () => (await sameProfileGuest.getByLabel('File editor').innerText()).includes('export const greet'),
    'the generated file applied in both tabs');
  t.diagnostic('Generating into a newly created blank file works in Demo and with a mock provider that replies with an ordinary code block.');

  await sameProfileHost.getByLabel('Mode', { exact: true }).selectOption('debug');
  await prompt(sameProfileHost).fill('Check provider outage.');
  await sameProfileHost.getByRole('button', { name: 'Send prompt' }).click();
  await sameProfileGuest.getByRole('alert').filter({ hasText: 'temporarily unavailable (HTTP 503)' }).waitFor();
  await sameProfileHost.getByRole('alert').filter({ hasText: 'temporarily unavailable (HTTP 503)' }).waitFor();
  const stalledPromptCount = await sameProfileHost.locator('[data-message="user"]').count();
  const previousReplies = await assistants(sameProfileGuest).count();
  await sameProfileHost.getByLabel('Model', { exact: true }).selectOption('demo');
  await sameProfileHost.getByRole('button', { name: 'Retry with current settings' }).click();
  await waitFor(async () => await assistants(sameProfileGuest).count() === previousReplies + 1, 'retry using a different model');
  assert.equal(await sameProfileHost.locator('[data-message="user"]').count(), stalledPromptCount);
  t.diagnostic('Both teammates saw the provider outage, and the controller retried the same prompt with a different model.');

  await sameProfileHost.getByRole('button', { name: 'Switch to dark mode' }).click();
  await sameProfileHost.reload();
  await sameProfileHost.getByRole('button', { name: 'Switch to light mode' }).waitFor();
  assert.equal(await sameProfileHost.locator('html').getAttribute('data-theme'), 'dark');
  await sameProfileHost.getByRole('button', { name: 'Switch to light mode' }).click();
  await sameProfileHost.getByRole('status').filter({ hasText: 'Live' }).waitFor();

  await sameProfileHost.evaluate(() => {
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob instanceof Blob && blob.type === 'application/zip') {
        void blob.bytes().then(bytes => { document.documentElement.dataset.zip = JSON.stringify([...bytes]); });
      }
      return original(blob);
    };
  });
  await sameProfileHost.getByRole('button', { name: 'Export project ZIP' }).click();
  const root = sameProfileHost.locator('html');
  await waitFor(async () => Boolean(await root.getAttribute('data-zip')), 'the exported ZIP');
  const archive = unzipSync(new Uint8Array(JSON.parse((await root.getAttribute('data-zip'))!)));
  assert.match(strFromU8(archive['scripts/hello.py']), /def greet/);
  assert.match(strFromU8(archive['src/hello.mjs']), /export const greet/);

  await sameProfileHost.getByRole('button', { name: 'Open src/hello.mjs' }).click();
  await sameProfileHost.getByRole('button', { name: 'File history', exact: true }).click();
  const history = sameProfileHost.getByRole('dialog', { name: 'File history' });
  const diff = history.getByRole('region', { name: 'Line by line diff' });
  assert.match(await diff.innerText(), /export const greet/);
  await history.getByRole('button', { name: 'Restore version' }).click();
  await waitFor(async () => !(await sameProfileGuest.getByLabel('File editor').innerText()).includes('export const greet'),
    'the earlier revision in both tabs');

  await sameProfileHost.getByRole('button', { name: 'Context and limits' }).click();
  const context = sameProfileHost.getByRole('dialog', { name: 'Context and limits' });
  await context.getByText('scripts/hello.py', { exact: true }).waitFor();
  const usage = await context.getByText(/of 30 requests used/).innerText();
  const used = Number(usage.split(' ')[0]);
  await context.getByLabel('Room request limit').fill(String(used));
  await context.getByRole('button', { name: 'Save limit' }).click();
  await context.getByText(new RegExp(`^${used} of ${used} requests used`)).waitFor();
  const controller = await connectRaw(origin, await accessFrom(sameProfileHost));
  t.after(() => controller.socket.terminate());
  controller.socket.send(JSON.stringify({ type: 'prompt', text: 'This would exceed the request limit.' }));
  await waitFor(() => controller.events.some(event => event.type === 'error' && /request limit/.test(event.message)),
    'server enforcement of room request limit');
  t.diagnostic('Theme choice survived refresh, the ZIP retained nested files, history restored a shared revision, and the server enforced the room limit.');
});
