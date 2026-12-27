import { Play, RotateCcw, Save, Square, X } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { runCode, stopRun } from '../engine/run.ts';
import { t } from '../i18n.ts';
import { saveScript, setLanguage, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';
import { IconButton, MOD } from './ui.tsx';

const CodeEditor = lazy(() => import('./CodeEditor.tsx'));
const TABS: { id: Language; label: string }[] = [
  { id: 'python', label: 'Python' },
  { id: 'sql', label: 'SQL' },
];

export function EditorPane() {
  const { language, engines, openScript, scripts, running } = useWorkspace();
  const [naming, setNaming] = useState<string | null>(null);
  const open = scripts.find((s) => s.id === openScript[language]);
  const engine = engines[language];
  const dot = { idle: 'bg-line', loading: 'bg-buff', ready: 'bg-good', running: 'bg-buff', error: 'bg-bad' }[engine.status];

  return (
    <section aria-label="Code" className="flex h-full flex-col bg-deep">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line bg-shelf pr-1">
        <div role="tablist" aria-label="Language" className="flex h-full">
          {TABS.map((tab) => (
            <button
              key={tab.id} type="button" role="tab" aria-selected={language === tab.id} onClick={() => setLanguage(tab.id)}
              className={`h-full px-4 font-medium ${language === tab.id ? 'bg-deep text-ink shadow-[inset_0_2px_0_var(--color-shoal)]' : 'text-soft hover:text-ink'}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {naming === null ? (
          <span className="min-w-0 flex-1 truncate px-2 text-xs text-soft">{open?.name}</span>
        ) : (
          <form
            className="flex min-w-0 flex-1 items-center gap-1 px-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (naming.trim()) saveScript(naming.trim());
              setNaming(null);
            }}
          >
            <input
              autoFocus aria-label={t('Script name')} placeholder={t('Script name')} value={naming} className="field !h-7"
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
            />
            <button type="submit" className="btn btn-line !h-7">{t('Save')}</button>
          </form>
        )}
        <span className="flex min-w-0 shrink items-center gap-1.5 px-1 text-xs text-soft" title={t(engine.detail)}>
          <span className={`size-2 shrink-0 rounded-full ${dot}`} />
          <span className="max-w-56 truncate" data-testid={`engine-${language}`} data-status={engine.status}>{t(engine.detail)}</span>
        </span>
        <IconButton icon={Save} label={t('Save script')} onClick={() => setNaming(open?.name ?? '')} />
        {language === 'python' && (
          <IconButton
            icon={RotateCcw} label={t('Restart Python and clear its variables')}
            disabled={engine.status === 'idle' || running === 'sql'}
            onClick={() => void import('../engine/python/client.ts').then((m) => m.restartPython())}
          />
        )}
        {running ? (
          <button type="button" className="btn btn-line !h-7 text-bad" onClick={stopRun}><Square size={12} fill="currentColor" /> {t('Stop')}</button>
        ) : (
          <button type="button" className="btn btn-line !h-7" title={`${t('Run')} (${MOD}Enter)`} onClick={() => void runCode(language, useWorkspace.getState().code[language])}>
            <Play size={12} fill="currentColor" /> {t('Run')}
          </button>
        )}
        <IconButton icon={X} label={t('Close code')} onClick={() => useWorkspace.setState({ codeOpen: false })} />
      </div>
      <div className="min-h-0 flex-1">
        <Suspense fallback={<p className="p-4 text-soft">{t('Loading the editor')}</p>}><CodeEditor /></Suspense>
      </div>
    </section>
  );
}
