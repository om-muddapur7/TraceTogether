import type { Model, Provider } from '../src/protocol.ts';

const env = process.env;
export const port = Number(env.PORT || 5173);
export const host = env.HOST || '127.0.0.1';
export const origin = new URL(env.APP_ORIGIN || `http://localhost:${port}`).origin;
export const authMode = env.AUTH_MODE || 'demo';
const modelMode = env.MODEL_MODE || 'demo';
if (!['demo', 'clerk'].includes(authMode)) throw new Error('AUTH_MODE must be demo or clerk.');
export const models: Model[] = [
  { id: 'demo', name: 'Demo', model: 'Local sample', available: true },
  { id: 'openai', name: 'OpenAI', model: env.OPENAI_MODEL || '', available: Boolean(env.OPENAI_API_KEY && env.OPENAI_MODEL) },
  { id: 'gemini', name: 'Gemini', model: env.GEMINI_MODEL || '', available: Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL) },
  { id: 'claude', name: 'Claude', model: env.ANTHROPIC_MODEL || '', available: Boolean(env.ANTHROPIC_API_KEY && env.ANTHROPIC_MODEL) },
];
if (!models.some(model => model.id === modelMode)) throw new Error('MODEL_MODE must be demo, openai, gemini, or claude.');
if (!models.some(model => model.id === modelMode && model.available)) {
  throw new Error(`Configure the API key and model ID for MODEL_MODE=${modelMode}.`);
}
export const defaultProvider = modelMode as Provider;
if (authMode === 'clerk' && (!env.CLERK_PUBLISHABLE_KEY || !env.CLERK_SECRET_KEY)) {
  throw new Error('CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY are required in Clerk mode.');
}
if (authMode === 'demo' && (!['localhost', '127.0.0.1', '::1'].includes(host) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))) {
  throw new Error('Demo authentication is restricted to loopback. Enable Clerk for shared hosting.');
}
export const prices = { pro: env.STRIPE_PRO_PRICE_ID, studio: env.STRIPE_STUDIO_PRICE_ID };
