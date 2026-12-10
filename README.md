# TraceTogether

TraceTogether is a shared coding workspace for two developers. Both browsers see saved workspace files and the same conversation as the agent streams its response. One person edits files, sends prompts, and applies proposals at a time. They can hand control to their teammate.

## Run locally

Install Node.js 24.15 or later. From the project directory, run:

```sh
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Demo authentication and the deterministic demo assistant are enabled by default. The entire two-browser debugging demo runs without Clerk, OpenAI, or Stripe credentials. For a compiled build, run `npm run build` followed by `npm start`.

## Two-browser demo

1. In browser profile A, enter **Alex** and choose **Create room**, then **Copy invite**.
2. Open the copied invite link in a second tab or browser profile. The invite page shows display names, presence, and who has control. Enter **Blair** and choose **Join room**. In guest mode, a second tab in the same profile can take its own seat and keeps it on refresh. In Clerk mode, developers use distinct accounts. **Resume saved seat** returns the current browser to a seat it already knows.
3. In Alex’s browser, choose **Try a sample trace** and send it. You can also paste this trace and ask why it fails on the first render:

   ```text
   TypeError: Cannot read properties of undefined (reading 'map')
       at ProductList (ProductList.tsx:18:23)
   ```

4. Refresh Blair’s browser while the assistant is responding. The transcript should restore the already streamed text and then continue receiving the response. Both browsers should finish with the same assistant message.
5. As Alex, click **Hand off control**. Blair’s prompt box should enable and Alex’s should become read-only.
6. As Blair, ask **How should I test that fix?** The demo response should refer back to the original undefined-list error.
7. Refresh either browser. Both should still show the same transcript and Blair in control. Open the invite in a third clean profile to see the two-person limit.

For teammates on different devices, use an HTTPS deployment with Clerk enabled and set `APP_ORIGIN` to its shared URL. A `localhost` invite is for browser profiles on the machine running the server.

## Use the project workspace

1. Use the pencil next to the project name to name the workspace. Choose **Import folder** to bring in a source folder with its nested paths, **Import files** for individual files, or **New file** to create a path such as `src/index.ts`. Folder import skips common dependency, version control, build, and credential files, plus binary or oversized entries. The workspace stores up to 250 files and 1,200,000 characters total, with a 40,000-character limit per file.
2. Open a file in the explorer and edit it in the middle pane. Drafts and open tabs restore when you reopen the room in the same browser profile. Choose **Save** or press **Ctrl/⌘ + S** to publish the edit to your teammate. Choose **Download** to save a copy of the current file to your device. If the shared revision changes, the editor keeps the draft and prevents overwriting the newer revision.
3. The agent gets all saved room files by default. Check up to four files in the explorer to use that selection or choose **Use all files** to restore the default. If a model rejects a large workspace, select fewer files and use **Retry with selected files**. Use **Debug** to investigate an issue, or **Build** to draft a project or feature.
4. To try the Build flow for free, select **Build** and **Demo**, then ask to start a TypeScript project. Select **Review** on `src/main.ts` to inspect the proposal, then **Apply change**. Applying an edit requires control and the expected file revision.
5. To fill a blank file, open it and ask the agent to generate its contents. **Generate code** starts a prompt for the open file. Choose **Review** and **Apply change** to write the proposal into the same shared file. Demo supplies a starter suited to common file extensions. A configured provider can follow your specific request.
6. The review shows a line-by-line diff. Open **History** in the editor to compare or restore one of the last 20 saved file versions. Restoring creates a new revision so the change remains reversible.
7. Use **Export project ZIP** in the explorer to download saved files with their original folder structure. The moon or sun button in the header switches the theme for the current browser.
8. Open **Context and limits** in the agent panel to preview which saved files will be sent and check room usage. The controller can lower the room limit and restore the plan allowance. Each accepted prompt or retry counts once.

## Configuration

Copy `.env.example` to `.env` and restart the server after editing it.

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST`, `APP_ORIGIN` | Server port, bind address, and exact browser-facing origin. Defaults are `5173`, `127.0.0.1`, and `http://localhost:5173`. Use the configured origin in both profiles. |
| `DB_PATH` | SQLite file, default `data/tracetogether.sqlite`. Keep it on persistent storage to preserve rooms across restarts. |
| `AUTH_MODE` | `demo` (default) or `clerk`. Demo guest access is loopback-only. |
| `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Matching keys from the same Clerk application. Required for Clerk mode. The publishable key is sent to the browser. |
| `MODEL_MODE` | Default picker selection. Use `demo` (default), `openai`, `gemini`, or `claude`. Other configured providers remain selectable. |
| `DEMO_CHUNK_MS` | Delay per chunk of the deterministic demo reply. Defaults to 53 milliseconds. Increase it for a slower refresh demonstration. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Server key and a model ID that supports the streaming Responses API. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Google AI Studio server key and a Gemini model ID that supports streaming generation. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Anthropic server key and a Claude model ID that supports streaming Messages. |
| `STRIPE_SECRET_KEY` | Stripe test or live secret key. Checkout requires Clerk mode. |
| `CLERK_BILLING_ENABLED` | Defaults to `true` in Clerk auth mode. Set it to `false` to use the legacy Stripe Checkout integration if configured. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for `POST /api/stripe/webhook`. Register `checkout.session.completed` and `checkout.session.async_payment_succeeded` so a verified upgrade can activate even if the buyer closes Checkout. |
| `STRIPE_PRO_PRICE_ID`, `STRIPE_STUDIO_PRICE_ID` | Two active one-time Stripe Price IDs in the matching Stripe environment. Checkout uses the amounts and currencies from Stripe. |

### Clerk, model providers, and Stripe

- In Clerk mode, sign in with distinct Clerk accounts in the two browser profiles. Each server-issued room credential is tied to the account and browser storage. Sign in to the same account in the original profile to resume a room after signing out. Configure the browser-facing origin in your Clerk deployment. The server checks Clerk tokens for room creation, joins, and WebSocket connections. [Clerk setup](https://clerk.com/docs/react/getting-started/quickstart)
- Configure provider keys and model IDs in the server’s `.env` and restart. The same configured models are available in guest rooms and Clerk-authenticated rooms. The browser picker lists the configured models and Demo. The chosen provider receives the room transcript, current prompt, and the saved workspace files in scope. Demo replies stay local. If a provider fails, the room shows its error category. Select another model and choose **Retry with current settings** to retry the same prompt using it. [OpenAI Responses](https://developers.openai.com/api/docs/guides/streaming-responses) · [Gemini generation](https://ai.google.dev/api/generate-content) · [Claude Messages](https://platform.claude.com/docs/en/build-with-claude/streaming)
- **Plans** offers Free, Pro, and Studio with 30, 150, and 500 AI requests per room. Enable **Billing for users** in the Clerk Dashboard. Publish the default free plan and create public user plans with the slugs `pro` and `studio`. Set the prices and billing cycles in Clerk. Users subscribe from **Plans** and manage their subscription from their account menu. The server reads the room owner’s subscription from Clerk and applies the shared room allowance. [Clerk Billing setup](https://clerk.com/docs/react/guides/billing/for-b2c)
- Existing verified one-time upgrades continue to count toward the room limit. Local guest mode uses the free tier without Clerk credentials.

## Use your ChatGPT plan in a local room

Run `npm run dev` and open the same room in two separate browser profiles on this computer. In each profile, choose **Connect AI** in the navbar, then **Continue with ChatGPT**. Sign in to a different eligible ChatGPT account in each profile and approve plan usage with OpenAI. The same browser tab returns to its room and offers the account's models under **Your ChatGPT plan**. No OpenAI API key is required for that choice. The Connect AI panel also shows whether Gemini, Claude, and OpenAI API are configured on the server.

Send a prompt from the first seat, hand off control, then send a follow-up from the second seat. Each response identifies the seat whose plan was used. The selected model receives the shared chat and the saved workspace files in scope. Each account keeps its own usage limits and can adjust them in [ChatGPT usage settings](https://chatgpt.com/settings/usage). The room's request limit still applies. No provider is selected automatically after a plan error.

This preview requires `HOST=127.0.0.1`, an HTTP `APP_ORIGIN` on `localhost` or `127.0.0.1` using the same port, and no enabled billing integration. Set `CHATGPT_PLAN_ENABLED=false` to disable ChatGPT plan connections. OpenAI's local authorization flow is separate from Clerk and TraceTogether's own plans. The app keeps provider tokens in server memory. Refreshing the browser preserves the connection, while restarting the server requires reconnecting each seat. Use **Disconnect** under **Connect AI** or remove app access in ChatGPT settings. Hosted and commercial integration uses OpenAI's separate partner route. [OpenAI registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)

The Gemini, Claude, and OpenAI API options use their configured server API accounts. Gemini requests use a Google Cloud project quota and Claude requests use a Claude Console account. The provider buttons in **Connect AI** open the developer consoles for key management. Return to TraceTogether after saving the key and model in `.env` and restarting the server. Demo remains available for a local run without provider credentials.

## Verification

```sh
npm run build
npx playwright install chromium
npm test
```

The test uses two isolated Chromium contexts and a temporary SQLite file. It can also use an installed Chromium browser selected by `BROWSER_EXECUTABLE`. Chrome installed at the standard Windows path is detected automatically.

The browser suite checks room creation, shared streaming, reconnection, handoff, and retry after interruption. It also checks importing, editing and saving shared files, attached context, proposal review and application, and persistence after refresh. A separate two-profile test uses mock ChatGPT sign-in and streaming endpoints to check consent, credential isolation, model selection, token refresh and revocation, and plan-limit errors. The OpenAI, Gemini, and Claude API adapters also run against mock HTTP streams. These tests require no provider credentials.

## Runtime

Run one server process for this prototype. SQLite stores membership, control, ordered messages, shared files, file revisions, and the saved context for a retry. The active response lives in the server process. Browser reconnects get the current project and any partial response. If the process stops during generation, the controller can retry the interrupted prompt after restart. The agent proposes text edits for developer approval. It has no shell, repository access, or code execution tools.
