import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronRight, CodeXml, Download, File, FilePlus2, FolderOpen, History, Pencil, Save, Upload, X } from 'lucide-react';
import { CodeEditor } from './editor';
import { Dialog, download, exportWorkspace, LineDiff } from './workspace-tools';
import {
  maxContextFiles, maxFiles, maxFileSize, maxProjectSize, validFilePath,
  type Action, type ProjectFile, type ProposedEdit, type RoomState,
} from './protocol';

type Draft = { text: string; version: number };
type Review = { edit: ProposedEdit; messageId: string; index: number };
type Props = {
  storageKey: string;
  project?: RoomState['project']; editable: boolean; attached: string[];
  setAttached: (files: string[]) => void; send: (action: Action) => boolean;
  report: (message: string) => void; review: Review | null; closeReview: () => void;
  onOpenFileChange: (path: string | undefined) => void;
  generateForFile?: (path: string) => void;
  history?: { path: string; versions: ProjectFile[] };
};
const emptyProject: RoomState['project'] = { name: 'Untitled project', files: [] };
const shortName = (path: string) => path.split('/').at(-1)!;
type LocalWorkspace = { drafts: Record<string, Draft>; tabs: string[]; selected: string };
const copyDrafts = (drafts?: Record<string, Draft>): Record<string, Draft> => Object.assign(Object.create(null), drafts);
function restoreWorkspace(key: string): LocalWorkspace {
  const drafts = copyDrafts();
  try {
    const stored: Partial<LocalWorkspace> | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    const tabs = Array.isArray(stored?.tabs) ? stored.tabs.filter(path => typeof path === 'string' && validFilePath(path)) : [];
    for (const [path, draft] of Object.entries(stored?.drafts ?? {})) {
      if (validFilePath(path) && draft && typeof draft.text === 'string' && Number.isSafeInteger(draft.version)) {
        drafts[path] = draft;
      }
    }
    return { drafts, tabs, selected: tabs.includes(stored?.selected ?? '') ? stored!.selected! : '' };
  } catch {
    return { drafts, tabs: [], selected: '' };
  }
}
const ignoredFolders = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__']);
const looksPrivate = /^(?:\.env(?:\.(?!example$|sample$|template$).+)?|\.npmrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx))$/i;
const unsupportedText = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
type FolderNode = { path: string; folders: Map<string, FolderNode>; files: ProjectFile[] };
function folderTree(files: ProjectFile[]): FolderNode {
  const root: FolderNode = { path: '', folders: new Map(), files: [] };
  for (const file of files) {
    let parent = root;
    for (const part of file.path.split('/').slice(0, -1)) {
      let folder = parent.folders.get(part);
      if (!folder) {
        folder = { path: parent.path ? `${parent.path}/${part}` : part, folders: new Map(), files: [] };
        parent.folders.set(part, folder);
      }
      parent = folder;
    }
    parent.files.push(file);
  }
  return root;
}
const languages: Record<string, string> = {
  tsx: 'TypeScript JSX', ts: 'TypeScript', jsx: 'JavaScript JSX', js: 'JavaScript',
  mjs: 'JavaScript', json: 'JSON', py: 'Python', css: 'CSS', html: 'HTML', md: 'Markdown',
};
const languageName = (path: string) => languages[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'Plain text';

function EditReview({ review, file, editable, hasDraft, close, send }: {
  review: Review; file?: ProjectFile; editable: boolean; hasDraft: boolean; close: () => void;
  send: Props['send'];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requested = useRef(false);
  const base = review.edit.version;
  const alreadyApplied = Boolean(file && file.text === review.edit.text && file.version !== base);
  const stale = base === null ? Boolean(file) : file?.version !== base;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (requested.current && alreadyApplied) close();
  }, [alreadyApplied, close]);
  return <dialog ref={dialog} className="plan-dialog edit-dialog" aria-labelledby="review-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-title"><h2 id="review-title">Review change</h2><button className="icon-button" aria-label="Close review" onClick={close}><X size={19}/></button></div>
    <p><code>{review.edit.path}</code></p>
    <LineDiff before={file?.text ?? ''} after={review.edit.text}/>
    <div className="review-actions">
      <span role="status">{alreadyApplied ? 'Already applied' : stale ? 'The base file changed. Request a new proposal.'
        : hasDraft ? 'Save or discard your local draft first.' : !editable ? 'Only the controller can apply this.' : ''}</span>
      <button className="primary" disabled={!editable || stale || hasDraft} onClick={() => {
        requested.current = send({ type: 'apply', messageId: review.messageId, index: review.index });
      }}><Check size={16}/> Apply change</button>
    </div>
  </dialog>;
}

function FileHistory({ file, versions, canRestore, close, restore }: {
  file: ProjectFile; versions: ProjectFile[] | undefined; canRestore: boolean; close: () => void;
  restore: (version: number) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const version = versions?.find(item => item.version === selected)
    ?? versions?.find(item => item.version < file.version);
  return <Dialog title="File history" close={close}>
    <p><code>{file.path}</code></p>
    {!versions ? <p role="status">Loading history…</p> : <>
      <label className="history-select">Version<select value={version?.version ?? file.version}
        onChange={event => setSelected(Number(event.target.value))}>
        {versions.map(item => <option key={item.version} value={item.version}>
          Version {item.version}{item.version === file.version ? ' (current)' : ''}
        </option>)}
      </select></label>
      {version && version.version !== file.version
        ? <LineDiff before={file.text} after={version.text}/>
        : <p className="quiet-note">Choose an earlier revision to compare it with the current file.</p>}
      <div className="review-actions">
        <p className="quiet-note">Restoring adds a new version to history.</p>
        <button className="primary" disabled={!version || version.version === file.version || !canRestore}
          onClick={() => { if (version) restore(version.version); }}>Restore version</button>
      </div>
    </>}
  </Dialog>;
}

export function Project({
  storageKey, project = emptyProject, editable, attached, setAttached, send, report, review, closeReview,
  onOpenFileChange, generateForFile, history,
}: Props) {
  const [restored] = useState(() => restoreWorkspace(storageKey));
  const [selected, setSelected] = useState(restored.selected);
  const [tabs, setTabs] = useState(restored.tabs);
  const [drafts, setDrafts] = useState(restored.drafts);
  const [localSaveFailed, setLocalSaveFailed] = useState(false);
  const [form, setForm] = useState<'file' | 'project' | null>(null);
  const [name, setName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState('');
  const [historyPath, setHistoryPath] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const pendingSaves = useRef(new Map<string, Draft>());
  const upload = useRef<HTMLInputElement>(null);
  const folderUpload = useRef<HTMLInputElement>(null);
  const tree = useMemo(() => folderTree(project.files), [project.files]);
  const file = project.files.find(item => item.path === selected);
  const draft = file ? drafts[file.path] : undefined;
  const conflict = Boolean(draft && file && draft.version !== file.version && draft.text !== file.text);
  const dirty = Boolean(draft && file && draft.text !== file.text);
  useEffect(() => { onOpenFileChange(file?.path); }, [file?.path, onOpenFileChange]);
  const open = (path: string) => {
    setSelected(path);
    setTabs(current => current.includes(path) ? current : [...current, path]);
  };
  useLayoutEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ drafts, selected, tabs }));
      setLocalSaveFailed(false);
    } catch {
      setLocalSaveFailed(true);
    }
  }, [storageKey, drafts, selected, tabs]);
  useEffect(() => {
    const submittedSaves = new Map(pendingSaves.current);
    for (const { path, version } of project.files) {
      const submitted = submittedSaves.get(path);
      if (submitted && submitted.version !== version) pendingSaves.current.delete(path);
    }
    setDrafts(current => {
      const next = copyDrafts(current);
      let changed = false;
      for (const { path, version, text } of project.files) {
        const submitted = submittedSaves.get(path);
        if (!current[path] || current[path].version === version) continue;
        if (current[path].text === text) {
          delete next[path];
          changed = true;
        } else if (submitted?.text === text && submitted.version + 1 === version) {
          next[path] = { ...current[path], version };
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [project.files]);
  function closeTab(path: string) {
    const remaining = tabs.filter(tab => tab !== path);
    setTabs(remaining);
    if (selected === path) setSelected(remaining.at(-1) ?? '');
  }
  function toggleAttachment(path: string) {
    if (attached.includes(path)) setAttached(attached.filter(item => item !== path));
    else if (attached.length < maxContextFiles) setAttached([...attached, path]);
  }
  function showForm(kind: 'file' | 'project') {
    setName(kind === 'project' && project.name !== emptyProject.name ? project.name : '');
    setForm(kind);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) return;
    if (form === 'file' && !validFilePath(nextName)) {
      report('Enter a relative file path, such as src/index.ts.');
      return;
    }
    const sent = form === 'file'
      ? send({ type: 'import', files: [{ path: nextName, text: '' }] })
      : send({ type: 'project', name: nextName });
    if (sent) {
      if (form === 'file') open(nextName);
      setForm(null);
    }
  }
  async function importFiles(input: HTMLInputElement, folder: boolean) {
    const files = Array.from(input.files ?? []);
    if (!files.length || importing) return;
    input.value = '';
    setImportNote('');
    setImporting(true);
    try {
      const eligible = files.flatMap(file => {
        const path = folder ? file.webkitRelativePath : file.name;
        const directories = path.split('/').slice(0, -1);
        return validFilePath(path) && !directories.some(part => ignoredFolders.has(part.toLowerCase())) &&
          !looksPrivate.test(file.name) && file.size <= maxFileSize * 4 ? [{ file, path }] : [];
      });
      const values: { path: string; text: string }[] = [];
      let characters = project.files.reduce((total, item) => total + item.text.length, 0);
      for (const { file, path } of eligible) {
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
        catch { continue; }
        if (text.length > maxFileSize || unsupportedText.test(text)) continue;
        characters += text.length;
        values.push({ path, text });
        if (values.length + project.files.length > maxFiles || characters > maxProjectSize) {
          throw new Error(`This import would exceed the workspace limit of ${maxFiles} files or ${maxProjectSize.toLocaleString('en-US')} characters. Choose a smaller source folder.`);
        }
      }
      if (!values.length) throw new Error('No supported source files found. Choose UTF-8 text files or a source folder.');
      if (send({ type: 'import', files: values })) {
        open(values[0].path);
        const skipped = files.length - values.length;
        if (skipped) setImportNote(`Skipped ${skipped} dependency, build, credential, binary, or oversized entries.`);
      }
    } catch (error) { report(error instanceof Error ? error.message : 'Import failed. Choose UTF-8 text files.'); }
    finally { setImporting(false); }
  }
  function save() {
    if (!editable || !file || !dirty || !draft || conflict) return;
    if (draft.text.length > maxFileSize) {
      report('This file exceeds the workspace character limit.');
      return;
    }
    if (send({ type: 'save', path: file.path, text: draft.text, version: draft.version })) {
      pendingSaves.current.set(file.path, draft);
    }
  }
  function downloadFile() {
    if (!file) return;
    download(new Blob([draft?.text ?? file.text], { type: 'text/plain;charset=utf-8' }), shortName(file.path));
  }
  async function downloadProject() {
    setExporting(true);
    try { await exportWorkspace(project.name, project.files); }
    catch { report('Could not export the workspace. Try again.'); }
    finally { setExporting(false); }
  }
  function renderFolder(node: FolderNode) {
    return <>
      {[...node.folders].map(([name, folder]) => <details key={folder.path} className="file-folder" open>
        <summary title={folder.path}><FolderOpen size={13}/><span>{name}</span></summary>
        <div>{renderFolder(folder)}</div>
      </details>)}
      {node.files.map(item => <div className={`file-row ${file?.path === item.path ? 'selected' : ''}`} key={item.path}>
        <button className="file-select" aria-label={`Open ${item.path}`} title={item.path} onClick={() => open(item.path)}>
          <File size={13}/><span>{shortName(item.path)}</span>
        </button>
        <input type="checkbox" title="Limit the next prompt to selected files" aria-label={`Attach ${item.path}`}
          disabled={!attached.includes(item.path) && attached.length >= maxContextFiles}
          checked={attached.includes(item.path)} onChange={() => toggleAttachment(item.path)}/>
      </div>)}
    </>;
  }
  return <>
    <aside className="project-panel" aria-label="Project files">
      <div className="panel-header">
        <span><FolderOpen size={16}/> Explorer</span>
        <div className="panel-tools">
          <button className="icon-button" title="New file" aria-label="New file" disabled={!editable} onClick={() => showForm('file')}><FilePlus2 size={15}/></button>
          <button className="icon-button" title="Import files" aria-label="Import files" disabled={!editable || importing} onClick={() => upload.current?.click()}><Upload size={15}/></button>
          <button className="icon-button" title="Import folder" aria-label="Import folder" disabled={!editable || importing} onClick={() => folderUpload.current?.click()}><FolderOpen size={15}/></button>
        </div>
      </div>
      <input className="visually-hidden" type="file" aria-label="Select project files" tabIndex={-1} multiple
        ref={upload} onChange={event => void importFiles(event.currentTarget, false)}/>
      <input className="visually-hidden" type="file" aria-label="Select project folder" tabIndex={-1}
        {...{ webkitdirectory: '' }} multiple ref={folderUpload} onChange={event => void importFiles(event.currentTarget, true)}/>
      <div className="project-name">
        <FolderOpen size={15}/><strong title={project.name}>{project.name}</strong>
        <button className="icon-button" title="Name project" aria-label="Name project" disabled={!editable} onClick={() => showForm('project')}><Pencil size={13}/></button>
      </div>
      {form && <form className="project-form" onSubmit={submit}>
        <label htmlFor="project-input">{form === 'file' ? 'File path' : 'Project name'}</label>
        <input id="project-input" value={name} maxLength={form === 'file' ? 240 : 64}
          placeholder={form === 'file' ? 'src/main.ts' : 'My project'} onChange={event => setName(event.target.value)} autoFocus required
          onKeyDown={event => { if (event.key === 'Escape') setForm(null); }}/>
        <div><button className="secondary" type="button" onClick={() => setForm(null)}>Cancel</button>
          <button className="primary" disabled={!editable}>{form === 'file' ? 'Create' : 'Save name'}</button></div>
      </form>}
      <div className="file-list" role="region" aria-label="File list" tabIndex={0}>
        {!project.files.length && <p>No files yet</p>}
        {renderFolder(tree)}
      </div>
      {(importing || importNote) && <p className="import-note" role="status">{importing ? 'Reading selected files…' : importNote}</p>}
      <div className="explorer-footer"><button className="text-button" disabled={!project.files.length || exporting}
        onClick={() => void downloadProject()}><Download size={14}/> {exporting ? 'Exporting…' : 'Export project ZIP'}</button></div>
    </aside>
    <section className="editor-panel" aria-label="Project editor">
      <div className="file-tabs" aria-label="Open files">
        {tabs.length === 0 && <span className="editor-strip-label">Editor</span>}
        {tabs.map(path => <div className={`file-tab ${selected === path ? 'selected' : ''}`} key={path}>
          <button aria-pressed={selected === path} onClick={() => open(path)} title={path}><File size={13}/>{shortName(path)}
            {drafts[path] && <span className="unsaved-dot"/>}</button>
          <button aria-label={`Close ${path}`} onClick={() => closeTab(path)}><X size={13}/></button>
        </div>)}
      </div>
      {file ? <>
        <div className="editor-toolbar">
          <span>{file.path.split('/').map((piece, index) => <span key={index}>{index > 0 && <ChevronRight size={12}/>} {piece}</span>)}</span>
          <div className="editor-tools">
            <button className="text-button" aria-label="File history" title="File history" onClick={() => {
              if (send({ type: 'history', path: file.path })) setHistoryPath(file.path);
            }}><History size={14}/> <span>History</span></button>
            {!file.text.trim() && !dirty && generateForFile && <button className="text-button" aria-label="Generate code for this file"
              title="Generate code for this file" onClick={() => generateForFile(file.path)}><CodeXml size={14}/> <span>Generate code</span></button>}
            <button className="text-button" aria-label="Save to device" title="Download this file to your device" onClick={downloadFile}><Download size={14}/> <span>Download</span></button>
            <button className="text-button" aria-label="Save file" title="Save changes to the room" disabled={!editable || !dirty || conflict} onClick={save}><Save size={14}/> <span>Save</span></button>
          </div>
        </div>
        {conflict && <div className="editor-warning" role="alert">The saved file changed. Your draft is still open.
          <button className="text-button" onClick={() => setDrafts(current => {
            const next = copyDrafts(current); delete next[file.path]; return next;
          })}>Discard draft</button></div>}
        <CodeEditor key={file.path} path={file.path} value={draft?.text ?? file.text} editable={editable} onSave={save}
          onChange={text => setDrafts(current => {
            const next = copyDrafts(current);
            if (text === file.text) delete next[file.path];
            else next[file.path] = { text, version: current[file.path]?.version ?? file.version };
            return next;
          })}/>
        <footer className="editor-status"><span>{dirty
          ? localSaveFailed ? 'Browser storage unavailable. Download a copy.' : 'Saved on this browser'
          : 'Saved to room'}</span><span>{languageName(file.path)} · UTF-8</span></footer>
      </> : <div className="editor-empty">
        <CodeXml size={36} strokeWidth={1.35}/>
        <h2>{project.files.length ? 'Open a file' : 'Start a project'}</h2>
        <p>{project.files.length ? 'Choose a file from the explorer.' : 'Create a file, import a folder, or use the Build agent to draft a starting point.'}</p>
        {!project.files.length && editable && <div>
          <button className="primary" onClick={() => showForm('file')}><FilePlus2 size={16}/> New file</button>
          <button className="secondary" onClick={() => folderUpload.current?.click()}><FolderOpen size={16}/> Import folder</button>
        </div>}
      </div>}
    </section>
    {review && <EditReview key={`${review.messageId}:${review.index}`} review={review}
      file={project.files.find(item => item.path === review.edit.path)} editable={editable}
      hasDraft={Boolean(drafts[review.edit.path])} close={closeReview} send={send}/>}
    {file && historyPath === file.path && <FileHistory key={file.path} file={file}
      versions={history?.path === file.path ? history.versions : undefined} canRestore={editable && !dirty}
      close={() => setHistoryPath(undefined)} restore={version => {
        if (send({ type: 'restore', path: file.path, version, currentVersion: file.version })) setHistoryPath(undefined);
      }}/>}
  </>;
}
