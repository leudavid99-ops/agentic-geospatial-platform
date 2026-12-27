import { Sparkles, Trash2 } from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { explainError } from '../agent/agent.ts';
import { getLanguage, t } from '../i18n.ts';
import { clearConsole, useConsole } from '../store/console.ts';
import type { ConsoleEntry, TablePreview } from '../types.ts';
import { IconButton, MOD } from './ui.tsx';

const time = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`);
const cell = (v: unknown) =>
  v == null ? '' : typeof v === 'number' && !Number.isInteger(v) ? String(Number(v.toPrecision(10))) : typeof v === 'object' ? JSON.stringify(v) : String(v);

export function ConsolePane() {
  const entries = useConsole((s) => s.entries);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (atEnd.current) box.current!.scrollTop = box.current!.scrollHeight;
  }, [entries]);
  return (
    <section aria-label="Console" className="flex h-full flex-col bg-shelf">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-line pr-1 pl-3">
        <h2 className="font-medium text-soft">{t('Console')}</h2>
        <IconButton icon={Trash2} label={t('Clear console')} onClick={clearConsole} disabled={!entries.length} />
      </div>
      <div
        ref={box} data-testid="output" className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[12.5px] leading-[1.55]"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {entries.length === 0 && (
          <p className="font-sans text-sm text-soft">
            {t('Output appears here. Press {key} to run the script, or select some lines to run only those.', { key: `${MOD}Enter` })}
          </p>
        )}
        {entries.map((e) => <Entry key={e.id} entry={e} />)}
      </div>
    </section>
  );
}

const Entry = memo(function Entry({ entry: e }: { entry: ConsoleEntry }) {
  switch (e.kind) {
    case 'input':
      return <p className="mt-2 truncate border-t border-line pt-2 text-shoal first:mt-0 first:border-0 first:pt-0">{e.text}</p>;
    case 'stdout':
      return <pre className="whitespace-pre-wrap">{e.text}</pre>;
    case 'stderr':
      return <pre className="whitespace-pre-wrap text-buff">{e.text}</pre>;
    case 'info':
      return <p className="whitespace-pre-wrap text-soft">{e.text}</p>;
    case 'image':
      return <img src={e.src} alt="Plot made by the script" className="my-2 max-w-full rounded bg-white" />;
    case 'done':
      return <p className="text-soft" data-testid="done" data-ok={e.ok}>{e.ok ? t('Finished in') : t('Ended in')} {time(e.ms)}</p>;
    case 'error':
      return (
        <div className="my-1 border-l-2 border-bad pl-2.5" data-testid="error">
          <pre className="whitespace-pre-wrap text-bad">{e.text}</pre>
          <button type="button" className="btn btn-line mt-1.5 !h-7 font-sans" onClick={() => explainError(e.text, e.code)}>
            <Sparkles size={14} /> {t('Explain and fix')}
          </button>
        </div>
      );
    case 'table':
      return <Table table={e.table} title={e.title} />;
  }
});

function Table({ table, title }: { table: TablePreview; title?: string }) {
  const { columns, rows, total } = table;
  const numeric = columns.map((_, i) => rows.some((r) => typeof r[i] === 'number') && rows.every((r) => r[i] == null || typeof r[i] === 'number'));
  const count = `${total.toLocaleString(getLanguage())} row${total === 1 ? '' : 's'}`;
  return (
    <figure className="my-1.5" data-testid="table">
      <figcaption className="mb-1 font-sans text-xs text-soft">
        {title ? `${title}: ` : ''}{rows.length < total ? `first ${rows.length.toLocaleString(getLanguage())} of ${count}` : count}
      </figcaption>
      {columns.length > 0 && rows.length > 0 && (
        <div className="max-h-80 w-fit max-w-full overflow-auto rounded border border-line bg-deep">
          <table className="border-collapse text-xs tabular-nums">
            <thead className="sticky top-0 bg-raised">
              <tr>{columns.map((c, i) => <th key={i} className={`px-2.5 py-1 font-medium whitespace-nowrap ${numeric[i] ? 'text-right' : 'text-left'}`}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-line/60">
                  {columns.map((_, j) => <td key={j} title={cell(r[j])} className={`max-w-72 truncate px-2.5 py-0.5 ${numeric[j] ? 'text-right' : ''}`}>{cell(r[j])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}
