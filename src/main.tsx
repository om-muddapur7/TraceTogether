import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider, SignInButton, UserButton, useAuth } from '@clerk/react';
import { CheckoutButton, usePlans } from '@clerk/react/experimental';
import {
  ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUp, Check, ChevronRight, CircleAlert,
  CodeXml, CreditCard, FileDiff, House, Link2, MessageSquare, Moon, Plug, Plus, SlidersHorizontal, Sun, Terminal, X,
} from 'lucide-react';
import { maxPrompt, planLimits, type Access, type Action, type Agent, type ChatGPTStatus, type Config, type InviteRoster, type Message, type Plan, type ProjectFile, type ProposedEdit, type Provider, type RoomState, type ServerEvent, type Tier } from './protocol';
import { Project } from './project';
import { ContextControls } from './workspace-tools';
import { Home, PlanCard, plans } from './home';
import { chatgptUsage, ConnectAI } from './connect-ai';
import './style.css';

type GetToken = () => Promise<string | null>;
const noToken: GetToken = async () => null;
function roomRoute() {
  const match = location.pathname.match(/^\/(room|invite)\/([^/]+)\/?$/);
  return { room: match?.[2] ?? '', invite: match?.[1] === 'invite' };
}
const inviteNameKey = (room: string) => `tracetogether:invite-name:${room}`;
const sample = "TypeError: Cannot read properties of undefined (reading 'map')\n    at ProductList (ProductList.tsx:18:23)\n\nWhy does this happen on the first render?";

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
function tabSeatKey(room: string, identity: string) {
  return `tracetogether:seat:${identity}:${room}`;
}
function readAccess(storage: Storage, key: string, room: string): Access | null {
  try {
    const value = JSON.parse(storage.getItem(key) ?? 'null') as Access | null;
    return value?.room === room && typeof value.credential === 'string' && typeof value.participantId === 'string'
      ? value : null;
  } catch {
    return null;
  }
}
function storedAccess(room: string, identity: string) {
  return readAccess(sessionStorage, tabSeatKey(room, identity), room)
    ?? readAccess(localStorage, storageKey(room, identity), room);
}
function rememberAccess(access: Access, identity: string) {
  const key = storageKey(access.room, identity);
  const value = JSON.stringify(access);
  sessionStorage.setItem(tabSeatKey(access.room, identity), value);
  if (!readAccess(localStorage, key, access.room)) localStorage.setItem(key, value);
}

function Brand() {
  return <a className="brand" href="/" aria-label="TraceTogether home">
    <img className="brand-mark" src="/tracetogether.svg" alt=""/>
    <span>Trace<span className="brand-accent">Together</span></span>
  </a>;
}
function ThemeToggle() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('tracetogether:theme');
    return saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  });
  useLayoutEffect(() => {
    const theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('tracetogether:theme', theme);
  }, [dark]);
  const action = `Switch to ${dark ? 'light' : 'dark'} mode`;
  return <button className="icon-button theme-toggle" aria-label={action} title={action} onClick={() => setDark(value => !value)}>
    {dark ? <Sun size={17}/> : <Moon size={17}/>}
  </button>;
}
function Topbar({ account, home = false, aiConnected = false, showPlans, showAI }: {
  account?: ReactNode; home?: boolean; aiConnected?: boolean; showPlans: () => void; showAI: () => void;
}) {
  return <header className={`topbar${home ? ' home-topbar' : ''}`}>
    <div className="topbar-inner">
      <Brand/>
      {home && <nav className="home-nav" aria-label="Main navigation">
        <a href="#home">Home</a><a href="#about">Features</a><a href="#models">Models</a><a href="#plans">Plans</a>
      </nav>}
      <div className="topbar-right">
        {!home && <a className="text-button navbar-home" href="/" aria-label="Home"><House size={16}/><span>Home</span></a>}
        {!home && <button className="text-button plans-button" aria-label="Plans" title="Plans" onClick={showPlans}><CreditCard size={16}/><span>Plans</span></button>}
        <button className="secondary connect-ai-button" aria-label="Connect AI" onClick={showAI}>
          <Plug size={15}/><span>Connect AI</span>{aiConnected && <i aria-hidden="true"/>}
        </button>
        <ThemeToggle/>{account && <div className="navbar-account">{account}</div>}
      </div>
    </div>
  </header>;
}
function ErrorBanner({ children }: { children: ReactNode }) {
  return <div role="alert" className="error-banner"><CircleAlert size={17}/><span>{children}</span></div>;
}

function Plans({ config, getToken, close, selected }: { selected?: Plan; config: Config; getToken: GetToken; close: () => void }) {
  const query = new URLSearchParams(location.search);
  const [message, setMessage] = useState(query.get('plans') === 'cancel' ? 'Checkout was canceled.' : '');
  const [pending, setPending] = useState<Plan>();
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => { modal.current?.showModal(); }, []);
  useEffect(() => {
    const session = new URLSearchParams(location.search).get('checkout');
    if (!session) return;
    let active = true;
    getToken().then(token => api<{ status: string; tier: Tier }>(`/api/checkout/${encodeURIComponent(session)}`, token))
      .then(result => {
        if (active) setMessage(result.status === 'paid' ? `Stripe confirmed your payment. Your plan is ${result.tier}.` : 'Stripe is still processing your payment.');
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
    <p>The room owner’s plan sets its maximum AI request allowance.</p>
    {message && <p role="status" className="checkout-feedback">{message}</p>}
    <div className="plan-grid">
      {plans.map(plan => <div className="legacy-plan-card" data-selected={selected === plan.id || undefined} key={plan.id}>
        <PlanCard plan={plan} price={plan.id === 'free' ? plan.price : 'One-time upgrade'}
          action={plan.id === 'free'
            ? <button className="secondary" onClick={close}>Use Free</button>
            : config.checkout[plan.id]
              ? <button className="primary" disabled={Boolean(pending)} onClick={() => checkout(plan.id)}>
                {pending === plan.id ? 'Opening…' : 'Subscribe'}
              </button>
              : <button className="secondary" disabled>Checkout unavailable</button>}/>
      </div>)}
    </div>
  </dialog>;
}

function ClerkPlanCards({ returnUrl, onFree }: { returnUrl: string; onFree?: () => void }) {
  const { isSignedIn, has } = useAuth();
  const { data, isLoading, isError } = usePlans({ for: 'user' });
  const [cycle, setCycle] = useState<'month' | 'annual'>('month');
  const visible = data?.filter(item => item.publiclyVisible) ?? [];
  const hasAnnual = visible.some(item => item.annualFee && !item.isDefault);
  if (isLoading) return <p role="status">Loading plans from Clerk…</p>;
  return <>
    {isError && <ErrorBanner>Could not load prices from Clerk. Refresh to try again.</ErrorBanner>}
    {hasAnnual && <label className="billing-cycle">Billing cycle <select value={cycle}
      onChange={event => setCycle(event.target.value === 'annual' ? 'annual' : 'month')}>
      <option value="month">Monthly</option><option value="annual">Yearly</option>
    </select></label>}
    <div className="home-plan-grid">
      {plans.map(plan => {
        const item = visible.find(candidate => plan.id === 'free' ? candidate.isDefault : candidate.slug === plan.id);
        const period = cycle === 'annual' && item?.annualFee ? 'annual' : 'month';
        const fee = period === 'annual' ? item?.annualFee : item?.fee;
        const price = plan.id === 'free' ? 'Free' : fee
          ? <>{fee.currency} {fee.amountFormatted} <small>/ {period === 'annual' ? 'year' : 'month'}</small></>
          : 'Price unavailable';
        const subscribe = <button className="primary" aria-label={`Subscribe to ${plan.name}`}>Subscribe</button>;
        let action: ReactNode;
        if (plan.id === 'free') {
          action = onFree ? <button className="secondary" onClick={onFree}>Use Free</button>
            : <a className="secondary" href="#create-room">Start free</a>;
        } else if (!item || !fee) {
          action = <button className="secondary" disabled>Checkout unavailable</button>;
        } else if (isSignedIn && has?.({ plan: `user:${plan.id}` })) {
          action = <button className="secondary" disabled>Current plan</button>;
        } else if (isSignedIn) {
          action = <CheckoutButton for="user" planId={item.id} planPeriod={period}
            newSubscriptionRedirectUrl={returnUrl}>{subscribe}</CheckoutButton>;
        } else {
          const billingUrl = onFree ? `${location.pathname}?plans=billing` : returnUrl;
          action = <SignInButton mode="modal" forceRedirectUrl={billingUrl} signUpForceRedirectUrl={billingUrl}>
            {subscribe}
          </SignInButton>;
        }
        return <PlanCard key={plan.id} plan={plan} price={price} action={action}/>;
      })}
    </div>
  </>;
}

function InviteParticipants({ room, getToken }: { room: string; getToken: GetToken }) {
  const [roster, setRoster] = useState<InviteRoster>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const preview = await api<InviteRoster>(`/api/rooms/${encodeURIComponent(room)}/invite`, await getToken());
        if (!active) return;
        setRoster(preview);
        setError('');
      } catch (failure) {
        if (!active) return;
        setRoster(undefined);
        setError(failure instanceof Error ? failure.message : 'Could not load participants.');
      }
      if (active) timer = setTimeout(refresh, 4000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [room, getToken]);

  return <section className="invite-roster" aria-label="Room participants">
    <h2>Room participants</h2>
    {roster ? <>
      <ul>{roster.participants.map((person, index) => <li key={index}>
        <span className="avatar" aria-hidden="true">{person.name.charAt(0).toUpperCase()}</span>
        <span className="invite-person-name">{person.name}</span>
        {person.controller && <span className="control-badge">Control</span>}
        <span className="person-status" title={person ? undefined : "Waiting for teammate"}><i className={`presence ${person.online ? 'online' : ''}`}/>{person.online ? 'Online' : 'Offline'}</span>
      </li>)}</ul>
      <p>{roster.full ? 'Both seats are taken.' : 'One seat is available.'}</p>
    </> : <p role={error ? 'alert' : 'status'}>{error || 'Loading participants…'}</p>}
  </section>;
}

function Entry({ room, submit, signIn, getToken, resume, accountAlreadyJoined, onPlans, pricing }: {
  pricing?: ReactNode;
  room: string; submit: (name: string) => Promise<void>; signIn?: ReactNode; getToken: GetToken;
  resume?: () => void; accountAlreadyJoined: boolean; onPlans: (plan: Plan) => void;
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
      const match = url.pathname.match(/^\/(?:room|invite)\/([A-Za-z0-9_-]{43})\/?$/);
      if (url.origin !== location.origin || !match) throw new Error();
      sessionStorage.setItem(inviteNameKey(match[1]), name.trim());
      location.assign(`/invite/${match[1]}`);
    } catch { setError('Paste a TraceTogether invite link from this server.'); }
  }
  const panel = <div className={room ? 'hero-copy' : 'home-entry'} id={room ? 'room-entry' : 'create-room'}>
        {room ? <h1>Join a room</h1> : <h2>{showInvite ? 'Join a room' : 'Create a room'}</h2>}
        {(room || showInvite || signIn) && <p className="hero-description">{showInvite && nameConfirmed
          ? `Paste the invite link to continue as ${name.trim()}.` : 'Choose how your teammate will see you in the room.'}</p>}
        {error && <ErrorBanner>{error}</ErrorBanner>}
        {room && !signIn && <InviteParticipants room={room} getToken={getToken}/>}
        {resume && !signIn && <div className="resume-invite">
          <button className="secondary" onClick={resume}>Resume saved seat</button>
          {accountAlreadyJoined && <p>This account already has a seat. Your teammate can join with their own account.</p>}
        </div>}
        {signIn ?? (accountAlreadyJoined ? null : showInvite && nameConfirmed ? <form className="entry-form" onSubmit={openInvite}>
          <label htmlFor="invite">Invite link</label>
          <div className="entry-controls"><input id="invite" required value={invite} onChange={event => setInvite(event.target.value)} placeholder="Paste invite link"/>
            <button className="primary">Open link <ArrowRight size={16}/></button></div>
        </form> : <form className="entry-form" onSubmit={onSubmit}>
          <label htmlFor="display-name">Display name</label>
          <div className="entry-controls">
            <input id="display-name" required maxLength={32} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Alex"/>
            <button className="primary" disabled={pending}>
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
      </div>;
  return room ? <main className="landing"><section className="hero">{panel}</section></main> : <Home entry={panel} onPlans={onPlans} pricing={pricing}/>;
}

function useRoom(access: Access, getToken: GetToken) {
  const [state, setState] = useState<RoomState | null>(null);
  const [chatgpt, setChatgpt] = useState<ChatGPTStatus>({ models: [] });
  const [history, setHistory] = useState<{ path: string; versions: ProjectFile[] }>();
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
        } else if (event.type === 'chatgpt-status') {
          setChatgpt(event.status);
        } else if (event.type === 'chatgpt-link') {
          const url = new URL(event.url);
          if (url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize') {
            location.assign(url.href);
          }
        } else if (event.type === 'history') setHistory({ path: event.path, versions: event.versions });
        else setError(event.message);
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
    if (action.type === 'history') setHistory(undefined);
    liveSocket.current.send(JSON.stringify(action));
    return true;
  }
  return { state, connection, error, send, report: setError, history, chatgpt };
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
const providerNames: Record<Provider, string> = { demo: 'Demo', openai: 'OpenAI API', gemini: 'Gemini', claude: 'Claude', chatgpt: 'ChatGPT plan' };
const chatgptWelcomeKey = 'tracetogether:chatgpt-welcome';
function ChatGPTWelcome({ connected }: { connected: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const seen = useRef(false);
  useEffect(() => {
    if (connected && !seen.current && !localStorage.getItem(chatgptWelcomeKey)) dialog.current?.showModal();
  }, [connected]);
  function dismiss() {
    seen.current = true;
    localStorage.setItem(chatgptWelcomeKey, 'seen');
    dialog.current?.close();
  }
  return <dialog ref={dialog} className="plan-dialog chatgpt-welcome" aria-labelledby="chatgpt-welcome-title"
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <h2 id="chatgpt-welcome-title">Your ChatGPT plan is ready</h2>
    <p>Choose a model under Your ChatGPT plan to use your allowance. Your teammate can connect their own account.</p>
    <div className="dialog-title">
      <a href={chatgptUsage} target="_blank" rel="noopener noreferrer">Manage usage in ChatGPT</a>
      <button type="button" className="primary" onClick={dismiss}>Got it</button>
    </div>
  </dialog>;
}
type Review = { edit: ProposedEdit; messageId: string; index: number };
function ChatMessage({ message, state, streaming, onReview }: {
  message: Message; state: RoomState; streaming: boolean; onReview: (review: Review) => void;
}) {
  const assistant = message.role === 'assistant';
  const person = state.participants.find(participant => participant.id === message.author);
  const planOwner = state.participants.find(participant => participant.id === message.agent?.planParticipantId);
  return <article className={`chat-message ${assistant ? 'assistant' : ''}`} data-message={message.role} data-streaming={streaming || undefined}>
    <span className={assistant ? 'assistant-avatar' : 'avatar'}>
      {assistant ? <CodeXml size={15}/> : person?.name.charAt(0).toUpperCase()}
    </span>
    <div className="chat-message-body">
      <div className="message-byline">{assistant && message.agent
        ? `${message.agent.mode === 'build' ? 'Build' : 'Debug'} · ${providerNames[message.agent.provider]}`
        : assistant ? 'Assistant' : person?.name}
        {assistant && planOwner && <span className="plan-attribution">{planOwner.name}’s plan</span>}
        {streaming && <span className="stream-label"><i/> Responding</span>}
      </div>
      <div className="message-text">
        {assistant ? <TextContent text={streaming ? message.text.replace(/^(?:\x60{3,}file |<<<FILE )[\s\S]*$/m, 'Preparing file changes…') : message.text}/> : message.text}
        {streaming && <span className="cursor"/>}
      </div>
      {message.edits?.map((edit, index) => <button className="proposal-button" key={edit.path}
        onClick={() => onReview({ edit, messageId: message.id, index })}>
        <FileDiff size={15}/><span>{edit.path}</span><span>Review</span>
      </button>)}
    </div>
  </article>;
}

function RoomView({ access, getToken, config, account, showPlans }: {
  access: Access; getToken: GetToken; config: Config; account?: ReactNode; showPlans: () => void;
}) {
  const { state, connection, error, send, report, history, chatgpt } = useRoom(access, getToken);
  const draftKey = `tracetogether:ai-return-draft:${access.participantId}`;
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey) ?? '');
  const [showAI, setShowAI] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [mode, setMode] = useState<Agent['mode']>('debug');
  const [selection, setSelection] = useState<string>(config.defaultProvider);
  const [attached, setAttached] = useState<string[]>([]);
  const [openFile, setOpenFile] = useState<string>();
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
  const chatgptSelected = selection.startsWith('chatgpt:');
  const modelId = chatgptSelected ? selection.slice('chatgpt:'.length) : undefined;
  const availableSelection = !chatgptSelected || chatgpt.models.some(model => model.id === modelId);
  const agent: Agent = { mode, provider: chatgptSelected ? 'chatgpt' : selection as Provider, modelId, files: attached, activeFile: openFile };
  const limitReached = Boolean(state && state.usage.used >= state.usage.limit);
  const canPrompt = live && inControl && availableSelection && !limitReached && !state?.partial && !state?.failure;
  const fileCount = state?.project.files.length ?? 0;
  const emptyOpenFile = state?.project.files.find(file => file.path === openFile && !file.text.trim());
  const lastMessage = state?.messages.at(-1);
  const originalPlan = state?.failure && lastMessage?.agent?.provider === 'chatgpt' ? lastMessage.agent : undefined;
  const inviteUrl = new URL(`/invite/${access.room}`, location.origin).href;
  useEffect(() => { sessionStorage.removeItem(draftKey); }, [draftKey]);
  useEffect(() => {
    if (pending.current && lastMessage?.author === access.participantId &&
      lastMessage.id !== pending.current.lastId && lastMessage.text === pending.current.text) {
      const sent = pending.current.text;
      pending.current = null;
      setDraft(current => current.trim() === sent ? '' : current);
    }
  }, [lastMessage, access.participantId]);
  useEffect(() => {
    if (followScroll.current && transcript.current && (state?.messages.length || state?.partial)) {
      transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }, [state]);
  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch { setShowLink(true); }
  }
  function submit() {
    if (!canPrompt || !draft.trim()) return;
    if (send({ type: 'prompt', text: draft, agent })) {
      pending.current = { text: draft.trim(), lastId: lastMessage?.id };
    }
  }
  function promptForFile(path: string) {
    setMode('build');
    setDraft(current => current.trim() ? current : `Generate code for \`${path}\` that `);
    input.current?.focus();
  }
  return <>
    <Topbar account={account} aiConnected={chatgpt.models.length > 0} showPlans={showPlans} showAI={() => setShowAI(true)}/>
    {showAI && <ConnectAI config={config} close={() => setShowAI(false)} room={{
      status: chatgpt, live,
      connect: () => { if (send({ type: 'chatgpt-connect' })) sessionStorage.setItem(draftKey, draft); },
      disconnect: () => send({ type: 'chatgpt-disconnect' }),
      choose: value => { setSelection(value); setShowAI(false); },
    }}/>}
   <main className="workspace">
    {config.chatgptPlan && <ChatGPTWelcome connected={chatgpt.models.length > 0}/>}
    {showContext && state && <ContextControls files={state.project.files} attached={attached} usage={state.usage}
      canManage={live && inControl} send={send} close={() => setShowContext(false)}/>}
    <div className="room-title">
      <div className="room-heading"><h1>Debugging room</h1><span className="room-label" title="Room reference">Room {access.room.slice(0, 6)}</span></div>
      <div className="room-people" role="list" aria-label="Participants">
        {[me, other].map((person, index) => <div key={index} className="person" role="listitem">
          <span className={`avatar ${person ? '' : 'empty-avatar'}`}>{person ? person.name.charAt(0).toUpperCase() : <Plus size={13}/>}</span>
          <span className="person-info">
            <span className="person-name" title={person?.name}>{person?.name ?? 'Open seat'}{person && index === 0 && <small> (you)</small>}</span>
            <span className="person-status" title={person ? undefined : "Waiting for teammate"}><i className={`presence ${live && person?.online ? 'online' : ''}`}/>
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
      <input id="manual-invite" readOnly autoFocus value={inviteUrl} onFocus={event => event.target.select()}/>
      <button className="icon-button" aria-label="Close invite link" onClick={() => setShowLink(false)}><X size={17}/></button>
    </div>}
    <div className="room-grid">
      <Project storageKey={`tracetogether:workspace:${access.room}:${access.participantId}`}
        project={state?.project} editable={Boolean(live && inControl)} attached={attached} setAttached={setAttached}
        send={send} report={report} review={review} closeReview={() => setReview(null)}
        onOpenFileChange={setOpenFile} generateForFile={canPrompt ? promptForFile : undefined} history={history}/>
      <section className="chat" aria-label="Shared conversation">
        <div className="chat-header"><div><MessageSquare size={16}/> Agent</div>
          <div className="chat-header-actions">
            <span className={`status ${live ? 'online' : ''}`} role="status"><i/>{live ? 'Live' : connection === 'connecting' ? 'Connecting' : connection === 'reconnecting' ? 'Reconnecting' : 'Disconnected'}</span>
            <button className="icon-button" aria-label="Context and limits" title="Context and limits" disabled={!state}
              onClick={() => setShowContext(true)}><SlidersHorizontal size={16}/></button>
          </div>
        </div>
        <div className="agent-controls">
          <div><label htmlFor="agent-mode">Mode</label><select id="agent-mode" value={mode} onChange={event => setMode(event.target.value as Agent['mode'])}>
            <option value="debug">Debug</option><option value="build">Build</option>
          </select></div>
          <div><label htmlFor="agent-model">Model</label><select id="agent-model" value={selection} onChange={event => setSelection(event.target.value)}>
            {!availableSelection && <option value={selection} disabled>ChatGPT plan · reconnect to use</option>}
            {config.models.filter(item => item.available).map(item => <option key={item.id} value={item.id}>
              {providerNames[item.id]}{item.id === 'demo' ? '' : ` · ${item.model}`}
            </option>)}
            {chatgpt.models.length > 0 && <optgroup label="Your ChatGPT plan">
              {chatgpt.models.map(item => <option key={item.id} value={`chatgpt:${item.id}`}>ChatGPT plan · {item.name}</option>)}
            </optgroup>}
          </select></div>
        </div>
        <div className="transcript" ref={transcript} onScroll={() => {
          const area = transcript.current!;
          followScroll.current = area.scrollHeight - area.scrollTop - area.clientHeight < 80;
        }}>
          {state && state.messages.length === 0 && <div className="empty">
            <h2>{mode === 'debug' ? 'Investigate a bug' : 'Draft a project'}</h2>
            <p>{mode === 'debug' ? 'Ask about your project or paste a trace. The agent uses your saved files.' : 'Describe what to build. Review the proposed files before applying them.'}</p>
            {canPrompt && mode === 'debug' && <button className="text-button" onClick={() => { setDraft(sample); input.current?.focus(); }}>
              <Terminal size={14}/> Try a sample trace</button>}
          </div>}
          {state && state.messages.map(message => <ChatMessage key={message.id} message={message} state={state} streaming={false} onReview={setReview}/>)}
          {state?.partial && <ChatMessage key={state.partial.id} message={state.partial} state={state} streaming onReview={setReview}/>}
        </div>
        <div className="composer">
          {(error || state?.failure || (!showAI && chatgpt.error)) && <ErrorBanner>{error || state?.failure || chatgpt.error}</ErrorBanner>}
          {state?.failure && live && inControl && <div className="retry-actions">
            <button className="secondary" disabled={limitReached || Boolean(originalPlan &&
              (originalPlan.planParticipantId !== access.participantId || !chatgpt.models.some(item => item.id === originalPlan.modelId)))}
              onClick={() => send({ type: 'retry' })}>{originalPlan ? 'Retry with your ChatGPT plan' : 'Retry response'}</button>
            <button className="secondary" disabled={limitReached || !availableSelection} onClick={() =>
              send({ type: 'retry', agent })}>
              {attached.length ? 'Retry with selected files' : 'Retry with current settings'}
            </button>
          </div>}
          {chatgpt.models.length > 0 && <div className="chatgpt-connection">
            {chatgptSelected && availableSelection && inControl
              ? 'This request uses your ChatGPT plan and includes the shared chat and workspace files in scope.'
              : 'Your ChatGPT plan is connected'}
          </div>}
          {fileCount > 0 && <div className="attachments" aria-label="Files used for the next prompt">
            <span className="context-label">{attached.length
              ? `${attached.length} selected of ${fileCount} saved`
              : `All ${fileCount} saved ${fileCount === 1 ? 'file' : 'files'}`}</span>
            {attached.map(path => <button key={path} type="button" title={path} aria-label={`Remove ${path}`}
              onClick={() => setAttached(files => files.filter(item => item !== path))}>{path.split('/').at(-1)}<X size={12}/></button>)}
            {attached.length > 0 && <button type="button" onClick={() => setAttached([])}>Use all files</button>}
          </div>}
          <form className={`prompt-box ${!canPrompt ? 'is-disabled' : ''}`} onSubmit={event => { event.preventDefault(); submit(); }}>
            <textarea ref={input} aria-label="Debugging prompt" maxLength={maxPrompt} value={draft} disabled={!canPrompt}
              placeholder={canPrompt ? emptyOpenFile ? `Ask the agent to fill ${emptyOpenFile.path}…`
                : mode === 'debug' ? 'Paste a trace or ask about the code…' : 'Describe what you want to build…' : !live ? 'Waiting for the room connection…' :
                !inControl ? `${controller?.name ?? 'Your teammate'} has control.` : !availableSelection ? 'Reconnect your ChatGPT plan or choose another model.' : limitReached ? 'Room request limit reached.' : state?.failure ? 'Retry the response to continue.' : 'The assistant is responding…'}
              onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault(); submit();
                }
              }}/>
            <button className="send-button" aria-label="Send prompt" disabled={!canPrompt || !draft.trim()}><ArrowUp size={19}/></button>
          </form>
          <div className="composer-hint">
            {canPrompt ? 'Ctrl / ⌘ + Enter to send' : !live ? 'Sending is available when the room is live.' :
              !inControl ? 'You can follow the transcript until control is handed to you.' : !availableSelection ? 'Your ChatGPT plan is disconnected.' : limitReached ? 'Review the room limit to continue.' : state?.failure ? 'Retry uses the last prompt.' : 'One response can run at a time.'}
          </div>
        </div>
      </section>
    </div>
   </main>
  </>;
}

function Shell({ config, getToken, identity, signIn, account }: {
  config: Config; getToken: GetToken; identity: string; signIn?: ReactNode; account?: ReactNode;
}) {
  const [route, setRoute] = useState(roomRoute);
  const [access, setAccess] = useState(() => route.invite ? null : storedAccess(route.room, identity));
  const [selectedPlan, setSelectedPlan] = useState<Plan>();
  const [showPlans, setShowPlans] = useState(() => new URLSearchParams(location.search).has('plans'));
  const [showAI, setShowAI] = useState(false);
  useEffect(() => {
    const onPop = () => {
      const next = roomRoute();
      setRoute(next);
      setAccess(next.invite ? null : storedAccess(next.room, identity));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [identity]);
  function activateSeat(value: Access) {
    rememberAccess(value, identity);
    if (!route.room) history.pushState(null, '', `/room/${value.room}`);
    else if (route.invite) history.replaceState(null, '', `/room/${value.room}`);
    setRoute({ room: value.room, invite: false });
    setAccess(value);
  }
  async function enter(name: string) {
    const endpoint = route.room ? `/api/rooms/${encodeURIComponent(route.room)}/join` : '/api/rooms';
    activateSeat(await api<Access>(endpoint, await getToken(), { name }));
  }
  const inRoom = Boolean(access && !signIn);
  const home = !route.room && !inRoom;
  const savedSeat = route.invite && !signIn ? storedAccess(route.room, identity) : null;
  const billingReturn = route.room ? location.pathname : '/#plans';
  const closeBilling = () => {
    setShowPlans(false);
    history.replaceState(null, '', billingReturn);
  };
  const pricing = config.clerkBilling && <ClerkPlanCards returnUrl={billingReturn}/>;
  if (config.clerkBilling && showPlans) {
    return <main className="billing-page">
      <div className="billing-page-header">
        <Brand/>
        <div className="billing-page-actions">
          <button className="secondary" onClick={closeBilling}>Back to {route.room ? 'room' : 'home'}</button>
          {account && <div className="navbar-account">{account}</div>}
        </div>
      </div>
      <h1>TraceTogether plans</h1>
      <p>The room owner’s plan sets the shared allowance for AI requests.</p>
      <ClerkPlanCards returnUrl={billingReturn} onFree={closeBilling}/>
    </main>;
  }
  return <div className={inRoom ? 'app-shell room-shell' : home ? 'app-shell home-shell' : 'app-shell'}>
    {access && !signIn ? <RoomView key={access.participantId} access={access} getToken={getToken} config={config} account={account}
      showPlans={() => setShowPlans(true)}/>
      : <>
        <Topbar account={account} home={home} showPlans={() => setShowPlans(true)} showAI={() => setShowAI(true)}/>
        {showAI && <ConnectAI config={config} close={() => setShowAI(false)} entryTarget={home ? '#create-room' : '#room-entry'}/>}
        <Entry key={route.room} room={route.room} submit={enter} signIn={signIn} getToken={getToken}
        resume={savedSeat ? () => activateSeat(savedSeat) : undefined} accountAlreadyJoined={Boolean(savedSeat && config.clerkKey)}
        pricing={pricing} onPlans={plan => { setSelectedPlan(plan); setShowPlans(true); }}/>
      </>}
    {showPlans && <Plans selected={selectedPlan} config={config} getToken={getToken} close={() => {
      setSelectedPlan(undefined); setShowPlans(false);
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
    signIn={signIn} account={isSignedIn
      ? <UserButton appearance={{ elements: { userButtonAvatarBox: { width: 32, height: 32 } } }}/>
      : <SignInButton mode="modal" fallbackRedirectUrl={location.href} signUpFallbackRedirectUrl={location.href}>
        <button className="primary navbar-login">Log in</button>
      </SignInButton>}/>;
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
