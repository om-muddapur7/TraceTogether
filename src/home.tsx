import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowLeftRight, ArrowRight, ArrowUpRight, Braces, Check, FileCode2, FolderOpen, History, Terminal, Users } from 'lucide-react';
import { planLimits } from './protocol';
import './home.css';

export const plans = [
  { id: 'free', name: 'Free', price: 'Free', benefit: 'Good for tracing a bug and checking a first fix.' },
  { id: 'pro', name: 'Pro', price: 'Paid plan', benefit: 'More room for follow-up questions and reviewing proposed edits.' },
  { id: 'studio', name: 'Studio', price: 'Paid plan', benefit: 'The highest allowance for multiple debugging and build passes in one room.' },
] as const;

export function SharedPlanFeatures() {
  return <div className="shared-plan-features">
    <h3>Included in every plan</h3>
    <ul>
      <li><Check size={15} aria-hidden="true"/> Two-person rooms with live AI responses and control handoff</li>
      <li><Check size={15} aria-hidden="true"/> Debug and Build modes with proposed edits you can review</li>
      <li><Check size={15} aria-hidden="true"/> File and folder import, version history, and ZIP export</li>
    </ul>
  </div>;
}

export function PlanBenefits() {
  return <div className="plan-benefits">
    <h3>Compare room allowances</h3>
    <div className="plan-benefit-grid">
      {plans.map(plan => <article key={plan.id}>
        <h4>{plan.name}</h4>
        <strong>{planLimits[plan.id]} AI requests per room</strong>
        <p>{plan.benefit}</p>
      </article>)}
    </div>
    <SharedPlanFeatures/>
  </div>;
}

const github = 'https://github.com/om-muddapur7';
const linkedin = 'https://www.linkedin.com/in/om-muddapur-aa56a525b/';

function RoomPreview() {
  return <figure className="room-preview">
    <figcaption className="preview-top">
      <span><Braces size={16}/> web-store / debugging room</span>
      <span className="preview-live"><i/> Shared session</span>
    </figcaption>
    <div className="preview-surface">
      <div className="preview-editor">
        <div className="preview-tree">
          <span><FolderOpen size={14}/> web-store</span>
          <span><FileCode2 size={13}/> ProductList.tsx</span>
          <span><FileCode2 size={13}/> products.ts</span>
        </div>
        <div className="preview-buffer">
          <div className="preview-file"><FileCode2 size={15}/> ProductList.tsx</div>
          <pre aria-label="Example code fix"><code><span className="preview-line"><span>17</span><span><b>function</b> ProductList({'{ data }'}) {'{'}</span></span>{'\n'}<span className="preview-line"><span>18</span><span><b>const</b> products = <em>data</em>?.products ?? [];</span></span>{'\n'}<span className="preview-line"><span>19</span><span><b>return</b> products.<em>map</em>(renderProduct);</span></span>{'\n'}<span className="preview-line"><span>20</span><span>{'}'}</span></span></code></pre>
        </div>
      </div>
      <div className="preview-reply">
        <span className="preview-agent-icon"><Terminal size={16}/></span>
        <div><strong>Debug agent</strong><p>The first render runs before the data arrives. Default to an empty list before calling <code>map</code>.</p></div>
      </div>
    </div>
    <div className="preview-people">
      <span><span className="preview-avatar">A</span><span>Alex <small>In control</small></span></span>
      <ArrowLeftRight size={16} aria-hidden="true"/>
      <span><span className="preview-avatar">S</span><span>Sam <small>Online</small></span></span>
    </div>
  </figure>;
}

function Features() {
  return <section className="home-section" id="about" aria-labelledby="about-title">
    <header className="section-intro">
      <h2 id="about-title">Inside the workspace</h2>
      <p>Bring your project and a teammate. Keep the conversation, code, and proposed fixes in the same workspace.</p>
    </header>
    <div className="feature-grid">
      <article className="feature-card" id="models">
        <span className="feature-icon"><Terminal size={20}/></span>
        <h3>Choose your AI model</h3>
        <p>Connect an eligible ChatGPT account in a supported local room, or choose OpenAI API, Gemini, or Claude when the server is configured. Demo works without a key.</p>
      </article>
      <article className="feature-card">
        <span className="feature-icon"><Users size={20}/></span>
        <h3>Debug and build together</h3>
        <p>Invite a teammate, see who's online, and follow the same live response. Switch between Debug and Build, then hand off control when it's their turn.</p>
      </article>
      <article className="feature-card">
        <span className="feature-icon"><FolderOpen size={20}/></span>
        <h3>Import files or a folder</h3>
        <p>Open individual files or bring in a whole project folder. Include all saved files in a prompt or narrow the context to the files you select.</p>
      </article>
      <article className="feature-card">
        <span className="feature-icon"><History size={20}/></span>
        <h3>Save, review, and export</h3>
        <p>Review proposed edits before applying them, save changes to the shared workspace, restore earlier versions, and export the project as a ZIP.</p>
      </article>
    </div>
    <article className="usage-band" aria-labelledby="usage-title">
      <div>
        <h3 id="usage-title">Take turns. Keep your own limits.</h3>
        <p>Aim for a 50/50 workload by handing off control. When you choose a ChatGPT plan model, each request uses the controller’s own allowance. Adjust your app cap and check when it resets in your ChatGPT account.</p>
        <a className="home-text-link" href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">Manage ChatGPT usage <ArrowUpRight size={15}/></a>
      </div>
      <div className="usage-split" aria-label="Example 50/50 share of the workload">
        <div><span>You</span><span>Teammate</span></div>
        <div className="split-meter" aria-hidden="true"><span>50%</span><span>50%</span></div>
        <p>Example workload split</p>
      </div>
    </article>
  </section>;
}

export function Home({ entry, onPlans, pricing }: { entry: ReactNode; pricing?: ReactNode; onPlans: (plan: "pro" | "studio") => void }) {
  return <>
    <main className="home-main" id="home">
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-lead">
          <h1 id="home-title">Two developers.<br/><em>One workspace.</em></h1>
          <p>Bring a teammate, your code, and an AI agent into the same room. Trace the bug together and ship the fix.</p>
          {entry}
        </div>
        <RoomPreview/>
      </section>
      <div className="home-providers" aria-label="Supported AI options">
        <a href="#about" className="home-text-link">Explore the workspace <ArrowDownRight size={16}/></a>
        <ul><li>ChatGPT plan</li><li>OpenAI API</li><li>Gemini</li><li>Claude</li><li>Demo</li></ul>
      </div>
      <Features/>
      <section className="home-section home-plans" id="plans" aria-labelledby="home-plans-title">
        <header className="section-intro">
          <h2 id="home-plans-title">Room plans</h2>
          <p>The room owner’s TraceTogether plan sets the request limit for both seats. Your model provider’s usage limits also apply.</p>
        </header>
        {pricing || <div className="home-plan-grid">
          {plans.map(plan => <article key={plan.id} className="home-tier">
            <h3>{plan.name}</h3>
            <div className="tier-limit"><strong>{planLimits[plan.id]}</strong><span>AI requests per room</span></div>
            <p>{plan.benefit}</p>
            <div className="tier-price"><Check size={15}/>{plan.id === 'free' ? 'No checkout required' : plan.price}</div>
            {plan.id === 'free' ? <a className="secondary" href="#create-room">Start free <ArrowRight size={15}/></a>
              : <button className="primary" aria-label={`Subscribe to ${plan.name}`} onClick={() => onPlans(plan.id)}>Subscribe <ArrowRight size={15}/></button>}
          </article>)}
        </div>}
        {pricing ? <PlanBenefits/> : <SharedPlanFeatures/>}
      </section>
    </main>
    <footer className="home-footer" id="creator">
      <div className="footer-about">
        <h2>Built by Om R Muddapur</h2>
        <p>I’m a full-stack developer from India working on web applications and AI.</p>
      </div>
      <nav aria-label="Creator links">
        <a href={github} target="_blank" rel="noopener noreferrer">GitHub <ArrowUpRight size={14}/></a>
        <a href={linkedin} target="_blank" rel="noopener noreferrer">LinkedIn <ArrowUpRight size={14}/></a>
        <a href={`${github}/TraceTogether`} target="_blank" rel="noopener noreferrer">Source code <ArrowUpRight size={14}/></a>
      </nav>
    </footer>
  </>;
}
