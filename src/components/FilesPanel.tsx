import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { t } from '../i18n.ts';
import { openSample, SAMPLES } from '../samples/index.ts';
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
        <input className="field" aria-label={t('Script name')} placeholder={t('Name this {language} script', { language: language === 'sql' ? 'SQL' : 'Python' })} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-line" disabled={!name.trim()}>{t('Save')}</button>
      </form>
      {scripts.length === 0 ? (
        <p className="mt-3 text-soft">{t('Saved scripts stay in this browser. Nothing is uploaded.')}</p>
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
              <IconButton icon={Trash2} label={t('Delete {name}', { name: s.name })} onClick={() => confirm(t('Delete {name}?', { name: s.name })) && deleteScript(s.id)} />
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-5 font-medium">{t('Samples')}</h3>
      <ul className="mt-1">
        {SAMPLES.map((s) => (
          <li key={s.id}>
            <button type="button" className="w-full rounded px-1 py-1 text-left hover:bg-raised" onClick={() => void openSample(s)}>
              <span className="block font-medium">{t(s.title)}</span>
              <span className="block text-xs text-soft">{s.language === 'sql' ? 'SQL' : 'Python'}. {t(s.summary)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
