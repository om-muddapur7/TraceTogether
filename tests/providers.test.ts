import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { Message, Provider } from '../src/protocol.ts';
import { extractEdits } from '../server/workspace.ts';

test('a file proposal targets the saved revision and leaves ambiguous snippets for review as text', () => {
  const target = { path: 'src/sample.ts', version: 3, empty: true };
  const saved = [{ path: target.path, version: target.version, text: '' }];
  const proposal = { path: target.path, version: 3, text: 'export const value = 1;\n' };
  assert.deepEqual(extractEdits('```file src/sample.ts\nexport const value = 1;\n```', saved, target).edits, [proposal]);
  assert.deepEqual(extractEdits('<<<FILE src/sample.ts>>>\nexport const value = 1;\n<<<END FILE>>>', saved, target).edits, [proposal]);
  assert.deepEqual(extractEdits('``多様\nfile src/sample.ts\nexport const value = 1;\n``', saved, target).edits, [proposal]);
  assert.equal(extractEdits('``多様\nfile different.ts\nexport const value = 1;\n``', saved, target).edits.length, 0);
  const ordinary = '```ts\nexport const value = 1;\n```';
  assert.deepEqual(extractEdits(ordinary, saved, target).edits, [proposal]);
  assert.equal(extractEdits(ordinary, saved, { ...target, empty: false }).edits.length, 0);
  assert.equal(extractEdits(`${ordinary}\n\n${ordinary}`, saved, target).edits.length, 0);
});

test('all three provider adapters stream text using the selected model and file snapshot', async t => {
  const requests: { url: string; headers: Record<string, unknown>; body: Record<string, unknown> }[] = [];
  const server = createServer(async (req, res) => {
    const raw: Buffer[] = [];
    for await (const chunk of req) raw.push(chunk as Buffer);
    requests.push({ url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(raw).toString()) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const events = req.url?.includes(':streamGenerateContent')
      ? [
        { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: 'alpha' }] } }] },
        { candidates: [{ content: { parts: [{ text: ' beta' }] }, finishReason: 'STOP' }] },
      ]
      : req.url === '/v1/messages'
        ? [
          { type: 'content_block_delta', delta: { type: 'text_delta', text: 'alpha' } },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: ' beta' } },
          { type: 'message_stop' },
        ]
        : [
          { type: 'response.output_text.delta', delta: 'alpha' },
          { type: 'response.output_text.delta', delta: ' beta' },
          { type: 'response.completed' },
        ];
    for (const event of events) res.write(`event: ${'type' in event ? event.type : 'message'}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  Object.assign(process.env, {
    OPENAI_API_KEY: 'local-openai-test', OPENAI_MODEL: 'openai-test-model', OPENAI_BASE_URL: `${base}/v1`,
    GEMINI_API_KEY: 'local-gemini-test', GEMINI_MODEL: 'gemini-test-model', GEMINI_BASE_URL: `${base}/v1beta`,
    ANTHROPIC_API_KEY: 'local-claude-test', ANTHROPIC_MODEL: 'claude-test-model', ANTHROPIC_BASE_URL: base,
  });
  const { generate } = await import('../server/model.ts');
  const messages: Message[] = [
    { id: '1', role: 'user', author: 'a', text: 'Earlier prompt' },
    { id: '2', role: 'assistant', author: null, text: 'Earlier response' },
    { id: '3', role: 'user', author: 'b', text: 'Current request' },
  ];
  for (const provider of ['openai', 'gemini', 'claude'] as const satisfies readonly Provider[]) {
    const deltas: string[] = [];
    for await (const delta of generate(messages, {
      agent: { mode: 'build', provider, files: ['src/file.ts'] },
      files: [{ path: 'src/file.ts', version: 2, text: 'const selected = true;' }],
    })) deltas.push(delta);
    assert.deepEqual(deltas, ['alpha', ' beta']);
  }
  assert.deepEqual(requests.map(request => request.url), [
    '/v1/responses', '/v1beta/models/gemini-test-model:streamGenerateContent?alt=sse', '/v1/messages',
  ]);
  assert.equal(requests[0].headers.authorization, 'Bearer local-openai-test');
  assert.equal(requests[1].headers['x-goog-api-key'], 'local-gemini-test');
  assert.equal(requests[2].headers['x-api-key'], 'local-claude-test');
  assert.equal(requests[0].body.model, 'openai-test-model');
  assert.equal(requests[2].body.model, 'claude-test-model');
  for (const { body } of requests) {
    assert.equal(body.tools, undefined);
    const encoded = JSON.stringify(body);
    assert.match(encoded, /src\/file.ts/);
    assert.match(encoded, /const selected = true/);
    assert.match(encoded, /Earlier response/);
  }
});

test('model failures report availability, billing, and input limits without exposing provider details', async () => {
  const { modelFailureMessage } = await import('../server/model.ts');
  assert.match(modelFailureMessage('gemini', { status: 503, message: 'private provider details' }), /temporarily unavailable \(HTTP 503\)/);
  const credit = modelFailureMessage('openai', { code: 'credit_balance_exhausted', message: 'private provider details' });
  assert.match(credit, /out of credits/);
  assert.doesNotMatch(credit, /private provider details/);
  assert.match(modelFailureMessage('claude', { code: 'context_length_exceeded', status: 400 }), /Select fewer workspace files/);
});
