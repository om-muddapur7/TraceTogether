import { useEffect, useRef, useState } from 'react';
import type { mountEditor } from './editor-engine';

type Props = {
  path: string; value: string; editable: boolean; onChange: (value: string) => void;
  onSave: () => void;
};
export function CodeEditor(props: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const editor = useRef<ReturnType<typeof mountEditor> | null>(null);
  const [status, setStatus] = useState('Loading editor…');

  useEffect(() => {
    let active = true;
    void import('./editor-engine').then(({ mountEditor }) => {
      if (!active || !mount.current) return;
      editor.current = mountEditor(mount.current, {
        ...latest.current,
        onChange: value => latest.current.onChange(value),
        onSave: () => latest.current.onSave(),
      });
      setStatus('');
    }).catch(() => {
      if (active) setStatus('The editor could not load. Reload the room to try again.');
    });
    return () => { active = false; editor.current?.destroy(); editor.current = null; };
  }, [props.path]);

  useEffect(() => { editor.current?.setEditable(props.editable); }, [props.editable]);
  useEffect(() => { editor.current?.setValue(props.value); }, [props.value]);

  return <div className="code-mount">
    {status && <span role="status" className="editor-toolbar">{status}</span>}
    <div className="editor-host" ref={mount}/>
  </div>;
}
