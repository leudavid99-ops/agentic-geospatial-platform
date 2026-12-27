import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { deleteScript, openCode, saveScript, useWorkspace } from '../store/workspace.ts';
import { IconButton } from './ui.tsx';

export function FilesPanel() {
  const { scripts, language, openScript } = useWorkspace();
  const [name, setName] = useState('');
  return (
    <div className="p-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          saveScript(name.trim());
          setName('');
        }}
      >
        <input className="field" aria-label="Script name" placeholder={`Name this ${language === 'sql' ? 'SQL' : 'Python'} script`} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-line" disabled={!name.trim()}>Save</button>
      </form>
      {scripts.length === 0 ? (
        <p className="mt-3 text-soft">Saved scripts stay in this browser. Nothing is uploaded.</p>
      ) : (
        <ul className="mt-3">
          {scripts.map((s) => (
            <li key={s.id} className="flex items-center gap-1 border-t border-line py-1 first:border-0">
              <button type="button" className="min-w-0 flex-1 rounded px-1 py-1 text-left hover:bg-raised" onClick={() => openCode(s.language, s.code, s.id)}>
                <span className={`block truncate font-medium ${openScript[s.language] === s.id ? 'text-shoal' : ''}`}>{s.name}</span>
                <span className="block text-xs text-soft">
                  {s.language === 'sql' ? 'SQL' : 'Python'}, {new Date(s.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </button>
              <IconButton icon={Trash2} label={`Delete ${s.name}`} onClick={() => confirm(`Delete ${s.name}?`) && deleteScript(s.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
