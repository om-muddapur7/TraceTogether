const env = process.env;
export const port = Number(env.PORT || 5173);
export const host = env.HOST || '127.0.0.1';
export const origin = new URL(env.APP_ORIGIN || `http://localhost:${port}`).origin;
export const authMode = env.AUTH_MODE || 'demo';
export const modelMode = env.MODEL_MODE || 'demo';
if (!['demo', 'clerk'].includes(authMode)) throw new Error('AUTH_MODE must be demo or clerk.');
if (!['demo', 'openai'].includes(modelMode)) throw new Error('MODEL_MODE must be demo or openai.');
if (authMode === 'clerk' && (!env.CLERK_PUBLISHABLE_KEY || !env.CLERK_SECRET_KEY)) {
  throw new Error('CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY are required in Clerk mode.');
}
if (modelMode === 'openai' && (!env.OPENAI_API_KEY || !env.OPENAI_MODEL)) {
  throw new Error('OPENAI_API_KEY and OPENAI_MODEL are required in OpenAI mode.');
}
if (authMode === 'demo' && (!['localhost', '127.0.0.1', '::1'].includes(host) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))) {
  throw new Error('Demo authentication is restricted to loopback. Enable Clerk for shared hosting.');
}
export const prices = { pro: env.STRIPE_PRO_PRICE_ID, studio: env.STRIPE_STUDIO_PRICE_ID };
