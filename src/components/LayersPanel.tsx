import { ChevronDown, ChevronUp, Eye, EyeOff, LocateFixed, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isPointLayer } from '../geo/features.ts';
import { rangeOf, zoomToLayer } from '../geo/mapController.ts';
import { rampCss, RAMPS } from '../geo/ramps.ts';
import { symbologyOf } from '../geo/symbology.ts';
import { getLanguage, t } from '../i18n.ts';
import { addSampleLayers } from '../samples/index.ts';
import {
  isBackground, moveLayer, patchLayer, patchRasterStyle, patchVectorStyle, removeLayer, selectLayer, useLayers,
} from '../store/layers.ts';
import { errorText, notify, useWorkspace } from '../store/workspace.ts';
import type { Layer, RampName, RasterLayer, TileLayer, VectorLayer, VectorRenderer } from '../types.ts';
import { IconButton } from './ui.tsx';

const RAMP_NAMES = Object.keys(RAMPS) as RampName[];
const num = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString(getLanguage(), { maximumFractionDigits: 0 }) : String(Number(v.toPrecision(3))));

export function LayersPanel() {
  const { layers, selectedId } = useLayers();
  if (!layers.length) {
    return (
      <div className="p-4 text-soft">
        <p>{t('No layers yet. Ask for data in the chat, or drop a file anywhere on this page.')}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-line" onClick={() => useWorkspace.setState({ dialog: 'import' })}>{t('Import data')}</button>
          <button
            type="button" className="btn btn-line"
            onClick={() => void addSampleLayers().catch((e: unknown) => notify(errorText(e), 'error'))}
          >
            {t('Add sample layers')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <ul>{layers.map((l, i) => <LayerRow key={l.id} layer={l} open={l.id === selectedId} first={i === 0} last={i === layers.length - 1 || isBackground(layers[i + 1])} />)}</ul>
  );
}

function swatch(layer: Layer): string {
  if (layer.kind === 'raster') {
    return layer.style.mode === 'rgb' ? 'linear-gradient(135deg,#c26b5c,#7fae7a 50%,#5b8fc0)' : rampCss(layer.style.ramp);
  }
  if (layer.kind === 'tiles') return 'repeating-linear-gradient(45deg,#6fb7c9 0 3px,#e6c477 3px 6px)';
  const s = symbologyOf(layer);
  if (layer.style.renderer !== 'standard' || s.type === 'numeric') return rampCss(layer.style.ramp);
  if (s.type === 'category') return `linear-gradient(90deg, ${s.entries.slice(0, 4).map((e, i, a) => `${e.color} ${(i / a.length) * 100}% ${((i + 1) / a.length) * 100}%`).join(', ') || `${s.other}, ${s.other}`})`;
  return s.color;
}

function LayerRow({ layer, open, first, last }: { layer: Layer; open: boolean; first: boolean; last: boolean }) {
  return (
    <li className={`border-b border-line ${open ? 'bg-deep/50' : ''}`} data-testid="layer">
      <div className="flex items-center gap-1.5 py-1.5 pr-1.5 pl-2">
        <IconButton icon={layer.visible ? Eye : EyeOff} label={layer.visible ? t('Hide layer') : t('Show layer')} onClick={() => patchLayer(layer.id, { visible: !layer.visible })} />
        <span className="h-4 w-5 shrink-0 rounded-sm" style={{ background: swatch(layer) }} />
        <button
          type="button" aria-expanded={open} onClick={() => selectLayer(open ? null : layer.id)}
          className={`min-w-0 flex-1 truncate text-left font-medium ${layer.visible ? '' : 'text-soft'}`} title={layer.name}
        >
          {layer.name}
        </button>
        <IconButton icon={LocateFixed} label={t('Zoom to layer')} disabled={!layer.bbox} onClick={() => zoomToLayer(layer.id)} />
        <IconButton icon={Trash2} label={t('Remove layer')} onClick={() => removeLayer(layer.id)} />
      </div>
      {open && (
        <div className="space-y-3 px-3 pb-3.5">
          <div className="flex items-end gap-2">
            <label className="flex-1">
              <span className="label">{t('Opacity')}, {Math.round(layer.opacity * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={layer.opacity} onChange={(e) => patchLayer(layer.id, { opacity: Number(e.target.value) })} />
            </label>
            <IconButton icon={ChevronUp} label={t('Move up')} disabled={first || isBackground(layer)} onClick={() => moveLayer(layer.id, -1)} />
            <IconButton icon={ChevronDown} label={t('Move down')} disabled={last} onClick={() => moveLayer(layer.id, 1)} />
          </div>
          {layer.kind === 'vector' ? <VectorOptions layer={layer} /> : layer.kind === 'raster' ? <RasterOptions layer={layer} /> : <TileOptions key={layer.id} layer={layer} />}
        </div>
      )}
    </li>
  );
}

function RampPicker({ value, onChange }: { value: RampName; onChange: (r: RampName) => void }) {
  return (
    <div role="radiogroup" aria-label={t('Color ramp')} className="grid grid-cols-3 gap-1.5">
      {RAMP_NAMES.map((r) => (
        <button
          key={r} type="button" role="radio" aria-checked={r === value} aria-label={r} title={r} onClick={() => onChange(r)}
          className={`h-4 rounded-sm ${r === value ? 'outline-2 outline-offset-1 outline-ink' : ''}`} style={{ background: rampCss(r) }}
        />
      ))}
    </div>
  );
}

function VectorOptions({ layer }: { layer: VectorLayer }) {
  const { style } = layer;
  const set = (s: Partial<VectorLayer['style']>) => patchVectorStyle(layer.id, s);
  const s = symbologyOf(layer);
  const points = isPointLayer(layer.geometryTypes);
  return (
    <>
      <p className="text-xs text-soft">
        {layer.data.features.length.toLocaleString(getLanguage())} {layer.data.features.length === 1 ? t('feature') : t('features')}. {t('In SQL')}: <code className="font-mono break-all text-ink select-all">{layer.table}</code>
      </p>
      {points && (
        <label className="block">
          <span className="label">{t('Draw points as')}</span>
          <select className="field" value={style.renderer} onChange={(e) => set({ renderer: e.target.value as VectorRenderer })}>
            <option value="standard">{t('Points')}</option>
            <option value="heatmap">{t('Heatmap')}</option>
            <option value="hexbin">{t('Hexagon bins')}</option>
          </select>
        </label>
      )}
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="label">{style.renderer === 'standard' ? t('Color by') : t('Weight by')}</span>
          <select className="field" value={style.colorBy ?? ''} onChange={(e) => set({ colorBy: e.target.value || null })}>
            <option value="">{style.renderer === 'standard' ? t('Single color') : t('Number of points')}</option>
            {layer.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>
        {s.type === 'single' && style.renderer === 'standard' && (
          <input type="color" aria-label={t('Layer color')} value={/^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#6fb7c9'} onChange={(e) => set({ color: e.target.value })} />
        )}
      </div>
      {(s.type === 'numeric' || style.renderer !== 'standard') && <RampPicker value={style.ramp} onChange={(ramp) => set({ ramp })} />}
      {style.renderer === 'standard' && s.type === 'numeric' && (
        <div className="flex justify-between text-xs text-soft tabular-nums"><span>{num(s.min)}</span><span>{num(s.max)}</span></div>
      )}
      {style.renderer === 'standard' && s.type === 'category' && (
        <ul className="space-y-0.5 text-xs">
          {s.entries.map((e) => (
            <li key={e.label} className="flex items-center gap-2"><span className="size-3 shrink-0 rounded-sm" style={{ background: e.color }} /><span className="truncate">{e.label}</span></li>
          ))}
          <li className="flex items-center gap-2 text-soft"><span className="size-3 shrink-0 rounded-sm" style={{ background: s.other }} />{t('Other')}</li>
        </ul>
      )}
      <label className="block">
        <span className="label">{points ? t('Point size') : t('Line width')}</span>
        <input
          type="range" min={points ? 1 : 0} max={points ? 20 : 8} step={0.5} value={points ? style.radius : style.lineWidth}
          onChange={(e) => set(points ? { radius: Number(e.target.value) } : { lineWidth: Number(e.target.value) })}
        />
      </label>
      {layer.geometryTypes.some((t) => t.endsWith('Polygon')) && (
        <label className="block">
          <span className="label">{t('Fill')}</span>
          <input type="range" min={0} max={1} step={0.05} value={style.fillOpacity} onChange={(e) => set({ fillOpacity: Number(e.target.value) })} />
        </label>
      )}
    </>
  );
}

function TileOptions({ layer }: { layer: TileLayer }) {
  const [legend, setLegend] = useState(layer.legend);
  return (
    <>
      <p className="text-xs text-soft">
        {layer.background ? t('Background map') : t('Map image')}, {layer.source.type.toUpperCase()}. {layer.attribution}.{' '}
        {!layer.background && layer.source.type === 'wms' && t('Click the map to read values.')}
      </p>
      {legend && (
        <div className="max-h-72 overflow-auto rounded bg-white p-2">
          <img src={legend} alt={t('Legend')} className="max-w-none" onError={() => setLegend(null)} />
        </div>
      )}
    </>
  );
}

function RasterOptions({ layer }: { layer: RasterLayer }) {
  const [range, setRange] = useState<[number, number] | null>(null);
  useEffect(() => {
    let live = true;
    rangeOf(layer).then((r) => live && setRange(r), () => {});
    return () => void (live = false);
  }, [layer]);
  const commit = (i: 0 | 1, text: string) => {
    const v = Number(text);
    if (!range || text === '' || !Number.isFinite(v) || v === range[i]) return;
    const next: [number, number] = i === 0 ? [v, range[1]] : [range[0], v];
    if (next[0] < next[1]) patchRasterStyle(layer.id, { range: next });
    else notify(t('The minimum must be below the maximum.'), 'error');
  };
  return (
    <>
      <p className="text-xs text-soft">
        {layer.style.mode === 'normalized-difference' ? t('Normalized difference of bands') : layer.style.bands.length > 1 ? t('Bands') : t('Band')} {layer.style.bands.join(', ')}. {t('Click the map to read values.')}
      </p>
      {layer.style.mode !== 'rgb' && <RampPicker value={layer.style.ramp} onChange={(ramp) => patchRasterStyle(layer.id, { ramp })} />}
      {range && (
        <div className="grid grid-cols-2 gap-2" key={range.join()}>
          {(['Minimum', 'Maximum'] as const).map((label, i) => (
            <label key={label}>
              <span className="label">{t(label)}</span>
              <input
                className="field tabular-nums" inputMode="decimal" defaultValue={Number(range[i as 0 | 1].toPrecision(4))}
                onBlur={(e) => e.target.value !== e.target.defaultValue && commit(i as 0 | 1, e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
            </label>
          ))}
        </div>
      )}
    </>
  );
}
