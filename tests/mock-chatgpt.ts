// Preloaded by the browser test. The production server still uses its fixed provider URLs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const keys = await generateKeyPair('RS256', { extractable: true });
const jwk = { ...await exportJWK(keys.publicKey), kid: 'test', alg: 'RS256', use: 'sig' };
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const log = (type: string, details: object) => appendFileSync(process.env.TEST_CHATGPT_LOG!, JSON.stringify({ type, ...details }) + '\n');
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  const bearer = new Headers(options?.headers).get('Authorization');
  if (url === `${issuer}/.well-known/jwks.json`) return Response.json({ keys: [jwk] });
  if (url === `${issuer}/api/accounts/oauth/token`) {
    const form = new URLSearchParams(String(options?.body));
    const clientId = form.get('client_id');
    assert.equal(form.get('resource'), resource);
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), 'refresh-A');
      assert.equal(clientId, 'oaiapp_A');
      log('refresh', { clientId });
      return Response.json({ access_token: 'renewed-A', refresh_token: 'rotated-A', expires_in: 3600 });
    }
    assert.equal(form.get('grant_type'), 'authorization_code');
    assert.match(form.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    const code = JSON.parse(Buffer.from(form.get('code')!, 'base64url').toString()) as { account: string; nonce: string; challenge: string };
    assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), code.challenge);
    const identity = await new SignJWT({ nonce: code.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(issuer).setAudience(clientId!).setSubject(code.account).setExpirationTime('15m').sign(keys.privateKey);
    return Response.json({ id_token: identity, access_token: `access-${code.account}`, refresh_token: `refresh-${code.account}`,
      expires_in: code.account === 'A' ? 10 : 3600, scope: code.account === 'denied' ? 'openid' : 'openid chatgpt.tokens.use.direct' });
  }
  if (url === `${issuer}/api/accounts/oauth/revoke`) {
    const form = new URLSearchParams(String(options?.body));
    log('revoke', { token: form.get('token') });
    return new Response(null, { status: 204 });
  }
  if (url === `${resource}/models`) {
    const account = bearer?.match(/^Bearer access-([AB])$/)?.[1];
    assert(account);
    return Response.json({ models: [{ slug: `gpt-${account}`, display_name: `Test GPT ${account}`, visibility: 'list' },
      { slug: 'hidden', display_name: 'Hidden GPT', visibility: 'hidden' }] });
  }
  if (url === `${resource}/responses`) {
    const payload = JSON.parse(String(options?.body));
    const account = bearer === 'Bearer renewed-A' ? 'A' : bearer === 'Bearer access-B' ? 'B' : null;
    assert(account);
    assert.equal(payload.model, `gpt-${account}`);
    assert.equal(payload.store, false);
    assert.equal(payload.stream, true);
    log('prompt', { account, input: payload.input });
    const body = new ReadableStream({ async start(controller) {
      const send = (event: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      send({ type: 'response.output_text.delta', delta: `Shared answer from ${account}.` });
      await delay(1800);
      send(payload.input.at(-1).content.startsWith('Exercise plan limit.')
        ? { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }
        : { type: 'response.completed' });
      controller.close();
    } });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }
  assert(!url.startsWith(issuer) && !url.startsWith(resource), `Unexpected provider URL ${url}`);
  return originalFetch(input, options);
};
