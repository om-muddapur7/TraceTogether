import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider, SignInButton, UserButton, useAuth } from '@clerk/react';
import {
  Activity, ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUp, Check, ChevronRight, CircleAlert,
  CodeXml, CreditCard, FileDiff, Link2, MessageSquare, Plus, Terminal, X,
} from 'lucide-react';
import { maxPrompt, type Access, type Action, type Agent, type Config, type Message, type Plan, type ProposedEdit, type Provider, type RoomState, type ServerEvent } from './protocol';
import { Project } from './project';
import './style.css';

type GetToken = () => Promise<string | null>;
const noToken: GetToken = async () => null;
const roomFromPath = () => location.pathname.match(/^\/room\/([^/]+)\/?$/)?.[1] ?? '';
const inviteNameKey = (room: string) => `tracetogether:invite-name:${room}`;
const sample = "TypeError: Cannot read properties of undefined (reading 'map')\n    at ProductList (ProductList.tsx:18:23)\n\nWhy does this happen on the first render?";
const plans = [
  { id: 'free', name: 'Free', description: 'The shared debugging prototype.', price: 'Free' },
  { id: 'pro', name: 'Pro', description: 'A one-time contribution from an individual developer.', price: 'Set at checkout' },
  { id: 'studio', name: 'Studio', description: 'A larger one-time contribution from a team.', price: 'Set at checkout' },
] as const;

async function api<T>(path: string, token: string | null, body?: object): Promise<T> {
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? 'Request failed. Try again.');
  return payload as T;
}
function storageKey(room: string, identity: string) {
  return `tracetogether:${identity}:${room}`;
}
function storedAccess(room: string, identity: string): Access | null {
  try {
    const value = localStorage.getItem(storageKey(room, identity));
    return value ? JSON.parse(value) as Access : null;
  } catch {
    return null;
  }
}

function Brand() {
  return <a className="brand" href="/" aria-label="TraceTogether home">
    <span className="brand-mark"><Activity size={21} strokeWidth={2.5}/></span>
    <span>Trace<span className="brand-accent">Together</span></span>
  </a>;
}
function Topbar({ children, account, config, showPlans }: {
  children?: ReactNode; account?: ReactNode; config: Config; showPlans: () => void;
}) {
  return <header className="topbar">
    <div className="topbar-inner">
      <Brand/>
      <div className="topbar-right">
        {config.demoModel && <span className="mode"><i/>Demo available</span>}
        <button className="text-button plans-button" onClick={showPlans}><CreditCard size={15}/> Plans</button>
        {children}{account}
      </div>
    </div>
  </header>;
}
function ErrorBanner({ children }: { children: ReactNode }) {
  return <div role="alert" className="error-banner"><CircleAlert size={17}/><span>{children}</span></div>;
}

function Plans({ config, getToken, close }: { config: Config; getToken: GetToken; close: () => void }) {
  const query = new URLSearchParams(location.search);
  const [message, setMessage] = useState(query.get('plans') === 'cancel' ? 'Checkout was canceled.' : '');
  const [pending, setPending] = useState<Plan>();
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => { modal.current?.showModal(); }, []);
  useEffect(() => {
    const session = new URLSearchParams(location.search).get('checkout');
    if (!session) return;
    let active = true;
    getToken().then(token => api<{ status: string }>(`/api/checkout/${encodeURIComponent(session)}`, token))
      .then(result => {
        if (active) setMessage(result.status === 'paid' ? 'Stripe confirmed your payment.' : 'Stripe is still processing your payment.');
      })
      .catch(() => { if (active) setMessage('Payment status is unavailable. Check your Stripe receipt.'); });
    return () => { active = false; };
  }, [getToken]);
  async function checkout(plan: Plan) {
    setPending(plan);
    setMessage('');
    try {
      const { url } = await api<{ url: string }>('/api/checkout', await getToken(), { plan });
      location.assign(url);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Checkout is unavailable.');
      setPending(undefined);
    }
  }
  return <dialog ref={modal} className="plan-dialog" aria-labelledby="plans-title" onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-title"><h2 id="plans-title">Plans</h2><button className="icon-button" aria-label="Close plans" onClick={close}><X size={20}/></button></div>
    <p>All three options include the same two-person debugging room.</p>
    {message && <p role="status" className="checkout-feedback">{message}</p>}
    <div className="plan-grid">
      {plans.map(plan => <article className="plan" key={plan.id}>
        <h3>{plan.name}</h3><strong>{plan.price}</strong><p>{plan.description}</p>
        {plan.id === 'free'
          ? <button className="secondary" onClick={close}>Use Free</button>
          : config.checkout[plan.id]
            ? <button className="primary" disabled={Boolean(pending)} onClick={() => checkout(plan.id)}>
              {pending === plan.id ? 'Opening…' : 'Open checkout'}
            </button>
            : <button className="secondary" disabled>Checkout unavailable</button>}
      </article>)}
    </div>
  </dialog>;
}

function Entry({ room, submit, signIn }: {
  room: string; submit: (name: string) => Promise<void>; signIn?: ReactNode;
}) {
  const [name, setName] = useState(() => room ? sessionStorage.getItem(inviteNameKey(room)) ?? '' : '');
  const [invite, setInvite] = useState('');
  const [showInvite, setShowInvite] = useState(false);
  const [nameConfirmed, setNameConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) { setError('Enter your display name.'); return; }
    if (showInvite && !room) {
      setNameConfirmed(true);
      setError('');
      return;
    }
    setPending(true);
    setError('');
    try {
      await submit(name);
      if (room) sessionStorage.removeItem(inviteNameKey(room));
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not join the room.'); }
    finally { setPending(false); }
  }
  function openInvite(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL(invite.trim(), location.origin);
      if (url.origin !== location.origin || !/^\/room\/[A-Za-z0-9_-]{43}\/?$/.test(url.pathname)) throw new Error();
      sessionStorage.setItem(inviteNameKey(url.pathname.split('/')[2]), name.trim());
      location.assign(url.pathname);
    } catch { setError('Paste a TraceTogether invite link from this server.'); }
  }
  return <main className="landing">
    <section className="hero">
      <div className="hero-copy">
        <h1>{room || showInvite ? 'Join the workspace.' : 'A workspace for two developers.'}</h1>
        <p className="hero-description">{showInvite && nameConfirmed ? `Paste the invite link to continue as ${name.trim()}.` : room || showInvite
          ? 'Choose how your teammate will see you in the room.'
          : 'Share a project, work through a bug, and review changes with an AI agent as you pair.'}</p>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        {signIn ?? (showInvite && nameConfirmed ? <form className="entry-form" onSubmit={openInvite}>
          <label htmlFor="invite">Invite link</label>
          <div className="entry-controls"><input id="invite" required value={invite} onChange={event => setInvite(event.target.value)} placeholder="Paste invite link"/>
            <button className="primary">Open link <ArrowRight size={16}/></button></div>
        </form> : <form className="entry-form" onSubmit={onSubmit}>
          <label htmlFor="display-name">Display name</label>
          <div className="entry-controls">
            <input id="display-name" required maxLength={32} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Alex"/>
            <button className="primary" disabled={pending || !name.trim()}>
              {pending ? 'Connecting…' : room ? 'Join room' : showInvite ? 'Continue' : 'Create room'}
              {room || showInvite ? <ArrowRight size={17}/> : <Plus size={18}/>}
            </button>
          </div>
        </form>)}
        {!room && !signIn && <button className="text-button entry-link" onClick={() => { setShowInvite(!showInvite); setNameConfirmed(false); setError(''); }}>
          {showInvite ? <Plus size={16}/> : <Link2 size={16}/>}
          {showInvite ? 'Create a new room' : 'I have an invite link'} <ChevronRight size={15}/>
        </button>}
        {room && <a className="text-button entry-link" href="/"><ArrowDownLeft size={16}/> Back to home</a>}
      </div>
    </section>
  </main>;
}

function useRoom(access: Access, getToken: GetToken) {
  const [state, setState] = useState<RoomState | null>(null);
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'reconnecting' | 'disconnected'>('connecting');
  const [error, setError] = useState('');
  const liveSocket = useRef<WebSocket | null>(null);
  const getCurrentToken = useRef(getToken);
  getCurrentToken.current = getToken;
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    function connect() {
      const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/socket`);
      liveSocket.current = socket;
      socket.onopen = async () => {
        try {
          const token = await getCurrentToken.current();
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({
            type: 'connect', room: access.room, credential: access.credential, token,
          }));
        } catch { socket.close(); }
      };
      socket.onmessage = ({ data }) => {
        if (stopped) return;
        const event = JSON.parse(data) as ServerEvent;
        if (event.type === 'state') {
          attempts = 0;
          setConnection('connected');
          setState(event.state);
        } else if (event.type === 'delta') {
          setState(current => current?.partial?.id === event.id
            ? { ...current, partial: { ...current.partial, text: current.partial.text + event.text } }
            : current);
        } else setError(event.message);
      };
      socket.onclose = event => {
        if (stopped) return;
        if (event.code === 4401) {
          setConnection('disconnected');
          return;
        }
        setConnection('reconnecting');
        timer = setTimeout(connect, Math.min(800 * 2 ** attempts++, 8000));
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      liveSocket.current?.close();
    };
  }, [access]);
  function send(action: Action) {
    if (connection !== 'connected' || liveSocket.current?.readyState !== WebSocket.OPEN) {
      setError('The room is reconnecting. Try again when you are live.');
      return false;
    }
    setError('');
    liveSocket.current.send(JSON.stringify(action));
    return true;
  }
  return { state, connection, error, send, report: setError };
}

function TextContent({ text }: { text: string }) {
  return text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g).map((part, index) => {
    if (!part.startsWith('```')) return <span key={index}>{part}</span>;
    const newline = part.indexOf('\n');
    const language = part.slice(3, newline).trim();
    const code = part.slice(newline + 1).replace(/```$/, '').replace(/\n$/, '');
    return <pre key={index}>{language && <span className="code-language">{language}</span>}<code>{code}</code></pre>;
  });
}
const providerNames: Record<Provider, string> = { demo: 'Demo', openai: 'OpenAI', gemini: 'Gemini', claude: 'Claude' };
type Review = { edit: ProposedEdit; messageId: string; index: number };
function ChatMessage({ message, state, streaming, onReview }: {
  message: Message; state: RoomState; streaming: boolean; onReview: (review: Review) => void;
}) {
  const assistant = message.role === 'assistant';
  const person = state.participants.find(participant => participant.id === message.author);
  return <article className={`chat-message ${assistant ? 'assistant' : ''}`} data-message={message.role} data-streaming={streaming || undefined}>
    <span className={assistant ? 'assistant-avatar' : 'avatar'}>
      {assistant ? <CodeXml size={15}/> : person?.name.charAt(0).toUpperCase()}
    </span>
    <div className="chat-message-body">
      <div className="message-byline">{assistant && message.agent
        ? `${message.agent.mode === 'build' ? 'Build' : 'Debug'} · ${providerNames[message.agent.provider]}`
        : assistant ? 'Assistant' : person?.name}
        {streaming && <span className="stream-label"><i/> Responding</span>}
      </div>
      <div className="message-text">
        {assistant ? <TextContent text={streaming ? message.text.replace(/^\x60{4}file [\s\S]*$/m, 'Preparing file changes…') : message.text}/> : message.text}
        {streaming && <span className="cursor"/>}
      </div>
      {message.edits?.map((edit, index) => <button className="proposal-button" key={edit.path}
        onClick={() => onReview({ edit, messageId: message.id, index })}>
        <FileDiff size={15}/><span>{edit.path}</span><span>Review</span>
      </button>)}
    </div>
  </article>;
}

function RoomView({ access, getToken, config }: { access: Access; getToken: GetToken; config: Config }) {
  const { state, connection, error, send, report } = useRoom(access, getToken);
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [mode, setMode] = useState<Agent['mode']>('debug');
  const [provider, setProvider] = useState(config.defaultProvider);
  const [attached, setAttached] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const pending = useRef<{ text: string; lastId?: string } | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followScroll = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const me = state?.participants.find(person => person.id === access.participantId);
  const other = state?.participants.find(person => person.id !== access.participantId);
  const controller = state?.participants.find(person => person.id === state.controllerId);
  const inControl = state?.controllerId === access.participantId;
  const live = connection === 'connected';
  const canPrompt = live && inControl && !state?.partial && !state?.failure;
  const lastMessage = state?.messages.at(-1);
  useEffect(() => {
    if (pending.current && lastMessage?.author === access.participantId &&
      lastMessage.id !== pending.current.lastId && lastMessage.text === pending.current.text) {
      const sent = pending.current.text;
      pending.current = null;
      setDraft(current => current.trim() === sent ? '' : current);
    }
  }, [lastMessage, access.participantId]);
  useEffect(() => {
    if (followScroll.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [state]);
  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch { setShowLink(true); }
  }
  function submit() {
    if (!canPrompt || !draft.trim()) return;
    if (send({ type: 'prompt', text: draft, agent: { mode, provider, files: attached } })) {
      pending.current = { text: draft.trim(), lastId: lastMessage?.id };
    }
  }
  return <main className="workspace">
    <div className="room-title">
      <h1>Debugging room</h1>
      <div className="room-people" role="list" aria-label="Participants">
        {[me, other].map((person, index) => <div key={index} className="person" role="listitem">
          <span className={`avatar ${person ? '' : 'empty-avatar'}`}>{person ? person.name.charAt(0).toUpperCase() : <Plus size={13}/>}</span>
          <span className="person-info">
            <span className="person-name">{person?.name ?? 'Open seat'}{person && index === 0 && <small> (you)</small>}</span>
            <span className="person-status"><i className={`presence ${live && person?.online ? 'online' : ''}`}/>
              {person ? !live ? 'Checking connection' : person.online ? 'Online' : 'Offline' : 'Waiting for teammate'}
            </span>
          </span>
          {person && person.id === state?.controllerId && <span className="control-badge">Control</span>}
        </div>)}
      </div>
      <div className="room-actions">
        <button className="secondary" disabled={!live || !inControl || !other} onClick={() => send({ type: 'handoff' })}>
          <ArrowLeftRight size={15}/> Hand off control</button>
        <button className="secondary" onClick={copyInvite}>{copied ? <Check size={15}/> : <Link2 size={15}/>}
          {copied ? 'Invite copied' : 'Copy invite'}</button>
      </div>
    </div>
    {showLink && <div className="manual-invite"><label htmlFor="manual-invite">Invite link</label>
      <input id="manual-invite" readOnly autoFocus value={location.href} onFocus={event => event.target.select()}/>
      <button className="icon-button" aria-label="Close invite link" onClick={() => setShowLink(false)}><X size={17}/></button>
    </div>}
    <div className="room-grid">
      <Project storageKey={`tracetogether:workspace:${access.room}:${access.participantId}`}
        project={state?.project} editable={Boolean(live && inControl)} attached={attached} setAttached={setAttached}
        send={send} report={report} review={review} closeReview={() => setReview(null)}/>
      <section className="chat" aria-label="Shared conversation">
        <div className="chat-header"><div><MessageSquare size={16}/> Agent</div>
          <span className={`status ${live ? 'online' : ''}`} role="status"><i/>{live ? 'Live' : connection === 'connecting' ? 'Connecting' : connection === 'reconnecting' ? 'Reconnecting' : 'Disconnected'}</span>
        </div>
        <div className="transcript" ref={transcript} onScroll={() => {
          const area = transcript.current!;
          followScroll.current = area.scrollHeight - area.scrollTop - area.clientHeight < 80;
        }}>
          {state && state.messages.length === 0 && <div className="empty">
            <h2>{mode === 'debug' ? 'Investigate a bug' : 'Draft a project'}</h2>
            <p>{mode === 'debug' ? 'Paste a trace or attach a saved file from the explorer.' : 'Describe what to build. Review the proposed files before applying them.'}</p>
            {canPrompt && mode === 'debug' && <button className="text-button" onClick={() => { setDraft(sample); input.current?.focus(); }}>
              <Terminal size={14}/> Try a sample trace</button>}
          </div>}
          {state && state.messages.map(message => <ChatMessage key={message.id} message={message} state={state} streaming={false} onReview={setReview}/>)}
          {state?.partial && <ChatMessage key={state.partial.id} message={state.partial} state={state} streaming onReview={setReview}/>}
        </div>
        <div className="composer">
          {(error || state?.failure) && <ErrorBanner>{error || state?.failure}</ErrorBanner>}
          {state?.failure && live && inControl && <button className="secondary retry" onClick={() => send({ type: 'retry' })}>Retry response</button>}
          <div className="agent-controls">
            <div><label htmlFor="agent-mode">Mode</label><select id="agent-mode" value={mode} onChange={event => setMode(event.target.value as Agent['mode'])}>
              <option value="debug">Debug</option><option value="build">Build</option>
            </select></div>
            <div><label htmlFor="agent-model">Model</label><select id="agent-model" value={provider} onChange={event => setProvider(event.target.value as Provider)}>
              {config.models.filter(item => item.available).map(item => <option key={item.id} value={item.id}>
                {item.name}{item.id === 'demo' ? '' : ` · ${item.model}`}
              </option>)}
            </select></div>
          </div>
          {attached.length > 0 && <div className="attachments" aria-label="Files attached to the next prompt">
            {attached.map(path => <button key={path} type="button" title={path} aria-label={`Remove ${path}`}
              onClick={() => setAttached(files => files.filter(item => item !== path))}>{path.split('/').at(-1)}<X size={12}/></button>)}
          </div>}
          <form className={`prompt-box ${!canPrompt ? 'is-disabled' : ''}`} onSubmit={event => { event.preventDefault(); submit(); }}>
            <textarea ref={input} aria-label="Debugging prompt" maxLength={maxPrompt} value={draft} disabled={!canPrompt}
              placeholder={canPrompt ? mode === 'debug' ? 'Paste a trace or ask about the code…' : 'Describe what you want to build…' : !live ? 'Waiting for the room connection…' :
                !inControl ? `${controller?.name ?? 'Your teammate'} has control.` : state?.failure ? 'Retry the response to continue.' : 'The assistant is responding…'}
              onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault(); submit();
                }
              }}/>
            <button className="send-button" aria-label="Send prompt" disabled={!canPrompt || !draft.trim()}><ArrowUp size={19}/></button>
          </form>
          <div className="composer-hint">
            {canPrompt ? 'Ctrl / ⌘ + Enter to send' : !live ? 'Sending is available when the room is live.' :
              !inControl ? 'You can follow the transcript until control is handed to you.' : state?.failure ? 'Retry uses the last prompt.' : 'One response can run at a time.'}
          </div>
        </div>
      </section>
    </div>
  </main>;
}

function Shell({ config, getToken, identity, signIn, account }: {
  config: Config; getToken: GetToken; identity: string; signIn?: ReactNode; account?: ReactNode;
}) {
  const [room, setRoom] = useState(roomFromPath);
  const [access, setAccess] = useState(() => storedAccess(room, identity));
  const [showPlans, setShowPlans] = useState(() => new URLSearchParams(location.search).has('plans'));
  useEffect(() => {
    const onPop = () => {
      const nextRoom = roomFromPath();
      setRoom(nextRoom); setAccess(storedAccess(nextRoom, identity));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [identity]);
  async function enter(name: string) {
    const endpoint = room ? `/api/rooms/${room}/join` : '/api/rooms';
    const value = await api<Access>(endpoint, await getToken(), { name });
    localStorage.setItem(storageKey(value.room, identity), JSON.stringify(value));
    if (!room) history.pushState(null, '', `/room/${value.room}`);
    setRoom(value.room);
    setAccess(value);
  }
  const inRoom = Boolean(access && !signIn);
  return <div className={inRoom ? 'app-shell room-shell' : 'app-shell'}>
    <Topbar config={config} account={account} showPlans={() => setShowPlans(true)}/>
    {access && !signIn ? <RoomView key={access.room} access={access} getToken={getToken} config={config}/>
      : <Entry key={room} room={room} submit={enter} signIn={signIn}/>}
    {showPlans && <Plans config={config} getToken={getToken} close={() => {
      setShowPlans(false);
      if (location.search) history.replaceState(null, '', location.pathname);
    }}/>}
  </div>;
}
function ClerkShell({ config }: { config: Config }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  if (!isLoaded) return <main className="loading">Loading sign-in…</main>;
  const signIn = isSignedIn ? undefined : <SignInButton mode="modal" fallbackRedirectUrl={location.href}
    signUpFallbackRedirectUrl={location.href}><button className="primary sign-in">Sign in to continue <ArrowRight size={17}/></button></SignInButton>;
  return <Shell key={userId ?? 'signed-out'} identity={userId ?? 'signed-out'} config={config} getToken={getToken}
    signIn={signIn} account={isSignedIn ? <UserButton/> : undefined}/>;
}
function App() {
  const [config, setConfig] = useState<Config>();
  const [error, setError] = useState('');
  useEffect(() => {
    api<Config>('/api/config', null).then(setConfig).catch(() => setError('Could not reach the TraceTogether server.'));
  }, []);
  if (error) return <main className="loading"><ErrorBanner>{error}</ErrorBanner></main>;
  if (!config) return <main className="loading">Connecting to TraceTogether…</main>;
  return config.clerkKey
    ? <ClerkProvider publishableKey={config.clerkKey}><ClerkShell config={config}/></ClerkProvider>
    : <Shell identity="demo" config={config} getToken={noToken}/>;
}

createRoot(document.getElementById('root')!).render(<App/>);
