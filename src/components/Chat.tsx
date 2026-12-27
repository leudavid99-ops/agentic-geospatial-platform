import {
  ArrowUp, Check, CircleAlert, Copy, CornerDownLeft, Eraser, LayoutGrid, LoaderCircle, Paperclip, Play, Replace, Square, Undo2,
} from 'lucide-react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { answerStep, ask, choose, clearChat, importAll, stopAgent, undo, useAgent, type Message, type Step } from '../agent/agent.ts';
import { runCode } from '../engine/run.ts';
import { ACCEPT } from '../geo/importers.ts';
import { zoomToLayer } from '../geo/mapController.ts';
import { t } from '../i18n.ts';
import { findLayer, useLayers } from '../store/layers.ts';
import { useSettings } from '../store/settings.ts';
import { notify, openCode, openPanel, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';
import { insertCode } from './editorHandle.ts';
import { ProvenanceBadge } from './ProvenanceBadge.tsx';
import { IconButton } from './ui.tsx';

/** What the assistant can do, as requests that work without a model. */
const EXAMPLES: { title: string; prompts: string[] }[] = [
  { title: 'Load data', prompts: ['Load all buildings in the map view', 'Load schools and parks in Zurich', 'Show the boundary of Bern'] },
  { title: 'Overlay and analyze', prompts: ['Load rivers and buildings here, buffer the rivers by 100 m and intersect the buildings with the buffer', 'Load restaurants and stations here, then show restaurants within 300 m of stations', 'How many schools are there here?'] },
  { title: 'Maps from the cantons', prompts: ['Show the orthophoto of the canton of Zurich', 'Use the basemap of the canton of Ticino as background', 'Load the bus and train stops of the canton of Zurich as data'] },
  { title: 'Satellite images', prompts: ['Show a satellite image of the map view', 'Show NDVI for the map view'] },
  { title: 'Style the map', prompts: ['Color the buildings by height', 'Hide the rivers'] },
];

export function Chat() {
  const { messages, busy, draft } = useAgent();
  const model = useSettings((s) => s.model);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [examples, setExamples] = useState(false);
  const atEnd = useRef(true);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (atEnd.current && messages.length) list.current!.scrollTop = list.current!.scrollHeight;
  }, [messages, examples]);
  const send = (text: string) => {
    if (busy) return;
    atEnd.current = true;
    setExamples(false);
    void ask(text);
  };
  const empty = !messages.length;
  return (
    <section aria-label={t('Chat')} className="flex h-full flex-col bg-shelf">
      <div
        ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {empty && (
          <div className="mb-5">
            <h1 className="text-2xl leading-tight font-semibold">{t('What do you want to see on the map?')}</h1>
            <p className="mt-1.5 text-base text-soft">{t('Write what you need. The data appears on the map while it loads.')}</p>
          </div>
        )}
        <div className="space-y-5">
          {messages.map((m) => <Bubble key={m.id} message={m} busy={busy} last={m === messages.at(-1)} onExamples={() => setExamples(true)} />)}
        </div>
        {(empty || examples) && <Examples onPick={send} className={empty ? '' : 'mt-5 border-t border-line pt-4'} />}
      </div>
      <form
        className="shrink-0 px-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <div className="rounded-lg border border-line bg-deep focus-within:border-shoal">
          <textarea
            ref={input} aria-label={t('Message')} rows={3} value={draft} placeholder={t('For example: Load all buildings in Bern')}
            className="block max-h-52 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-base placeholder:text-soft/70 focus:outline-none [field-sizing:content] min-h-18"
            onChange={(e) => useAgent.setState({ draft: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                send(draft);
              }
            }}
          />
          <div className="flex items-center gap-0.5 p-1.5">
            <IconButton icon={Paperclip} label={t('Add a file')} disabled={busy} onClick={() => file.current!.click()} />
            <IconButton icon={LayoutGrid} label={t('Show examples')} active={examples} disabled={empty} onClick={() => setExamples((v) => !v)} />
            <IconButton icon={Eraser} label={t('Clear chat')} disabled={empty} onClick={clearChat} />
            <span className="flex-1" />
            {busy ? (
              <button type="button" className="btn btn-line" onClick={stopAgent}><Square size={13} fill="currentColor" /> {t('Stop')}</button>
            ) : (
              <button type="submit" className="btn btn-main" disabled={!draft.trim()}>{t('Send')} <ArrowUp size={16} /></button>
            )}
          </div>
        </div>
        <input
          ref={file} type="file" multiple hidden accept={ACCEPT} aria-label={t('Add a file')}
          onChange={(e) => {
            void importAll([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <p className="mt-1.5 flex items-center justify-between gap-2 px-1 text-xs text-soft">
          <span className="truncate">{model ? t('AI: {model}', { model }) : t('Common requests work without AI.')}</span>
          <button type="button" className="shrink-0 text-shoal underline" onClick={() => openPanel('settings')}>{model ? t('Change') : t('Connect AI')}</button>
        </p>
      </form>
    </section>
  );
}

function Examples({ onPick, className }: { onPick: (text: string) => void; className: string }) {
  return (
    <div className={`space-y-4 ${className}`} data-testid="examples">
      {EXAMPLES.map((g) => (
        <section key={g.title}>
          <h2 className="mb-1 font-semibold text-buff">{t(g.title)}</h2>
          <ul>
            {g.prompts.map((p) => (
              <li key={p}><button type="button" className="-mx-2 w-[calc(100%+1rem)] rounded px-2 py-1.5 text-left leading-snug hover:bg-raised" onClick={() => onPick(t(p))}>{t(p)}</button></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const Bubble = memo(function Bubble({ message: m, busy, last, onExamples }: { message: Message; busy: boolean; last: boolean; onExamples: () => void }) {
  if (m.role === 'user') return <p className="ml-10 w-fit rounded-lg bg-raised px-3 py-2 text-base whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p>;
  const working = busy && last;
  return (
    <div data-testid="answer" data-busy={working}>
      {m.steps.length > 0 && <ol className="space-y-2.5">{m.steps.map((s) => <StepRow key={s.id} step={s} />)}</ol>}
      {m.text && (
        <div className={`prose-chat text-base leading-relaxed [overflow-wrap:anywhere] ${m.steps.length ? 'mt-3' : ''}`}>
          <Markdown components={{ pre: ({ children }) => <>{children}</>, code: Code, a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, img: () => null }}>{m.text}</Markdown>
        </div>
      )}
      {m.unclear && (
        <div className="mt-2">
          <p className="text-soft">{t('Without AI I know common requests, such as loading, buffering and intersecting. Connect a model to write freely.')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-line" onClick={() => openPanel('settings')}>{t('Connect AI')}</button>
            <button type="button" className="btn btn-line" onClick={onExamples}>{t('Show examples')}</button>
          </div>
        </div>
      )}
      {m.error && <p role="alert" className="mt-2 text-bad">{m.error}</p>}
      {working && !m.steps.some((s) => s.status === 'running' || s.status === 'confirm') && !m.text && <p className="mt-2 text-soft">{t('Thinking')}</p>}
      {!working && !m.text && !m.steps.length && !m.error && <p className="text-soft">{t('Stopped')}</p>}
      {!busy && m.before && (
        <button type="button" className="btn -ml-2 mt-1.5 !h-7 text-soft" onClick={() => undo(m.id)}><Undo2 size={14} /> {t('Undo')}</button>
      )}
    </div>
  );
});

function StepRow({ step: s }: { step: Step }) {
  const exists = useLayers((state) => !!s.layer && state.layers.some((l) => l.name === s.layer));
  const icon = {
    running: <LoaderCircle size={17} className="animate-spin text-buff motion-reduce:animate-none" />,
    confirm: <Play size={17} className="text-buff" />, done: <Check size={17} className="text-good" />,
    error: <CircleAlert size={17} className="text-bad" />, stopped: <Square size={15} className="text-soft" />,
  }[s.status];
  return (
    <li className="flex gap-2.5" data-testid="step" data-status={s.status}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        {exists ? (
          <button type="button" className="text-left text-base leading-snug font-medium hover:text-shoal" title={t('Zoom to layer')} onClick={() => findLayer(s.layer!) && zoomToLayer(s.layer!)}>{s.label}</button>
        ) : <p className="text-base leading-snug font-medium">{s.label}</p>}
        {s.code && <pre className="mt-1.5 max-h-56 overflow-auto rounded border border-line bg-deep p-2 font-mono text-xs leading-relaxed">{s.code.code}</pre>}
        {s.status === 'confirm' ? (
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn btn-main" onClick={() => answerStep(s.id, true)}><Play size={13} fill="currentColor" /> {t('Run')}</button>
            <button type="button" className="btn btn-line" onClick={() => answerStep(s.id, false)}>{t('Skip')}</button>
          </div>
        ) : (
          <p className={`whitespace-pre-wrap tabular-nums [overflow-wrap:anywhere] ${s.status === 'error' ? 'text-bad' : 'text-soft'}`} role={s.status === 'error' ? 'alert' : undefined}>
            {s.status === 'stopped' ? t('Stopped') : s.detail}
          </p>
        )}
        {!!s.made?.length && s.status === 'done' && (
          <ul className="mt-1.5 space-y-1">
            {s.made.map((l) => <li key={l.name} className="flex flex-wrap items-center gap-x-2 gap-y-1"><ProvenanceBadge provenance={l.provenance} />{s.made!.length > 1 && <span className="text-xs text-soft">{l.name}</span>}</li>)}
          </ul>
        )}
        {!!s.choices?.length && s.status !== 'running' && (
          <div className="mt-2" data-testid="choices">
            {s.status === 'done' && <p className="mb-1 text-soft">{t('Not what you meant?')}</p>}
            <div className="flex flex-col items-start gap-1.5">
              {s.choices.map((c) => <button key={c.label} type="button" className="btn btn-line !h-auto max-w-full !py-1 text-left whitespace-normal" onClick={() => void choose(c)}>{c.label}</button>)}
            </div>
          </div>
        )}
        {s.status === 'running' && s.fraction != null && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-raised" role="progressbar" aria-label={s.label} aria-valuenow={Math.round(s.fraction * 100)}>
            <div className="h-full bg-buff transition-[width] duration-300" style={{ width: `${s.fraction * 100}%` }} />
          </div>
        )}
      </div>
    </li>
  );
}

function languageOf(tag: string | undefined, code: string): Language | null {
  if (tag === 'python' || tag === 'py') return 'python';
  if (tag === 'sql' || tag === 'duckdb') return 'sql';
  if (tag) return null;
  return /^\s*(import|from \w+ import|await )/m.test(code) ? 'python' : /^\s*(select|with|create)\b/im.test(code) ? 'sql' : null;
}

function Code({ className, children }: { className?: string; children?: ReactNode }) {
  const code = String(children ?? '').replace(/\n$/, '');
  const tag = /language-(\w+)/.exec(className ?? '')?.[1];
  const running = useWorkspace((s) => s.running);
  const busy = useAgent((s) => s.busy);
  if (!tag && !String(children).includes('\n')) return <code>{children}</code>;
  const language = languageOf(tag, code);
  return (
    <div className="overflow-hidden rounded border border-line bg-deep">
      <pre className="max-h-80 overflow-auto p-2.5 font-mono text-xs leading-relaxed"><code>{code}</code></pre>
      <div className="flex flex-wrap gap-x-0.5 border-t border-line p-1">
        {language && (
          <>
            <button type="button" className="btn !h-7" disabled={busy} onClick={() => insertCode(language, code)}><CornerDownLeft size={14} /> {t('Insert into editor')}</button>
            <button type="button" className="btn !h-7" disabled={busy} title={t('Replace the script in the editor')} onClick={() => openCode(language, `${code}\n`)}><Replace size={14} /> {t('Replace')}</button>
            <button
              type="button" className="btn !h-7" disabled={busy || running !== null}
              onClick={() => {
                useWorkspace.setState({ codeOpen: true });
                void runCode(language, code);
              }}
            >
              <Play size={13} fill="currentColor" /> {t('Run')}
            </button>
          </>
        )}
        <button type="button" className="btn !h-7" onClick={() => void navigator.clipboard.writeText(code).then(() => notify(t('Copied')))}><Copy size={14} /> {t('Copy')}</button>
      </div>
    </div>
  );
}
