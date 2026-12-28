import { Check, LocateFixed, Pencil, Pentagon, SquareDashed, Trash2 } from 'lucide-react';
import * as turf from '@turf/turf';
import { useState } from 'react';
import { download } from '../geo/exporters.ts';
import { clearPerimeter, drawingsToPerimeter, editPerimeter, fitBounds, setDrawMode } from '../geo/mapController.ts';
import type { PerimeterRule, Report } from '../geo/perimeter.ts';
import { reportCsv } from '../geo/perimeterCsv.ts';
import { areaOf, perimeterOf } from '../geo/planar.ts';
import { likelyField } from '../geo/statistics.ts';
import { loadImageAsData } from '../geoservices/asData.ts';
import { formatArea, formatLength } from '../geo/tools.ts';
import { getLanguage, t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { addPerimeterLayer, isPerimeter, keepSelections, selectionOf, usePerimeter } from '../store/perimeter.ts';
import { errorText, notify, openPanel } from '../store/workspace.ts';
import type { BBox, TileLayer, VectorLayer } from '../types.ts';
import { LayerReport, runReport, type Choice } from './LayerReport.tsx';
import { IconButton } from './ui.tsx';

const RULES: { id: PerimeterRule; label: string }[] = [
  { id: 'cut', label: 'Cut objects at the edge' },
  { id: 'touch', label: 'Whole objects that reach into it' },
  { id: 'inside', label: 'Only objects fully inside' },
];
const AROUND = [
  { id: 'dim', label: 'Dimmed' },
  { id: 'hide', label: 'Hidden' },
  { id: 'show', label: 'Normal' },
] as const;

const percent = (v: number) => v.toLocaleString(getLanguage(), { style: 'percent', maximumFractionDigits: 1 });

/** Draw the perimeter of a site, show only what is inside, and evaluate it. */
export function PerimeterTool() {
  const { area, settled, crossed, only, rule, around, busy, editing } = usePerimeter();
  usePerimeter((s) => s.selections);
  const { drawMode, drawn } = useMap();
  const visible = useLayers((s) => s.layers).filter((l) => l.visible);
  const layers = visible.filter((l): l is VectorLayer => l.kind === 'vector');
  const images = visible.filter((l): l is TileLayer => l.kind === 'tiles' && !l.background);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  // A chart appears at once, for the field that most likely matters.
  const choiceOf = (l: VectorLayer): Choice => {
    const own = choices[l.id];
    return own && (!own.field || l.fields.some((f) => f.name === own.field)) ? own : { field: likelyField(l), options: {} };
  };
  const drawing = drawMode === 'perimeter' || drawMode === 'perimeter-box';
  const exists = !!area || crossed;
  const others = drawn.some((f) => f.geometry.type === 'Polygon' && !isPerimeter(f));

  const start = (mode: 'perimeter' | 'perimeter-box') => {
    if (editing) editPerimeter(false);
    setDrawMode(drawMode === mode ? 'select' : mode);
  };
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  const saveTable = async () => {
    if (!settled) return;
    const size = areaOf(settled.area);
    const reports: { layer: VectorLayer; field: string | null; report: Report }[] = [];
    for (const layer of layers) {
      const selection = selectionOf(layer);
      const { field, options } = choiceOf(layer);
      if (selection) reports.push({ layer, field: field || null, report: await runReport(selection, size, field || null, layer, options) });
    }
    download('perimeter.csv', new Blob([reportCsv(size, perimeterOf(settled.area), reports)], { type: 'text/csv' }));
  };
  const keep = () => {
    const names = keepSelections();
    if (!names.length) return notify(t('Nothing is selected yet.'), 'error');
    notify(t('Added {name}', { name: names.join(', ') }));
    openPanel('layers');
  };

  return (
    <section aria-label={t('Perimeter')} className="space-y-3 border-b border-line p-3">
      <div>
        <h3 className="font-semibold">{t('Perimeter')}</h3>
        {!exists && <p className="mt-0.5 text-soft">{t('Draw the area of your project. The map then shows only what is inside, and you see what it contains.')}</p>}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <button type="button" aria-pressed={drawMode === 'perimeter'} title={exists ? t('Add another area') : undefined} onClick={() => start('perimeter')} className={`btn ${exists || drawing ? 'btn-line' : 'btn-main'} ${drawMode === 'perimeter' ? 'bg-raised !text-shoal' : ''}`}>
          <Pentagon size={15} /> {t('Polygon')}
        </button>
        <button type="button" aria-pressed={drawMode === 'perimeter-box'} title={exists ? t('Add another area') : undefined} onClick={() => start('perimeter-box')} className={`btn btn-line ${drawMode === 'perimeter-box' ? 'bg-raised !text-shoal' : ''}`}>
          <SquareDashed size={15} /> {t('Rectangle')}
        </button>
        {others && !drawing && <button type="button" className="btn btn-line col-span-2" onClick={drawingsToPerimeter}>{t('Use the drawn shapes')}</button>}
      </div>
      {crossed && <p className="text-bad" role="alert">{t('The outline of the perimeter crosses itself. Move a corner so that it no longer does.')}</p>}
      {exists && (
        <div className="flex items-center gap-0.5">
          <p className="min-w-0 flex-1 tabular-nums" data-testid="perimeter-size">
            {area && <><b className="font-semibold">{formatArea(areaOf(area))}</b><span className="block text-xs text-soft">{t('perimeter')} {formatLength(perimeterOf(area))}</span></>}
          </p>
          <IconButton icon={editing ? Check : Pencil} active={editing} label={t(editing ? 'Finish editing' : 'Move corners')} onClick={() => editPerimeter(!editing)} />
          <IconButton icon={LocateFixed} label={t('Zoom to perimeter')} disabled={!area} onClick={() => area && fitBounds(turf.bbox(area) as BBox)} />
          <IconButton icon={Trash2} label={t('Remove perimeter')} onClick={clearPerimeter} />
        </div>
      )}
      {editing && <p className="text-xs text-soft">{t('Click the outline or inside it, then drag the corners. A right click removes a corner.')}</p>}
      {area && settled && (
        <>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="accent-shoal" checked={only} onChange={(e) => usePerimeter.setState({ only: e.target.checked })} /> {t('Show layers only inside the perimeter')}
          </label>
          <div className="space-y-2" data-testid="perimeter-report">
            <h4 className="font-semibold">{t('What is inside')}</h4>
            {!layers.length && !images.length && <p className="text-soft">{t('No data layer is visible. Ask in the chat, for example: Load all buildings in the perimeter')}</p>}
            {layers.map((l) => (
              <LayerReport key={l.id} layer={l} area={areaOf(settled.area)} choice={choiceOf(l)} onChoice={(c) => setChoices((s) => ({ ...s, [l.id]: c }))} />
            ))}
            {images.map((l) => <ImageLayer key={l.id} layer={l} />)}
            {busy && <p className="text-xs text-soft" role="status">{t('Selecting in {layer}', { layer: busy.layer })} ({percent(busy.done / Math.max(1, busy.total))})</p>}
            {layers.length > 0 && <p className="text-xs text-soft">{t('Areas and lengths count only the part inside the perimeter. Overlapping areas count once.')}</p>}
          </div>
          <label className="block">
            <span className="label">{t('Objects at the edge')}</span>
            <select className="field" value={rule} onChange={(e) => usePerimeter.setState({ rule: e.target.value as PerimeterRule })}>
              {RULES.map((r) => <option key={r.id} value={r.id}>{t(r.label)}</option>)}
            </select>
          </label>
          {only && (
            <label className="block">
              <span className="label">{t('Map around it')}</span>
              <select className="field" value={around} onChange={(e) => usePerimeter.setState({ around: e.target.value as 'dim' })}>
                {AROUND.map((a) => <option key={a.id} value={a.id}>{t(a.label)}</option>)}
              </select>
            </label>
          )}
          <div className="grid gap-1.5">
            <button type="button" className="btn btn-main" disabled={!layers.length || !!busy} onClick={() => attempt(keep)}>{t('Keep selection as new layers')}</button>
            <button type="button" className="btn btn-line" disabled={!layers.length || !!busy} onClick={() => void saveTable().catch((e: unknown) => notify(errorText(e), 'error'))}>{t('Save evaluation as CSV')}</button>
            <button type="button" className="btn btn-line" onClick={() => attempt(() => notify(t('Added {name}', { name: addPerimeterLayer().name })))}>{t('Add perimeter as a layer')}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** A map image holds colors, not values. Often the same dataset is there as data too. */
function ImageLayer({ layer }: { layer: TileLayer }) {
  const [loaded, setLoaded] = useState<number | null>(null);
  const load = async () => {
    const area = usePerimeter.getState().settled?.area;
    if (!area) return;
    setLoaded(0);
    try {
      const { name, note } = await loadImageAsData(layer, area, { signal: AbortSignal.timeout(300_000), onProgress: setLoaded });
      notify([t('Added {name}', { name }), note].filter(Boolean).join('. '));
    } catch (e) {
      notify(errorText(e), 'error');
    }
    setLoaded(null);
  };
  return (
    <article className="rounded border border-line p-2" aria-label={layer.name}>
      <h5 className="truncate font-medium" title={layer.name}>{layer.name}</h5>
      <p className="text-xs text-soft">{t('This is a map image. It has no values to evaluate.')}</p>
      <button type="button" className="btn btn-line mt-1.5 w-full" disabled={loaded !== null} onClick={() => void load()}>{loaded === null ? t('Load as data and evaluate') : `${t('Loading')}${loaded ? ` ${loaded.toLocaleString(getLanguage())}` : ''}`}</button>
    </article>
  );
}
