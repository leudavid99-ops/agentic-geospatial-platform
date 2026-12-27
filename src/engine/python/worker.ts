/// <reference lib="webworker" />
import type { PyodideInterface } from 'pyodide';
import bridgeSource from './geoai_map.py?raw';
import type { FromWorker, ToWorker } from './protocol.ts';

declare const self: DedicatedWorkerGlobalScope;

let py: PyodideInterface | null = null;
let interrupt: Uint8Array | null = null;
let nextCall = 1;
const calls = new Map<number, { resolve(v: string): void; reject(e: Error): void }>();
const arrays = new Map<string, Float32Array>();
const layerData = new Map<string, string>();

const send = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

const host = {
  post: (method: string, payload: string) => send({ type: 'post', method, payload }),
  post_array: (method: string, payload: string, pixels: { getBuffer(t: string): { data: Float32Array; release(): void } }) => {
    const view = pixels.getBuffer('f32');
    const array = view.data.slice();
    view.release();
    send({ type: 'post', method, payload, array }, [array.buffer]);
  },
  call: (method: string, payload: string) =>
    new Promise<string>((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, { resolve, reject });
      send({ type: 'call', id, method, payload });
    }),
  take_array: (key: string) => {
    const array = arrays.get(key);
    arrays.delete(key);
    return array;
  },
};

// Runs once at start-up. _geoai_finish shows the value of the last line, as a notebook does.
const SETUP = `
import os, sys
os.environ["MPLBACKEND"] = "AGG"
import geoai_map

def _geoai_finish(value):
    import json
    tables, images = [], []
    if value is not None:
        if hasattr(value, "columns") and hasattr(value, "itertuples"):
            head = value.head(500)
            columns = [str(c) for c in head.columns]
            rows = [[geoai_map._plain(v) if not hasattr(v, "geom_type") else v.wkt[:80] for v in row]
                    for row in head.itertuples(index=False, name=None)]
            tables.append({"columns": columns, "rows": rows, "total": len(value)})
        elif type(value).__module__.split(".")[0] != "matplotlib":
            text = repr(value)
            print(text if len(text) < 20000 else text[:20000] + " …")
    if "matplotlib.pyplot" in sys.modules:
        import base64, io
        import matplotlib.pyplot as plt
        for number in plt.get_fignums():
            buffer = io.BytesIO()
            plt.figure(number).savefig(buffer, format="png", dpi=110, bbox_inches="tight")
            images.append("data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode())
        plt.close("all")
    return json.dumps({"tables": tables, "images": images})
`;

async function init(indexURL: string, shared: SharedArrayBuffer | null): Promise<void> {
  send({ type: 'status', text: 'Downloading Python' });
  const { loadPyodide } = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as typeof import('pyodide');
  py = await loadPyodide({
    indexURL,
    stdout: (text) => send({ type: 'stdout', text }),
    stderr: (text) => send({ type: 'stderr', text }),
  });
  if (shared) {
    interrupt = new Uint8Array(shared);
    py.setInterruptBuffer(interrupt);
  }
  py.registerJsModule('_geoai_host', host);
  py.FS.writeFile('/home/pyodide/geoai_map.py', bridgeSource);
  py.runPython(SETUP);
  send({ type: 'ready', version: py.version });
}

/** Keeps the part of a traceback that points at the user's own code. */
function cleanError(message: string): string {
  const lines = message.trimEnd().split('\n');
  const from = lines.findIndex((l) => l.includes('File "<script>"'));
  return from < 0 ? message.trimEnd() : ['Traceback (most recent call last):', ...lines.slice(from)].join('\n');
}

async function run(m: Extract<ToWorker, { type: 'run' }>): Promise<void> {
  const p = py!;
  if (interrupt) interrupt[0] = 0;
  const keep = new Set(m.context.layers.map((l) => l.id));
  for (const id of layerData.keys()) if (!keep.has(id)) layerData.delete(id);
  for (const l of m.context.layers) if (l.data !== null) layerData.set(l.id, l.data);
  const state = p.toPy({
    bbox: m.context.bbox,
    drawn: m.context.drawn,
    layers: Object.fromEntries(
      m.context.layers.map((l) => [l.id, { id: l.id, name: l.name, table: l.table, data: layerData.get(l.id) ?? '' }]),
    ),
  }) as { destroy(): void };
  try {
    p.pyimport('geoai_map')._state.update(state);
    // geopandas is imported inside the bridge, where the import scanner cannot see it.
    const hidden = /\bas_gdf\s*=\s*True|\bload_gdf\b/.test(m.code) ? '\nimport geopandas'
      : /\bas_df\s*=\s*True/.test(m.code) ? '\nimport pandas'
        : /\badd_raster\b|\bread_cog\b|\bRaster\b/.test(m.code) ? '\nimport numpy' : '';
    await p.loadPackagesFromImports(m.code + hidden, {
      messageCallback: (text) => {
        if (/^Loading /.test(text)) send({ type: 'status', text });
      },
      errorCallback: (text) => send({ type: 'stderr', text }),
    });
    send({ type: 'status', text: 'Running' });
    const value: unknown = await p.runPythonAsync(m.code, { filename: '<script>' });
    const finish = p.globals.get('_geoai_finish') as (v: unknown) => string;
    const out = JSON.parse(finish(value)) as { tables: never[]; images: string[] };
    if (value && typeof (value as { destroy?: unknown }).destroy === 'function') (value as { destroy(): void }).destroy();
    for (const table of out.tables) send({ type: 'table', table });
    for (const src of out.images) send({ type: 'image', src });
    send({ type: 'done', id: m.id, ok: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    send({
      type: 'done', id: m.id, ok: false,
      error: cleanError(message), interrupted: message.includes('KeyboardInterrupt'),
    });
  } finally {
    state.destroy();
  }
}

// Stopping a script makes Pyodide's event loop raise KeyboardInterrupt a second time. The run has
// already reported it.
for (const type of ['error', 'unhandledrejection'] as const) {
  self.addEventListener(type, (event) => {
    const reason: unknown = event instanceof PromiseRejectionEvent ? event.reason : (event as ErrorEvent).error;
    if (String(reason).includes('KeyboardInterrupt')) event.preventDefault();
  });
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const m = event.data;
  if (m.type === 'init') {
    init(m.indexURL, m.interrupt).catch((e: unknown) =>
      send({ type: 'failed', error: e instanceof Error ? e.message : String(e) }),
    );
  } else if (m.type === 'run') {
    void run(m);
  } else {
    const call = calls.get(m.id);
    calls.delete(m.id);
    if (!call) return;
    if (!m.ok) return call.reject(new Error(m.error));
    if (m.array) arrays.set((JSON.parse(m.value) as { key: string }).key, m.array);
    call.resolve(m.value);
  }
};
