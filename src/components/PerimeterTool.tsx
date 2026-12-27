import { Check, LocateFixed, Pencil, Pentagon, SquareDashed, Trash2 } from 'lucide-react';
import * as turf from '@turf/turf';
import { useEffect, useState } from 'react';
import { download } from '../geo/exporters.ts';
import { clearPerimeter, drawingsToPerimeter, editPerimeter, fitBounds, setDrawMode } from '../geo/mapController.ts';
import { Pace } from '../geo/pace.ts';
import { MAX_GROUPS, reportSteps, type PerimeterRule, type Report, type Row, type Selection } from '../geo/perimeter.ts';
import { reportCsv } from '../geo/perimeterCsv.ts';
import { areaOf, perimeterOf } from '../geo/planar.ts';
import { formatArea, formatLength } from '../geo/tools.ts';
import { getLanguage, t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { addPerimeterLayer, isPerimeter, keepSelections, selectionOf, usePerimeter } from '../store/perimeter.ts';
import { errorText, notify, openPanel } from '../store/workspace.ts';
import type { BBox, VectorLayer } from '../types.ts';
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

const count = (n: number) => n.toLocaleString(getLanguage());
const percent = (v: number) => v.toLocaleString(getLanguage(), { style: 'percent', maximumFractionDigits: 1 });
const value = (v: number) => v.toLocaleString(getLanguage(), { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 });

async function runReport(selection: Selection, perimeterArea: number, field: string | null, signal?: AbortSignal): Promise<Report> {
  const pace = new Pace();
  const steps = reportSteps(selection, perimeterArea, field);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await pace.breathe();
    signal?.throwIfAborted();
  }
}

/** Draw the perimeter of a site, show only what is inside, and evaluate it. */
export function PerimeterTool() {
  const { area, settled, crossed, only, rule, around, busy, editing } = usePerimeter();
  usePerimeter((s) => s.selections);
  const { drawMode, drawn } = useMap();
  const layers = useLayers((s) => s.layers).filter((l): l is VectorLayer => l.kind === 'vector' && l.visible);
  const [fields, setFields] = useState<Record<string, string>>({});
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
      const field = fields[layer.id] || null;
      if (selection) reports.push({ layer, field, report: await runReport(selection, size, field) });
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
          <div className="space-y-2" data-testid="perimeter-report">
            <h4 className="font-semibold">{t('What is inside')}</h4>
            {!layers.length && <p className="text-soft">{t('No data layer is visible. Ask in the chat, for example: Load all buildings in the perimeter')}</p>}
            {layers.map((l) => (
              <LayerReport key={l.id} layer={l} area={areaOf(settled.area)} field={fields[l.id] ?? ''} onField={(f) => setFields((s) => ({ ...s, [l.id]: f }))} />
            ))}
            {busy && <p className="text-xs text-soft" role="status">{t('Selecting in {layer}', { layer: busy.layer })} ({percent(busy.done / Math.max(1, busy.total))})</p>}
            {layers.length > 0 && <p className="text-xs text-soft">{t('Areas and lengths count only the part inside the perimeter. Overlapping areas count once. Map images are cut but not evaluated.')}</p>}
          </div>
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

const SHORT = 8;

function LayerReport({ layer, area, field, onField }: { layer: VectorLayer; area: number; field: string; onField: (field: string) => void }) {
  const selection = selectionOf(layer);
  const [report, setReport] = useState<{ report: Report; field: string } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!selection) return;
    const abort = new AbortController();
    runReport(selection, area, field || null, abort.signal).then(
      (r) => !abort.signal.aborted && setReport({ report: r, field }),
      (e: unknown) => !abort.signal.aborted && notify(errorText(e), 'error'),
    );
    return () => abort.abort();
  }, [selection, area, field]);
  const found = selection?.shown.features.length ?? 0;
  const r = report?.report;
  const rows = report?.field === field ? (r?.groups ?? []) : [];
  const { numbers, distinct } = r ?? { numbers: null, distinct: 0 };
  return (
    <article className="rounded border border-line p-2" aria-label={layer.name} data-testid="perimeter-layer">
      <div className="flex items-baseline justify-between gap-2">
        <h5 className="min-w-0 truncate font-medium" title={layer.name}>{layer.name}</h5>
        <span className="shrink-0 text-xs text-soft tabular-nums">{selection ? t('{n} of {total}', { n: count(found), total: count(selection.total) }) : '…'}</span>
      </div>
      {!!selection?.damaged && <p className="text-xs text-bad">{t('{n} objects with a damaged outline are left out.', { n: count(selection.damaged) })}</p>}
      {found > 0 && r && <Amount row={r.total} />}
      {found > 0 && layer.fields.length > 0 && (
        <select className="field mt-1.5" aria-label={t('Break down {layer} by', { layer: layer.name })} value={field} onChange={(e) => { setAll(false); onField(e.target.value); }}>
          <option value="">{t('Break down by attribute')}</option>
          {layer.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
        </select>
      )}
      {field && report?.field === field && numbers && (
        <dl className="mt-1.5 grid grid-cols-2 gap-x-3 text-xs tabular-nums">
          {([['Sum', numbers.sum], ['Average', numbers.mean], ['Minimum', numbers.min], ['Maximum', numbers.max]] as const).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2"><dt className="text-soft">{t(k)}</dt><dd>{value(v)}</dd></div>
          ))}
        </dl>
      )}
      {field && report?.field === field && !rows.length && !numbers && <p className="mt-1.5 text-xs text-soft">{t('{n} different values, more than the {max} that can be listed.', { n: count(distinct), max: MAX_GROUPS })}</p>}
      {field && rows.length > 0 && (
        <ul className="mt-1.5 space-y-1.5">
          {(all ? rows : rows.slice(0, SHORT)).map((row) => (
            <li key={row.value}>
              <div className="flex justify-between gap-2 text-xs"><span className="min-w-0 truncate" title={row.value ?? ''}>{row.value || t('No value')}</span><span className="shrink-0 text-soft tabular-nums">{count(row.count)}</span></div>
              <Amount row={row} />
            </li>
          ))}
          {rows.length > SHORT && !all && <li><button type="button" className="text-xs text-shoal underline" onClick={() => setAll(true)}>{t('Show all {n}', { n: rows.length })}</button></li>}
        </ul>
      )}
    </article>
  );
}

function Amount({ row }: { row: Row }) {
  if (row.area > 0) {
    return (
      <div className="mt-0.5 text-xs tabular-nums">
        <div className="flex justify-between gap-2"><span>{formatArea(row.area)}</span><span className="text-soft">{percent(row.share)}</span></div>
        <div className="mt-0.5 h-1 rounded bg-raised"><div className="h-full rounded bg-shoal" style={{ width: `${Math.min(100, row.share * 100)}%` }} /></div>
      </div>
    );
  }
  return row.length > 0 ? <p className="mt-0.5 text-xs tabular-nums">{formatLength(row.length)}</p> : null;
}
