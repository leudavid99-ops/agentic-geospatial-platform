import { useEffect, useRef, useState } from 'react';
import { download } from '../geo/exporters.ts';
import { tableName } from '../geo/features.ts';
import { Pace } from '../geo/pace.ts';
import { MAX_GROUPS, reportSteps, type Report, type Row, type Selection } from '../geo/perimeter.ts';
import { weightText } from '../geo/perimeterCsv.ts';
import { bins, isCaption, weightFields, type NumberKind, type NumberOptions, type Numbers, type Weight } from '../geo/statistics.ts';
import { formatArea, formatLength } from '../geo/tools.ts';
import { getLanguage, t } from '../i18n.ts';
import { selectionOf } from '../store/perimeter.ts';
import { errorText, notify } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { Bars, chartImage, Histogram, short, type BarRow } from './StatChart.tsx';

const count = (n: number) => n.toLocaleString(getLanguage());
const percent = (v: number) => v.toLocaleString(getLanguage(), { style: 'percent', maximumFractionDigits: 1 });
const objects = (n: number) => (n === 1 ? t('1 object') : t('{n} objects', { n: count(n) }));

export async function runReport(selection: Selection, perimeterArea: number, field: string | null, layer: VectorLayer, options: NumberOptions, signal?: AbortSignal): Promise<Report> {
  const pace = new Pace();
  const steps = reportSteps(selection, perimeterArea, field, layer.fields, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await pace.breathe();
    signal?.throwIfAborted();
  }
}

/** What to evaluate in a layer. */
export interface Choice { field: string; options: NumberOptions }

const SHORT = 10;
/** Up to this many objects, one bar for each says more than a distribution. */
const FEW = 12;

/** The evaluation of one layer inside the perimeter, with its chart. */
export function LayerReport({ layer, area, choice, onChoice }: { layer: VectorLayer; area: number; choice: Choice; onChoice: (choice: Choice) => void }) {
  const selection = selectionOf(layer);
  const { field, options } = choice;
  const [result, setResult] = useState<{ report: Report; field: string } | null>(null);
  const [view, setView] = useState<'spread' | 'objects' | null>(null);
  const [all, setAll] = useState(false);
  const root = useRef<HTMLElement>(null);
  const { kind, weight } = options;
  const weightKey = weight && (weight.by === 'field' ? `field ${weight.field}` : weight.by);
  useEffect(() => {
    if (!selection) return;
    const abort = new AbortController();
    runReport(selection, area, field || null, layer, options, abort.signal).then(
      (report) => !abort.signal.aborted && setResult({ report, field }),
      (e: unknown) => !abort.signal.aborted && notify(errorText(e), 'error'),
    );
    return () => abort.abort();
  }, [selection, area, field, kind, weightKey]);

  const found = selection?.shown.features.length ?? 0;
  const report = result?.field === field ? result.report : null;
  const n = report?.numbers ?? null;
  const groups = report?.groups ?? [];
  // A number with few whole values, such as storeys, is easier to read as one bar per value.
  const whole = !!n && groups.length > 0 && n.count > FEW && n.items.every((i) => Number.isInteger(i.value));
  const shown = !n || whole ? 'groups' : (view ?? (n.count <= FEW ? 'objects' : 'spread'));
  const unit = n?.percent ? ' %' : '';
  const rows: BarRow[] = shown === 'groups' ? groups.map((g) => groupRow(g, found)) : shown === 'objects' && n ? n.items.map((i) => ({ name: i.label, value: i.value, text: short(i.value) + unit, detail: `${field}: ${short(i.value)}${unit}` })) : [];
  const listed = all ? rows : rows.slice(0, SHORT);

  const saveImage = async () => {
    const svg = root.current?.querySelector<SVGSVGElement>('[data-chart] svg');
    if (!svg) return;
    const notes = [
      `${t('Perimeter')}: ${formatArea(area)}, ${objects(found)}`,
      ...(n ? [facts(n, unit)] : []),
      ...(listed.length < rows.length ? [t('{n} of {total}', { n: listed.length, total: rows.length })] : []),
    ];
    download(`${tableName(`${layer.name} ${field}`)}.png`, await chartImage(svg, layer.name.includes(field) ? layer.name : `${layer.name}: ${field}`, notes));
  };

  return (
    <article ref={root} className="rounded border border-line p-2" aria-label={layer.name} data-testid="perimeter-layer">
      <div className="flex items-baseline justify-between gap-2">
        <h5 className="min-w-0 truncate font-medium" title={layer.name}>{layer.name}</h5>
        <span className="shrink-0 text-xs text-soft tabular-nums">{selection ? t('{n} of {total}', { n: count(found), total: count(selection.total) }) : '…'}</span>
      </div>
      {!!selection?.damaged && <p className="text-xs text-bad">{t('{n} objects with a damaged outline are left out.', { n: count(selection.damaged) })}</p>}
      {'partial' in layer.provenance && layer.provenance.partial && <p className="text-xs text-soft">{t('Only a part of this dataset is loaded, so objects may be missing here.')}</p>}
      {selection && !found && <p className="text-xs text-soft">{t('Nothing of this layer lies inside.')}</p>}
      {found > 0 && result && <Amount row={result.report.total} />}
      {found > 0 && layer.fields.length > 0 && (
        <select className="field mt-1.5" aria-label={t('Evaluate {layer} by', { layer: layer.name })} value={field} onChange={(e) => { setAll(false); setView(null); onChoice({ field: e.target.value, options: {} }); }}>
          <option value="">{t('No attribute')}</option>
          {layer.fields.filter((f) => f.name === field || !isCaption(f.name, layer.fields)).map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
        </select>
      )}
      {found > 0 && field && report && (
        <div className="mt-2 space-y-2">
          {n && <Figures n={n} unit={unit} />}
          {n && !whole && (
            <div role="radiogroup" aria-label={t('Chart')} className="flex gap-1">
              {([['spread', 'Distribution'], ['objects', 'Single objects']] as const).map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={shown === id} onClick={() => setView(id)} className={`rounded border px-2 py-0.5 text-xs ${shown === id ? 'border-shoal bg-raised' : 'border-line hover:bg-raised'}`}>{t(label)}</button>
              ))}
            </div>
          )}
          {n && shown === 'spread' && <Histogram bins={bins(n.items.map((i) => i.value))} mean={n.mean} unit={unit} field={field} />}
          {listed.length > 0 && <Bars rows={listed} label={field} most={Math.max(...rows.map((r) => r.value))} />}
          {rows.length > SHORT && <button type="button" className="text-xs text-shoal underline" onClick={() => setAll(!all)}>{all ? t('Show fewer') : t('Show all {n}', { n: count(rows.length) })}</button>}
          {!n && !groups.length && <p className="text-xs text-soft">{t('{n} different values, more than the {max} that can be listed.', { n: count(report.distinct), max: MAX_GROUPS })}</p>}
          {n && <Method n={n} field={field} layer={layer} onChange={(o) => onChoice({ field, options: { ...options, ...o } })} />}
          {(rows.length > 0 || shown === 'spread') && <button type="button" className="text-xs text-shoal underline" onClick={() => void saveImage().catch((e: unknown) => notify(errorText(e), 'error'))}>{t('Save chart as an image')}</button>}
        </div>
      )}
    </article>
  );
}

function groupRow(g: Row, total: number): BarRow {
  const name = g.value || t('No value');
  const quiet = !g.value;
  if (g.area > 0) return { name, quiet, value: g.share, text: percent(g.share), detail: `${formatArea(g.area)}, ${percent(g.share)}, ${objects(g.count)}` };
  if (g.length > 0) return { name, quiet, value: g.length, text: formatLength(g.length), detail: `${formatLength(g.length)}, ${objects(g.count)}` };
  return { name, quiet, value: g.count, text: count(g.count), detail: `${objects(g.count)}, ${percent(g.count / total)}` };
}

const facts = (n: Numbers, unit: string) => [
  ...(n.sum === null ? [] : [`${t('Sum')} ${short(n.sum)}`]), `${t('Average')} ${short(n.mean)}${unit} (${t('weighted by {what}', { what: weightText(n.weight) })})`,
  `${t('Median')} ${short(n.median)}${unit}`, ...(n.missing ? [t('{n} without a value', { n: count(n.missing) })] : []),
].join(', ');

function Figures({ n, unit }: { n: Numbers; unit: string }) {
  const main = n.sum === null ? { label: t('Average'), value: `${short(n.mean)}${unit}` } : { label: t(n.estimated ? 'Sum, estimated' : 'Sum'), value: short(n.sum) };
  const rest: [string, string][] = [
    ...(n.sum === null ? [] : [[t('Average per object'), short(n.mean)] as [string, string]]),
    [t('Median'), short(n.median) + unit], [t('Range'), `${short(n.min)}–${short(n.max)}${unit}`],
    ...(n.all ? [[t('Average of all {n} loaded', { n: count(n.all.count) }), short(n.all.mean) + unit] as [string, string]] : []),
  ];
  return (
    <div data-testid="perimeter-figures">
      <p><span className="text-xs text-soft">{main.label}</span><b className="block text-lg leading-tight font-semibold">{main.value}</b></p>
      <dl className="mt-1 text-xs tabular-nums">
        {rest.map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt className="text-soft">{k}</dt><dd>{v}</dd></div>)}
      </dl>
    </div>
  );
}

/** How the figures were worked out, and the choices behind them. */
function Method({ n, field, layer, onChange }: { n: Numbers; field: string; layer: VectorLayer; onChange: (o: NumberOptions) => void }) {
  const people = weightFields(field, layer.fields);
  const key = (w: Weight) => (w.by === 'field' ? `field:${w.field}` : w.by);
  const pick = (v: string): Weight => (v.startsWith('field:') ? { by: 'field', field: v.slice(6) } : { by: v as 'size' | 'equal' });
  const points = layer.geometryTypes.every((g) => g.endsWith('Point'));
  return (
    <div className="space-y-1.5 text-xs text-soft">
      {n.missing > 0 && <p>{t('{n} of {total} objects have no value, for example for privacy, and are left out.', { n: count(n.missing), total: count(n.missing + n.count) })}</p>}
      {n.estimated && <p>{t('Objects cut at the edge count with the part of their size that is inside, as if the values were spread evenly.')}</p>}
      {n.percent && n.weight.by !== 'field' && <p>{t('This is an average over the objects, not over people. An exact rate for the area needs the basis of each value, such as the number of residents.')}</p>}
      <details>
        <summary className="cursor-pointer text-shoal">{t('Change the calculation')}</summary>
        <label className="mt-1.5 block">
          <span className="label">{t('The numbers are')}</span>
          <select className="field" value={n.kind} onChange={(e) => onChange({ kind: e.target.value as NumberKind, weight: undefined })}>
            <option value="rate">{t('Rates or measurements (average)')}</option>
            <option value="amount">{t('Amounts (can be added up)')}</option>
          </select>
        </label>
        <label className="mt-1.5 block">
          <span className="label">{t('Average weighted by')}</span>
          <select className="field" value={key(n.weight)} onChange={(e) => onChange({ weight: pick(e.target.value) })}>
            {!points && <option value="size">{t('Size inside the perimeter')}</option>}
            <option value="equal">{t('Every object the same')}</option>
            {people.map((f) => <option key={f} value={`field:${f}`}>{f}</option>)}
          </select>
        </label>
      </details>
    </div>
  );
}

function Amount({ row }: { row: Row }) {
  if (row.area > 0) {
    return (
      <div className="mt-0.5 text-xs tabular-nums">
        <div className="flex justify-between gap-2"><span>{formatArea(row.area)}</span><span className="text-soft">{t('{share} of the perimeter', { share: percent(row.share) })}</span></div>
      </div>
    );
  }
  return row.length > 0 ? <p className="mt-0.5 text-xs tabular-nums">{formatLength(row.length)}</p> : null;
}
