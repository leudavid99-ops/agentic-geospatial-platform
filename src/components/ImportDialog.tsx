import { useRef, useState } from 'react';
import { ACCEPT, importData } from '../geo/importers.ts';
import { addSampleLayers } from '../samples/index.ts';
import { log } from '../store/console.ts';
import { errorText, notify, useWorkspace } from '../store/workspace.ts';
import { Dialog } from './ui.tsx';

/** Imports files or URLs one after another. Resolves to the error messages. */
export async function importAll(sources: (File | string)[]): Promise<string[]> {
  const errors: string[] = [];
  for (const source of sources) {
    const label = typeof source === 'string' ? source : source.name;
    notify(`Reading ${label}`);
    try {
      const { name, note } = await importData(source);
      notify(`Added ${name}`);
      if (note) log({ kind: 'info', text: `${label}: ${note}` });
    } catch (e) {
      errors.push(errorText(e));
      log({ kind: 'error', text: `Import of ${label} failed: ${errorText(e)}`, language: null, code: null });
      notify(errorText(e), 'error');
    }
  }
  return errors;
}

export function ImportDialog() {
  const file = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => useWorkspace.setState({ dialog: null });
  const run = async (sources: (File | string)[]) => {
    if (!sources.length) return;
    setBusy(true);
    setError(null);
    const errors = await importAll(sources);
    setBusy(false);
    if (errors.length) setError(errors.join(' '));
    else close();
  };
  return (
    <Dialog title="Import data" onClose={close}>
      <button
        type="button" disabled={busy} onClick={() => file.current!.click()}
        className="grid w-full place-items-center rounded border-2 border-dashed border-line px-4 py-8 text-center hover:border-shoal disabled:opacity-50"
      >
        <span className="text-base font-medium">{busy ? 'Reading' : 'Choose files, or drop them here'}</span>
        <span className="mt-1 text-soft">GeoJSON, GeoParquet, CSV with coordinates, GeoTIFF, zipped Shapefile</span>
      </button>
      <input ref={file} type="file" multiple accept={ACCEPT} hidden data-testid="file-input" onChange={(e) => void run([...(e.target.files ?? [])])} />
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run([url.trim()]);
        }}
      >
        <label className="label" htmlFor="import-url">Or load from a URL</label>
        <div className="flex gap-2">
          <input id="import-url" type="url" required className="field" placeholder="https://example.com/data.parquet" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" className="btn btn-line" disabled={busy}>Load</button>
        </div>
      </form>
      {error && <p role="alert" className="mt-3 text-bad">{error}</p>}
      <p className="mt-4 flex items-center gap-2 text-soft">
        No data at hand?
        <button
          type="button" className="btn btn-line"
          onClick={() => void addSampleLayers().then(close, (e: unknown) => setError(errorText(e)))}
        >
          Add sample layers
        </button>
      </p>
    </Dialog>
  );
}
