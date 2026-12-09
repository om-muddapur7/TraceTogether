import { ArrowRight, ArrowUpRight, Bot, CodeXml, Terminal } from 'lucide-react';
import type { ChatGPTStatus, Config } from './protocol';
import { Dialog } from './workspace-tools';

export const chatgptUsage = 'https://chatgpt.com/settings/usage';

const apiProviders = [
  { id: 'gemini', name: 'Gemini', setup: { url: 'https://aistudio.google.com/apikey', label: 'Open Google AI Studio',
    description: 'Gemini API usage comes from a Google Cloud project. Google AI plan usage stays in supported Google apps.' } },
  { id: 'claude', name: 'Claude', setup: { url: 'https://platform.claude.com/settings/keys', label: 'Open Claude Console',
    description: 'TraceTogether uses a Claude Console API account with separate usage and billing.' } },
  { id: 'openai', name: 'OpenAI API', documentation: 'https://developers.openai.com/api/docs/quickstart' },
] as const;

type RoomConnection = {
  status: ChatGPTStatus;
  live: boolean;
  connect: () => void;
  disconnect: () => void;
  choose: (provider: string) => void;
};

export function ConnectAI({ config, close, room, entryTarget = '#create-room' }: {
  config: Config; close: () => void; room?: RoomConnection; entryTarget?: string;
}) {
  const connected = Boolean(room?.status.models.length);
  return <Dialog title="Connect AI" className="connect-ai-dialog" close={close}>
    <p>Connect your ChatGPT plan or choose a developer API for this room.</p>
    <div className="ai-provider-list">
      <section className="ai-provider">
        <span className="ai-provider-icon"><Bot size={19}/></span>
        <div className="ai-provider-body">
          <div className="ai-provider-title"><h3>ChatGPT plan</h3>
            <span className={connected ? 'ai-ready' : ''}>{connected ? 'Connected' : config.chatgptPlan ? 'Sign in with ChatGPT' : 'Local preview only'}</span>
          </div>
          <p>{connected ? 'Your eligible models are ready in this seat.' : config.chatgptPlan
            ? 'Approve use of your plan with OpenAI, then return here automatically.'
            : 'ChatGPT plan authorization is available in a supported local room.'}</p>
          {room?.status.error && <p className="ai-connection-error">{room.status.error}</p>}
          {config.chatgptPlan && <div className="ai-provider-actions">
            {connected && room ? <>
              <button className="primary" onClick={() => room.choose(`chatgpt:${room.status.models[0].id}`)}>Use ChatGPT <ArrowRight size={14}/></button>
              <a className="text-button" href={chatgptUsage} target="_blank" rel="noopener noreferrer">Manage usage <ArrowUpRight size={14}/></a>
              <button className="text-button" disabled={!room.live} onClick={room.disconnect}>Disconnect</button>
            </> : room ? <button className="primary" disabled={!room.live} onClick={room.connect}>Continue with ChatGPT <ArrowRight size={14}/></button>
              : <a className="primary" href={entryTarget} onClick={close}>Open a room to connect <ArrowRight size={14}/></a>}
          </div>}
        </div>
      </section>
      {apiProviders.map(provider => {
        const model = config.models.find(item => item.id === provider.id && item.available);
        return <section className="ai-provider" key={provider.id}>
          <span className="ai-provider-icon"><CodeXml size={18}/></span>
          <div className="ai-provider-body">
            <div className="ai-provider-title"><h3>{provider.name}</h3><span className={model ? 'ai-ready' : ''}>{model ? 'Server API ready' : 'API setup required'}</span></div>
            {'setup' in provider && <p>{provider.setup.description}</p>}
            {model ? <p>{model.model}</p> : 'documentation' in provider && <p>Configure an API key and model on the TraceTogether server.</p>}
            <div className="ai-provider-actions">
              {'setup' in provider && <a className="secondary" href={provider.setup.url} rel="noreferrer">{provider.setup.label} <ArrowUpRight size={14}/></a>}
              {model && room && <button className="secondary" onClick={() => room.choose(provider.id)}>Use {provider.name} <ArrowRight size={14}/></button>}
              {!model && 'documentation' in provider && <a className="home-text-link" href={provider.documentation} target="_blank" rel="noopener noreferrer">API setup <ArrowUpRight size={14}/></a>}
            </div>
          </div>
        </section>;
      })}
    </div>
    <p className="quiet-note ai-demo-note"><Terminal size={16}/> Demo is available without a provider connection.</p>
  </Dialog>;
}
