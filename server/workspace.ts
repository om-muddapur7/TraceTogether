import type { DatabaseSync } from 'node:sqlite';
import {
  maxContextFiles, maxFileSize, maxFiles, maxProjectSize, validFilePath,
  type Agent, type Model, type ProjectFile, type ProposedEdit,
} from '../src/protocol.ts';

export class WorkspaceError extends Error {}
export type PromptContext = { agent: Agent; files: ProjectFile[]; model?: string };

function checkedFile(input: unknown) {
  if (!input || typeof input !== 'object') throw new WorkspaceError('Invalid file.');
  const { path, text } = input as Record<string, unknown>;
  if (typeof path !== 'string' || !validFilePath(path)) {
    throw new WorkspaceError('Enter a relative file path, such as src/index.ts.');
  }
  if (typeof text !== 'string' || text.length > maxFileSize || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
    throw new WorkspaceError(`“${path}” must be a text file with at most ${maxFileSize.toLocaleString('en-US')} characters.`);
  }
  return { path, text };
}

export function projectStore(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      room TEXT PRIMARY KEY REFERENCES rooms(id), name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS project_files (
      room TEXT NOT NULL REFERENCES rooms(id), path TEXT NOT NULL COLLATE NOCASE,
      text TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(room, path)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS prompt_context (
      id TEXT PRIMARY KEY REFERENCES messages(id), value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS assistant_meta (
      id TEXT PRIMARY KEY REFERENCES messages(id), value TEXT NOT NULL
    ) STRICT;
  `);
  const all = db.prepare('SELECT path, text, version FROM project_files WHERE room = ? ORDER BY path');
  const byPath = db.prepare('SELECT path, text, version FROM project_files WHERE room = ? AND path = ?');
  const list = (room: string) => all.all(room) as ProjectFile[];
  const getFile = (room: string, path: string) => byPath.get(room, path) as ProjectFile | undefined;
  const insert = db.prepare('INSERT INTO project_files(room, path, text, version) VALUES(?, ?, ?, 1)');
  const update = db.prepare('UPDATE project_files SET text = ?, version = version + 1 WHERE room = ? AND path = ?');
  const nameFor = db.prepare('SELECT name FROM projects WHERE room = ?');
  const readContext = db.prepare('SELECT value FROM prompt_context WHERE id = ?');
  const readMeta = db.prepare('SELECT value FROM assistant_meta WHERE id = ?');

  function checkLimits(files: { path: string; text: string }[]) {
    const paths = new Set(files.map(file => file.path.toLowerCase()));
    if (paths.size !== files.length || [...paths].some(path => {
      const parts = path.split('/');
      return parts.slice(1).some((_, index) => paths.has(parts.slice(0, index + 1).join('/')));
    })) throw new WorkspaceError('A file or folder already uses one of these paths.');
    if (files.length > maxFiles || files.reduce((sum, file) => sum + file.text.length, 0) > maxProjectSize) {
      throw new WorkspaceError(`This project can hold up to ${maxFiles} files and ${maxProjectSize.toLocaleString('en-US')} characters.`);
    }
  }

  function save(room: string, value: unknown, version: unknown) {
    const { path, text } = checkedFile(value);
    const current = getFile(room, path);
    if (version === null ? current : !current || version !== current.version) {
      throw new WorkspaceError('This file changed. Open its latest version before applying an edit.');
    }
    checkLimits([...list(room).filter(file => file.path !== current?.path), { path, text }]);
    if (current) update.run(text, room, path);
    else insert.run(room, path, text);
  }

  return {
    snapshot(room: string) {
      return { name: (nameFor.get(room)?.name as string | undefined) ?? 'Untitled project', files: list(room) };
    },
    rename(room: string, value: unknown) {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 64 || /[\x00-\x1f]/.test(value)) {
        throw new WorkspaceError('Enter a project name between 1 and 64 characters.');
      }
      db.prepare('INSERT INTO projects VALUES (?, ?) ON CONFLICT(room) DO UPDATE SET name = excluded.name').run(room, value.trim());
    },
    import(room: string, input: unknown) {
      if (!Array.isArray(input) || !input.length || input.length > maxFiles) throw new WorkspaceError('Choose files to import.');
      const incoming = input.map(checkedFile);
      transaction(() => {
        checkLimits([...list(room), ...incoming]);
        for (const file of incoming) insert.run(room, file.path, file.text);
      });
    },
    save,
    readContext(id: string): PromptContext | undefined {
      const row = readContext.get(id);
      return row && JSON.parse(row.value as string);
    },
    writeContext(id: string, context: PromptContext) {
      db.prepare('INSERT INTO prompt_context VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
        .run(id, JSON.stringify(context));
    },
    releaseContextFiles(id: string) {
      db.prepare("UPDATE prompt_context SET value = json_set(value, '$.files', json('[]')) WHERE id = ?").run(id);
    },
    readMeta(id: string): { agent: Agent; edits: ProposedEdit[] } | undefined {
      const row = readMeta.get(id);
      return row && JSON.parse(row.value as string);
    },
    writeMeta(id: string, agent: Agent, edits: ProposedEdit[]) {
      db.prepare('INSERT INTO assistant_meta VALUES (?, ?)').run(id, JSON.stringify({ agent, edits }));
    },
    context(room: string, input: unknown, fallback: Agent, models: Model[]): PromptContext {
      if (input !== undefined && (!input || typeof input !== 'object')) throw new WorkspaceError('Choose an agent and model.');
      const { provider, mode, files: paths } = (input ?? fallback) as Agent;
      if (!models.some(item => item.id === provider && item.available)) throw new WorkspaceError('That model is unavailable.');
      if ((mode !== 'debug' && mode !== 'build') || !Array.isArray(paths) || paths.length > maxContextFiles ||
          paths.some(path => typeof path !== 'string') || new Set(paths).size !== paths.length) {
        throw new WorkspaceError('Choose a valid agent and up to four workspace files.');
      }
      if (!paths.length) return { agent: { provider, mode, files: [] }, files: list(room) };
      const files = paths.map(path => getFile(room, path));
      if (files.some(file => !file)) throw new WorkspaceError('One of the attached files is unavailable.');
      const selected = files as ProjectFile[];
      return { agent: { provider, mode, files: selected.map(file => file.path) }, files: selected };
    },
  };
}

export function extractEdits(raw: string, files: ProjectFile[]) {
  const edits: ProposedEdit[] = [];
  const seen = new Set<string>();
  const text = raw.replace(/^````file ([^\r\n]+)\r?\n([\s\S]*?)^````[ \t]*$/gm, (block, path: string, text: string) => {
    try { checkedFile({ path, text }); } catch { return block; }
    const key = path.toLowerCase();
    if (seen.has(key) || edits.length >= maxContextFiles) return block;
    seen.add(key);
    const current = files.find(file => file.path.toLowerCase() === key);
    edits.push({ path: current?.path ?? path, text, version: current?.version ?? null });
    return '';
  }).trim();
  return { text: text || 'Review the proposed changes below.', edits };
}
