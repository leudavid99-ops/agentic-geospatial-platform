import { useRef, useState } from 'react';
import { importAll } from '../agent/agent.ts';
import { ACCEPT } from '../geo/importers.ts';
import { t } from '../i18n.ts';
import { addSampleLayers } from '../samples/index.ts';
import { errorText, useWorkspace } from '../store/workspace.ts';
import { Dialog } from './ui.tsx';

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
    <Dialog title={t('Import data')} onClose={close}>
      <button
        type="button" disabled={busy} onClick={() => file.current!.click()}
        className="grid w-full place-items-center rounded border-2 border-dashed border-line px-4 py-8 text-center hover:border-shoal disabled:opacity-50"
      >
        <span className="text-base font-medium">{busy ? t('Reading') : t('Choose files, or drop them here')}</span>
        <span className="mt-1 text-soft">{t('GeoJSON, GeoParquet, CSV with coordinates, GeoTIFF, zipped Shapefile')}</span>
      </button>
      <input ref={file} type="file" multiple accept={ACCEPT} hidden data-testid="file-input" onChange={(e) => void run([...(e.target.files ?? [])])} />
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run([url.trim()]);
        }}
      >
        <label className="label" htmlFor="import-url">{t('Or load from a URL')}</label>
        <div className="flex gap-2">
          <input id="import-url" type="url" required className="field" placeholder="https://example.com/data.parquet" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" className="btn btn-line" disabled={busy}>{t('Load')}</button>
        </div>
      </form>
      {error && <p role="alert" className="mt-3 text-bad">{error}</p>}
      <p className="mt-4 flex items-center gap-2 text-soft">
        {t('No data at hand?')}
        <button
          type="button" className="btn btn-line"
          onClick={() => void addSampleLayers().then(close, (e: unknown) => setError(errorText(e)))}
        >
          {t('Add sample layers')}
        </button>
      </p>
    </Dialog>
  );
}
