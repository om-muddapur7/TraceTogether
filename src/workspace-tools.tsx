import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffLines } from 'diff';
import { X } from 'lucide-react';
import type { Action, ProjectFile, RoomUsage } from './protocol';

export function Dialog({ title, close, children, className = 'workspace-dialog' }: {
  title: string; close: () => void; children: ReactNode; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className={`plan-dialog ${className}`} aria-label={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-title"><h2>{title}</h2>
      <button className="icon-button" aria-label={`Close ${title.toLowerCase()}`} onClick={close}><X size={19}/></button></div>
    {children}
  </dialog>;
}

export function LineDiff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => {
    let oldLine = 0;
    let newLine = 0;
    const parts = diffLines(before, after, { timeout: 250 });
    return parts?.flatMap(part => part.value.replace(/\n$/, '').split('\n').map(text => ({
      text,
      old: part.added ? null : ++oldLine,
      new: part.removed ? null : ++newLine,
      kind: part.added ? 'addition' : part.removed ? 'deletion' : '',
    })));
  }, [before, after]);
  if (before === after) return <p className="quiet-note">No line changes.</p>;
  if (!lines) return <pre className="diff-fallback">{after}</pre>;
  return <div className="line-diff" role="region" aria-label="Line by line diff" tabIndex={0}>
    {lines.map((line, index) => <div className={`diff-line ${line.kind}`} key={index}>
      <span>{line.old}</span><span>{line.new}</span><span>{line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '−' : ''}</span>
      <code>{line.text}</code>
    </div>)}
  </div>;
}

export function download(blob: Blob, filename: string) {
  const uri = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = uri;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(uri), 60_000);
}

export async function exportWorkspace(name: string, files: ProjectFile[]) {
  const { zipSync, strToU8 } = await import('fflate');
  const entries = Object.create(null) as Record<string, Uint8Array>;
  for (const file of files) entries[file.path] = strToU8(file.text);
  const filename = name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '') || 'tracetogether-project';
  download(new Blob([new Uint8Array(zipSync(entries, { level: 4 }))], { type: 'application/zip' }), `${filename}.zip`);
}

export function ContextControls({ files, attached, usage, canManage, close, send }: {
  files: ProjectFile[]; attached: string[]; usage: RoomUsage; canManage: boolean; close: () => void;
  send: (action: Action) => boolean;
}) {
  const listed = attached.length ? files.filter(file => attached.includes(file.path)) : files;
  const [limit, setLimit] = useState(String(usage.limit));
  useEffect(() => { setLimit(String(usage.limit)); }, [usage.limit]);
  return <Dialog title="Context and limits" close={close}>
    <div className="tools-columns">
      <section>
        <h3>Files in context</h3>
        <p className="quiet-note">{listed.length} saved {listed.length === 1 ? 'file' : 'files'} · {listed.reduce((sum, file) => sum + file.text.length, 0).toLocaleString()} characters</p>
        <p className="quiet-note">File-generation requests may also include the target file.</p>
        <ul className="context-file-list">
          {listed.map(file => <li key={file.path}><code>{file.path}</code><span>{file.text.length.toLocaleString()} chars</span></li>)}
        </ul>
      </section>
      <section>
        <h3>Room usage</h3>
        <p className="quiet-note">{usage.used} of {usage.limit} requests used · {usage.tier.charAt(0).toUpperCase() + usage.tier.slice(1)} plan</p>
        <progress value={Math.min(usage.used, usage.limit)} max={usage.limit} aria-label="AI request usage"/>
        <p className="quiet-note">Each submitted prompt or retry counts as one request.</p>
        {canManage && <form className="usage-form" onSubmit={event => {
          event.preventDefault();
          const next = Number(limit);
          if (Number.isInteger(next) && next >= 1 && next <= usage.ceiling) send({ type: 'set-limit', limit: next });
        }}>
          <label htmlFor="room-limit">Room request limit</label>
          <input id="room-limit" type="number" value={limit} min={1} max={usage.ceiling} required onChange={event => setLimit(event.target.value)}/>
          <button className="primary">Save limit</button>
          {usage.customized && <button type="button" className="text-button" onClick={() => send({ type: 'set-limit', limit: null })}>Use plan limit</button>}
        </form>}
      </section>
    </div>
  </Dialog>;
}
