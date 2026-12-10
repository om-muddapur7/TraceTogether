# TraceTogether

### A shared AI debugging workspace for two developers

Invite a teammate, open a project, and work through a bug together. Both developers see the same files and live AI responses. Hand off control whenever your teammate is ready to take over.

[Report a bug](https://github.com/om-muddapur7/TraceTogether/issues) · [Request a feature](https://github.com/om-muddapur7/TraceTogether/issues) · [Portfolio](https://om-portfolio-plum.vercel.app)

---

## 📖 Overview

<img width="1860" height="841" alt="image" src="https://github.com/user-attachments/assets/640a54ee-73e2-4450-a0fc-fe9db02411f4" />


TraceTogether brings the editor, the debugging conversation, and the AI agent into one room. Import a folder, ask the agent to explain a stack trace, and review its proposed changes before applying them to the shared workspace.

Each room has two seats and one active controller. The controller can edit shared files, send prompts, apply changes, and pass control to the other developer. Both browsers receive the same response as it streams. Refreshing restores the room’s saved files, conversation, and current controller.

## ✨ Features

### Pair debugging

- **Invite links and presence.** Create a private room, invite one teammate, and see who is online.
- **Live AI responses.** Follow the same transcript as the agent responds, including after reconnecting.
- **Control handoff.** Pass editing and prompting control to your teammate without leaving the room.
- **Retry failed responses.** Retry the last prompt or use the current model and file selection.

### Shared code workspace

- **Import and edit.** Bring in individual files or a folder and edit them in the CodeMirror workspace.
- **Debug and Build modes.** Investigate an existing issue or ask the agent to draft a change.
- **Project context.** Use all saved files by default or narrow the prompt to selected files.
- **Review before applying.** Inspect proposed edits in a diff and apply them when ready.
- **History and export.** Restore previous file versions, download individual files, or export the workspace as a ZIP.
- **Light and dark themes.** Switch between themes from the toolbar.

### Models, accounts, and billing

- **Demo model** for a local walkthrough with no API key.
- **OpenAI, Gemini, and Claude** through configured server-side API keys.
- **Sign in with ChatGPT** in supported local rooms for eligible accounts.
- **Clerk** sign-in, profile management, and subscription checkout.

## 💳 Subscription Plans

| Benefit | Free | Pro | Studio |
| --- | --- | --- | --- |
| AI requests per room | 30 | 150 | 500 |
| Two-person rooms and live AI responses | Included | Included | Included |
| Debug and Build modes with edit review | Included | Included | Included |
| Folder import, version history, and ZIP export | Included | Included | Included |
| Best for | Quick fixes | Longer debugging sessions | Repeated build and debugging passes |

The room owner’s plan sets the allowance for both developers. Current subscription prices and billing cycles are shown through Clerk Billing. Model provider usage limits also apply.

## 🛠️ Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Editor | CodeMirror |
| Backend | Node.js, Express |
| Real-time communication | WebSockets |
| Persistence | SQLite |
| Authentication and billing | Clerk |
| AI | OpenAI, Gemini, Claude, deterministic Demo |

## 🏗️ System Architecture

```mermaid
flowchart LR
    A[Developer A] <-->|HTTPS and WebSocket| S[TraceTogether server]
    B[Developer B] <-->|HTTPS and WebSocket| S
    S --> C[Clerk authentication and billing]
    S <--> D[(SQLite room storage)]
    S <-->|Prompt and streamed response| M[Selected AI provider]
```

The server checks room membership, controller permissions, and request limits. It sends one model request per accepted prompt and broadcasts the response to both seats. The agent proposes text edits for developers to review and apply.

## 🚀 Getting Started

**Requirements:** Node.js 24.15 or later and npm.

```bash
git clone https://github.com/om-muddapur7/TraceTogether.git
cd TraceTogether
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Local guest access and the Demo model work with the default settings.

### Try it with two browsers

1. Open TraceTogether in browser profile A. Enter a name and select **Create room**.
2. Select **Copy invite**. Open the link in browser profile B, enter a different name, and join.
3. As the room creator, select **Try a sample trace** and send the prompt. Watch the response stream in both browsers.
4. Refresh browser B during the response to check that streaming resumes.
5. In browser A, select **Hand off control**. In browser B, ask **How should I test that fix?**
6. Refresh either browser. The transcript and current controller should still match.

## ⚙️ Environment Variables

Copy `.env.example` to `.env` when you want to configure Clerk, a provider, or hosting.

| Variable | Purpose |
| --- | --- |
| `AUTH_MODE` | `demo` for local guest access or `clerk` for signed-in users |
| `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Matching keys from your Clerk application |
| `CLERK_BILLING_ENABLED` | Enables Clerk Billing in Clerk mode |
| `MODEL_MODE` | Default model option: `demo`, `openai`, `gemini`, or `claude` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI API key and model ID |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini API key and model ID |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Anthropic API key and model ID |
| `CHATGPT_PLAN_ENABLED` | Controls ChatGPT plan connections in supported local rooms |
| `HOST`, `PORT`, `APP_ORIGIN` | Bind address, port, and browser-facing URL |
| `DB_PATH` | SQLite file path. Defaults to `data/tracetogether.sqlite` |

For Clerk Billing, enable user billing in the Clerk Dashboard and publish the default Free plan plus paid plans with the slugs `pro` and `studio`. Keep `.env` and server keys out of Git.

## ☁️ Deploying to Railway

1. Import the GitHub repository as a Railway service.
2. Set the build command to `npm ci && npm run build` and the start command to `npm start`.
3. Mount a persistent volume at `/data` and set `DB_PATH=/data/tracetogether.sqlite`.
4. Generate a public domain and set `APP_ORIGIN` to its exact HTTPS URL.
5. Set `HOST=0.0.0.0` and `AUTH_MODE=clerk`, then add your Clerk keys. Use `MODEL_MODE=demo` for a hosted demo with no model API key.
6. Run one service instance. Test room creation and invite links with two distinct Clerk accounts, then verify the transcript survives a restart.

## 📂 Project Structure

```text
TraceTogether/
├── src/           # Homepage, debugging room, editor, and shared protocol
├── server/        # API, WebSockets, SQLite, and AI provider integrations
├── public/        # Static assets
├── tests/         # Browser flows, provider adapters, and plan limits
├── .env.example   # Environment variable template
└── README.md
```

## 🧪 Verification

```bash
npm run build
npx playwright install chromium
npm test
```

The suite covers the two-browser room flow, response streaming, reconnects, handoff, and shared file editing. Provider tests use mocked responses, so the suite can run without paid model credentials.

## 👤 Author

**Om R Muddapur**

[GitHub](https://github.com/om-muddapur7) · [LinkedIn](https://www.linkedin.com/in/om-muddapur-aa56a525b/)
