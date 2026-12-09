import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Transaction, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--ink)', background: 'var(--paper)', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.65', overflow: 'auto' },
  '.cm-content': { padding: '13px 0', caretColor: 'var(--editor-caret)' },
  '&.cm-focused .cm-cursor, &.cm-focused .cm-dropCursor': { borderLeftColor: 'var(--editor-caret)', borderLeftWidth: '2px' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': { background: 'var(--paper)', color: 'var(--muted)', border: 'none', minWidth: '38px' },
  '.cm-activeLine, .cm-activeLineGutter': { background: 'var(--side)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background: 'var(--selection) !important' },
  '.cm-tooltip, .cm-panels': { color: 'var(--ink)', background: 'var(--input)', borderColor: 'var(--line)' },
});
const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword], color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--syntax-number)' },
  { tag: [tags.typeName, tags.className, tags.tagName], color: 'var(--syntax-type)' },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName)], color: 'var(--syntax-function)' },
]));

async function language(path: string): Promise<Extension> {
  const ext = path.split('.').at(-1)?.toLowerCase();
  switch (ext) {
    case 'tsx':
    case 'ts':
    case 'jsx':
    case 'js':
    case 'mjs': {
      const { javascript } = await import('@codemirror/lang-javascript');
      return javascript({ typescript: ext.startsWith('ts'), jsx: ext.endsWith('x') });
    }
    case 'py': return (await import('@codemirror/lang-python')).python();
    case 'css': return (await import('@codemirror/lang-css')).css();
    case 'html': return (await import('@codemirror/lang-html')).html();
    case 'json': return (await import('@codemirror/lang-json')).json();
    default: return [];
  }
}

type Options = {
  path: string; value: string; editable: boolean; onChange: (value: string) => void;
  onSave: () => void;
};
export function mountEditor(parent: HTMLElement, options: Options) {
  const editMode = new Compartment();
  const fileLanguage = new Compartment();
  const editableExtensions = (editable: boolean) => [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)];
  const editor = new EditorView({
    doc: options.value,
    parent,
    extensions: [
      basicSetup, theme, highlighting, fileLanguage.of([]), editMode.of(editableExtensions(options.editable)),
      EditorView.contentAttributes.of({ 'aria-label': 'File editor', spellcheck: 'false' }),
      keymap.of([{ key: 'Mod-s', run: () => { options.onSave(); return true; } }]),
      EditorView.updateListener.of(update => {
        if (update.docChanged && !update.transactions.some(item => item.annotation(Transaction.remote))) {
          options.onChange(update.state.doc.toString());
        }
      }),
    ],
  });
  let active = true;
  void language(options.path).then(extension => {
    if (active) editor.dispatch({ effects: fileLanguage.reconfigure(extension) });
  }).catch(() => { /* Plain text remains editable if the syntax package is unavailable. */ });

  return {
    setEditable(editable: boolean) {
      editor.dispatch({ effects: editMode.reconfigure(editableExtensions(editable)) });
    },
    setValue(value: string) {
      if (editor.state.doc.toString() === value) return;
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
    },
    destroy() {
      active = false;
      editor.destroy();
    },
  };
}
