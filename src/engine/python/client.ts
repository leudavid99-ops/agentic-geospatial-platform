import { PYODIDE_URL } from '../../config.ts';
import { log } from '../../store/console.ts';
import { vectorLayers } from '../../store/layers.ts';
import { useMap } from '../../store/map.ts';
import { errorText, setEngine } from '../../store/workspace.ts';
import { bridgeCall, bridgePost } from '../bridge.ts';
import type { FromWorker, LayerCopy, ToWorker } from './protocol.ts';

let worker: Worker | null = null;
let starting: Promise<void> | null = null;
let abortStart: ((e: Error) => void) | null = null;
let interrupt: Uint8Array | null = null;
let nextRun = 1;
let active: { id: number; resolve(ok: boolean): void } | null = null;
/** Layer versions the worker holds. */
const copied = new Map<string, number>();
/** Bridge writes run in order, and a run only ends once they have landed on the map. */
let writes: Promise<void> = Promise.resolve();

const post = (m: ToWorker, transfer: Transferable[] = []) => worker?.postMessage(m, transfer);

export function startPython(): Promise<void> {
  starting ??= new Promise<void>((resolve, reject) => {
    abortStart = reject;
    setEngine('python', 'loading', 'Starting Python');
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'python' });
    worker = w;
    const shared = globalThis.crossOriginIsolated ? new SharedArrayBuffer(1) : null;
    interrupt = shared ? new Uint8Array(shared) : null;
    w.onmessage = (event: MessageEvent<FromWorker>) => {
      const m = event.data;
      if (m.type === 'ready') {
        setEngine('python', 'ready', `Python ready (Pyodide ${m.version})`);
        resolve();
      } else if (m.type === 'failed') {
        reject(new Error(`Python did not start: ${m.error}`));
      } else {
        onMessage(m);
      }
    };
    w.onerror = (e) => {
      const error = new Error(`Python stopped unexpectedly: ${e.message || 'the worker failed to load'}`);
      reject(error);
      if (active) log({ kind: 'error', text: error.message, language: 'python', code: null });
      kill(false);
    };
    post({ type: 'init', indexURL: PYODIDE_URL, interrupt: shared });
  }).catch((e: unknown) => {
    kill(false);
    setEngine('python', 'error', errorText(e));
    throw e;
  });
  return starting;
}

function onMessage(m: Exclude<FromWorker, { type: 'ready' | 'failed' }>): void {
  switch (m.type) {
    case 'status':
      setEngine('python', active ? 'running' : 'loading', m.text);
      break;
    case 'stdout':
    case 'stderr':
      log({ kind: m.type, text: m.text });
      break;
    case 'table':
      log({ kind: 'table', table: m.table });
      break;
    case 'image':
      log({ kind: 'image', src: m.src });
      break;
    case 'post':
      writes = writes
        .then(() => bridgePost(m.method, m.payload, m.array))
        .catch((e: unknown) => log({ kind: 'error', text: `geoai_map.${m.method}: ${errorText(e)}`, language: 'python', code: null }));
      break;
    case 'call':
      // Earlier writes land first, so sql() sees a layer the script just added.
      void writes
        .then(() => bridgeCall(m.method, m.payload))
        .then(
          ({ value, array }) => post({ type: 'reply', id: m.id, ok: true, value, array }, array ? [array.buffer] : []),
          (e: unknown) => post({ type: 'reply', id: m.id, ok: false, error: errorText(e) }),
        );
      break;
    case 'done': {
      const run = active;
      if (run?.id !== m.id) return;
      void writes.then(() => {
        if (active !== run) return;
        if (!m.ok) {
          if (m.interrupted) log({ kind: 'info', text: 'Stopped.' });
          else log({ kind: 'error', text: m.error, language: 'python', code: null });
        }
        active = null;
        setEngine('python', 'ready', 'Python ready');
        run.resolve(m.ok);
      });
    }
  }
}

/** Runs code. Resolves to false when it failed; the console has the reason. */
export async function runPython(code: string): Promise<boolean> {
  await startPython();
  const { bbox, drawn } = useMap.getState();
  const vectors = vectorLayers();
  const layers: LayerCopy[] = vectors.map((l) => {
    const same = copied.get(l.id) === l.version;
    copied.set(l.id, l.version);
    return { id: l.id, name: l.name, table: l.table, data: same ? null : JSON.stringify(l.data) };
  });
  for (const id of copied.keys()) if (!vectors.some((l) => l.id === id)) copied.delete(id);
  setEngine('python', 'running', 'Running');
  return new Promise<boolean>((resolve) => {
    active = { id: nextRun++, resolve };
    post({ type: 'run', id: active.id, code, context: { bbox, drawn, layers } });
  });
}

function kill(announce: boolean): void {
  worker?.terminate();
  worker = null;
  starting = null;
  copied.clear();
  const run = active;
  active = null;
  setEngine('python', 'idle', 'Starts on first run');
  if (announce) log({ kind: 'info', text: 'Python was restarted. Variables from earlier runs are gone.' });
  run?.resolve(false);
}

export function restartPython(): void {
  if (!worker) return;
  abortStart?.(new Error('Python was restarted.'));
  kill(true);
}

/** Interrupts the script. If it does not react within 1.5 s, Python restarts. */
export function stopPython(): void {
  const run = active;
  if (!run) return restartPython();
  if (!interrupt) return kill(true);
  interrupt[0] = 2;
  setTimeout(() => {
    if (active === run) kill(true);
  }, 1500);
}
