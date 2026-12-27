import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { download } from '../geo/exporters.ts';
import { exportInBrowser } from '../geo/export/client.ts';
import { FORMATS, type ExportFormat } from '../geo/export/formats.ts';
import { inSwitzerland } from '../geo/export/table.ts';
import { getLanguage, t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { errorText, useWorkspace } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { Dialog } from './ui.tsx';

type Status = { kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; text: string } | { kind: 'done'; name: string; size: number; notes: string[] };

export function ExportDialog() {
  const vectors = useLayers((s) => s.layers).filter((l): l is VectorLayer => l.kind === 'vector');
  const [id, setId] = useState(() => useWorkspace.getState().exporting ?? vectors[0]?.id ?? '');
  const [format, setFormat] = useState<ExportFormat>('gpkg');
  const [degrees, setDegrees] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const layer = vectors.find((l) => l.id === id) ?? vectors[0];
  const swiss = !!layer && inSwitzerland(layer);
  const crs = format === 'geojson' || !swiss || degrees ? 4326 : 2056;
  const busy = status.kind === 'busy';
  const change = (f: () => void) => () => { f(); setStatus({ kind: 'idle' }); };

  const run = async () => {
    if (!layer) return;
    setStatus({ kind: 'busy' });
    abort.current = new AbortController();
    try {
      const { name, blob, notes } = await exportInBrowser(layer, format, crs, abort.current.signal);
      download(name, blob);
      setStatus({ kind: 'done', name, size: blob.size, notes });
    } catch (e) {
      if (!abort.current.signal.aborted) setStatus({ kind: 'error', text: errorText(e) });
    }
  };

  return (
    <Dialog title={t('Export a layer')} onClose={() => useWorkspace.setState({ dialog: null, exporting: null })}>
      {!layer ? <p className="text-soft">{t('Add a vector layer first')}</p> : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <label className="block">
            <span className="label">{t('Layer')}</span>
            <select className="field" value={layer.id} disabled={busy} onChange={(e) => change(() => setId(e.target.value))()}>
              {vectors.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.data.features.length.toLocaleString(getLanguage())})</option>)}
            </select>
          </label>
          <fieldset disabled={busy}>
            <legend className="label">{t('Format')}</legend>
            <div className="divide-y divide-line rounded border border-line">
              {FORMATS.map((f) => (
                <label key={f.id} className={`flex cursor-pointer items-baseline gap-2.5 px-3 py-1.5 ${format === f.id ? 'bg-raised' : 'hover:bg-raised/50'}`}>
                  <input type="radio" name="format" checked={format === f.id} onChange={change(() => setFormat(f.id))} />
                  <span className="w-32 shrink-0 font-medium">{f.label}</span>
                  <span className="text-xs text-soft">{t(f.detail)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block">
            <span className="label">{t('Coordinate system')}</span>
            <select className="field" value={crs} disabled={busy || !swiss || format === 'geojson'} onChange={(e) => change(() => setDegrees(e.target.value === '4326'))()}>
              <option value={2056}>CH1903+ / LV95 (EPSG:2056)</option>
              <option value={4326}>WGS 84 (EPSG:4326)</option>
            </select>
          </label>
          {layer.provenance.partial && <p className="text-xs text-soft">{t('The layer holds a selection of the published objects, and so will the file.')}</p>}
          <div className="flex items-center gap-3">
            <button type="submit" className="btn btn-main" disabled={busy}><Download size={16} strokeWidth={1.8} />{busy ? t('Writing the file') : t('Export')}</button>
            {busy && !['csv', 'geojson', 'parquet'].includes(format) && <span className="text-xs text-soft">{t('The first time, the app loads a GIS library.')}</span>}
          </div>
          {status.kind === 'error' && <p role="alert" className="text-bad [overflow-wrap:anywhere]">{status.text}</p>}
          {status.kind === 'done' && (
            <div role="status" className="text-sm [overflow-wrap:anywhere]" data-testid="export-result">
              <p className="font-medium">{t('Saved as {name}', { name: status.name })}</p>
              {status.notes.length ? <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-soft">{status.notes.map((n) => <li key={n}>{n}</li>)}</ul>
                : <p className="mt-1 text-xs text-soft">{t('All objects and attributes are in it, unchanged.')}</p>}
            </div>
          )}
        </form>
      )}
    </Dialog>
  );
}
