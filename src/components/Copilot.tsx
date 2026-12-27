import { ArrowUp, Copy, CornerDownLeft, Eraser, Play, Replace, Settings, Square, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { ask, clearChat, stopAnswer, useCopilot } from '../ai/copilot.ts';
import { runCode } from '../engine/run.ts';
import { useSettings } from '../store/settings.ts';
import { notify, openCode, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';
import { insertCode } from './editorHandle.ts';
import { IconButton } from './ui.tsx';

const IDEAS = [
  'Buffer the shape I drew by 1 km and show it',
  'Find the clearest Sentinel-2 scene here and compute NDVI',
  'Count the points inside each polygon',
];

export function Copilot() {
  const { messages, busy, draft } = useCopilot();
  const { model } = useSettings();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    list.current!.scrollTop = list.current!.scrollHeight;
  }, [messages]);
  const send = (text: string) => {
    if (!model) return useWorkspace.setState({ dialog: 'settings' });
    void ask(text);
  };
  return (
    <aside aria-label="Copilot" className="drawer absolute inset-y-0 right-0 z-30 flex w-[min(26rem,100%)] flex-col border-l border-line bg-shelf shadow-[-12px_0_32px_rgb(5_12_16/0.4)]">
      <header className="flex h-10 shrink-0 items-center gap-1 border-b border-line pr-1.5 pl-3">
        <h2 className="font-semibold">Copilot</h2>
        <span className="min-w-0 flex-1 truncate px-2 text-xs text-soft">{model}</span>
        <IconButton icon={Eraser} label="Clear chat" disabled={!messages.length} onClick={clearChat} />
        <IconButton icon={Settings} label="AI settings" onClick={() => useWorkspace.setState({ dialog: 'settings' })} />
        <IconButton icon={X} label="Close copilot" onClick={() => useWorkspace.setState({ copilotOpen: false })} />
      </header>
      <div ref={list} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {!messages.length && (
          <div className="text-soft">
            <p>Ask for Python or SQL. Your layer names, columns, map view and open script are sent with each question. The data itself is not, apart from one example value per column.</p>
            {!model ? (
              <button type="button" className="btn btn-main mt-3" onClick={() => useWorkspace.setState({ dialog: 'settings' })}>Choose a model</button>
            ) : (
              <ul className="mt-3 space-y-1.5">
                {IDEAS.map((i) => <li key={i}><button type="button" className="w-full rounded border border-line px-2.5 py-1.5 text-left text-ink hover:bg-raised" onClick={() => send(i)}>{i}</button></li>)}
              </ul>
            )}
          </div>
        )}
        {messages.map((m) => m.role === 'user' ? (
          <p key={m.id} className="ml-8 max-h-48 w-fit overflow-auto rounded bg-raised px-3 py-2 whitespace-pre-wrap">{m.text}</p>
        ) : (
          <div key={m.id} className="prose-chat leading-relaxed" data-testid="answer">
            {m.text ? (
              <Markdown components={{ pre: ({ children }) => <>{children}</>, code: Code, a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, img: () => null }}>{m.text}</Markdown>
            ) : !m.error && <p className="text-soft">{busy ? 'Thinking' : 'Stopped.'}</p>}
            {m.error && <p role="alert" className="text-bad">{m.error}</p>}
          </div>
        ))}
      </div>
      <form
        className="flex items-end gap-2 border-t border-line p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea
          ref={input} aria-label="Message" rows={2} value={draft} placeholder="What do you want to map?"
          className="field !h-auto max-h-40 resize-none py-1.5 [field-sizing:content]"
          onChange={(e) => useCopilot.setState({ draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              send(draft);
            }
          }}
        />
        {busy ? (
          <button type="button" className="btn btn-line !px-2" aria-label="Stop answer" onClick={stopAnswer}><Square size={14} fill="currentColor" /></button>
        ) : (
          <button type="submit" className="btn btn-main !px-2" aria-label="Send" disabled={!draft.trim()}><ArrowUp size={16} /></button>
        )}
      </form>
    </aside>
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
  const busy = useCopilot((s) => s.busy);
  if (!tag && !String(children).includes('\n')) return <code>{children}</code>;
  const language = languageOf(tag, code);
  return (
    <div className="overflow-hidden rounded border border-line bg-deep">
      <pre className="max-h-80 overflow-auto p-2.5 font-mono text-xs leading-relaxed"><code>{code}</code></pre>
      <div className="flex flex-wrap gap-x-0.5 border-t border-line p-1">
        {language && (
          <>
            <button type="button" className="btn !h-7" disabled={busy} onClick={() => insertCode(language, code)}><CornerDownLeft size={14} /> Insert into editor</button>
            <button type="button" className="btn !h-7" disabled={busy} title="Replace the script in the editor" onClick={() => openCode(language, `${code}\n`)}><Replace size={14} /> Replace</button>
            <button
              type="button" className="btn !h-7" disabled={busy || running !== null}
              onClick={() => void runCode(language, code)}
            >
              <Play size={13} fill="currentColor" /> Run
            </button>
          </>
        )}
        <button type="button" className="btn !h-7" onClick={() => void navigator.clipboard.writeText(code).then(() => notify('Copied'))}><Copy size={14} /> Copy</button>
      </div>
    </div>
  );
}
