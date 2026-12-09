import type { DatabaseSync } from 'node:sqlite';
import {
  maxContextFiles, maxFileSize, maxFiles, maxProjectSize, validFilePath,
  type Agent, type Model, type ProjectFile, type ProposedEdit,
} from '../src/protocol.ts';

export class WorkspaceError extends Error {}
type FileTarget = { path: string; version: number | null; empty: boolean };
export type PromptContext = { agent: Agent; files: ProjectFile[]; model?: string; target?: FileTarget };

export function fileWritingRequest(prompt: string) {
  return /\b(?:generate|create|write|fill|populate|scaffold|implement|build|add|make|replace)\b/i.test(prompt);
}

function namedFile(prompt: string) {
  const quoted = [...prompt.matchAll(/[`"']([^\r\n`"']*\.[a-z][\w+-]*)[`"']/gi)].map(match => match[1]);
  const plain = [...prompt.matchAll(/(?:^|[\s(])((?:[\w.-]+\/)*[\w-][\w.-]*\.[a-z][\w+-]*)(?=$|[\s),:;.!?])/gi)]
    .map(match => match[1]);
  const paths = [...new Set([...quoted, ...plain].filter(validFilePath))];
  return paths.length === 1 ? paths[0] : undefined;
}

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
    CREATE TABLE IF NOT EXISTS project_file_versions (
      room TEXT NOT NULL, path TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY(room, path, version),
      FOREIGN KEY(room, path) REFERENCES project_files(room, path)
    ) STRICT;
    INSERT OR IGNORE INTO project_file_versions SELECT room, path, version, text FROM project_files;
    CREATE TRIGGER IF NOT EXISTS record_first_file_version AFTER INSERT ON project_files
    BEGIN
      INSERT INTO project_file_versions VALUES(NEW.room, NEW.path, NEW.version, NEW.text);
    END;
    CREATE TRIGGER IF NOT EXISTS record_updated_file_version AFTER UPDATE OF version ON project_files
    BEGIN
      INSERT INTO project_file_versions VALUES(NEW.room, NEW.path, NEW.version, NEW.text);
      DELETE FROM project_file_versions WHERE room = NEW.room AND path = NEW.path AND version <= NEW.version - 20;
    END;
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
  const history = db.prepare('SELECT path, version, text FROM project_file_versions WHERE room = ? AND path = ? ORDER BY version DESC');
  const revision = db.prepare('SELECT path, text FROM project_file_versions WHERE room = ? AND path = ? AND version = ?');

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
    history(room: string, path: unknown) {
      if (typeof path !== 'string' || !validFilePath(path) || !getFile(room, path)) throw new WorkspaceError('This workspace file is unavailable.');
      return history.all(room, path) as ProjectFile[];
    },
    restore(room: string, path: unknown, version: unknown, currentVersion: unknown) {
      if (typeof path !== 'string' || typeof version !== 'number' || !Number.isSafeInteger(version) || !validFilePath(path)) {
        throw new WorkspaceError('Choose an available file version.');
      }
      const saved = revision.get(room, path, version);
      if (!saved || version === currentVersion) throw new WorkspaceError('Choose an earlier file version.');
      save(room, saved, currentVersion);
    },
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
    context(room: string, input: unknown, fallback: Agent, models: Model[], prompt: string, previousTarget?: string): PromptContext {
      if (input !== undefined && (!input || typeof input !== 'object')) throw new WorkspaceError('Choose an agent and model.');
      const { provider, mode, files: paths, activeFile, modelId } = (input ?? fallback) as Agent;
      if (!models.some(item => item.id === provider && item.available)) throw new WorkspaceError('That model is unavailable.');
      if (provider === 'chatgpt' && !models.some(item => item.id === provider && item.model === modelId && item.available)) {
        throw new WorkspaceError('Choose an available model from your ChatGPT plan.');
      }
      if ((mode !== 'debug' && mode !== 'build') || !Array.isArray(paths) || paths.length > maxContextFiles ||
          paths.some(path => typeof path !== 'string') || new Set(paths).size !== paths.length) {
        throw new WorkspaceError('Choose a valid agent and up to four workspace files.');
      }
      const initialFiles = paths.length ? paths.map(path => getFile(room, path)) : list(room);
      if (initialFiles.some(file => !file)) throw new WorkspaceError('One of the attached files is unavailable.');
      const files = initialFiles as ProjectFile[];
      const context: PromptContext = {
        agent: { provider, mode, files: paths.length ? files.map(file => file.path) : [],
          ...(provider === 'chatgpt' ? { modelId } : {}) },
        files,
      };
      const writing = fileWritingRequest(prompt);
      const open = typeof activeFile === 'string' && validFilePath(activeFile) ? getFile(room, activeFile) : undefined;
      const named = writing ? namedFile(prompt) : undefined;
      const targetPath = previousTarget ?? named ?? ((writing || mode === 'build') && open?.text.trim() === '' ? open.path : undefined);
      if (!targetPath) return context;
      const target = getFile(room, targetPath);
      if (target && !files.some(file => file.path === target.path)) files.push(target);
      context.target = { path: target?.path ?? targetPath, version: target?.version ?? null, empty: !target?.text.trim() };
      return context;
    },
  };
}

export function extractEdits(raw: string, files: ProjectFile[], target?: FileTarget) {
  const edits: ProposedEdit[] = [];
  const seen = new Set<string>();
  function addEdit(block: string, filename: string, text: string) {
    const path = filename.trim().replace(/^(["'`])(.+)\1$/, '$2');
    try { checkedFile({ path, text }); } catch { return block; }
    const key = path.toLowerCase();
    if (seen.has(key) || edits.length >= maxContextFiles) return block;
    seen.add(key);
    const current = files.find(file => file.path.toLowerCase() === key);
    edits.push({ path: current?.path ?? path, text, version: current?.version ?? null });
    return '';
  }
  let text = raw.replace(/^<<<FILE[ \t]+([^\r\n]+?)>>>[ \t]*\r?\n([\s\S]*?)^<<<END FILE>>>[ \t]*\r?$/gm, addEdit)
    .replace(/^(`{3,})file[ \t]+([^\r\n]+)\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm,
      (block, _fence: string, filename: string, code: string) => addEdit(block, filename, code))
    .trim();
  if (!edits.length && target?.empty) {
    const blocks = [...raw.matchAll(/^(`{2,})[^`\r\n]*\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm)];
    const block = blocks.length === 1 ? blocks[0] : undefined;
    const header = block && /^file[ \t]+([^\r\n]+)\r?\n/.exec(block[2]);
    const code = header ? header[1].trim() === target.path ? block![2].slice(header[0].length) : '' : block?.[2];
    if (block && code?.trim()) {
      try {
        const file = checkedFile({ path: target.path, text: code });
        edits.push({ ...file, version: target.version });
        text = raw.replace(block[0], '').trim();
      } catch { /* Keep unrecognized content as a transcript reply. */ }
    }
  }
  if (target && !edits.some(edit => edit.path === target.path)) {
    text = [text, `No file change was proposed for ${target.path}. Ask the agent to return the complete file.`].filter(Boolean).join('\n\n');
  }
  return { text: text || 'Review the proposed changes below.', edits };
}
