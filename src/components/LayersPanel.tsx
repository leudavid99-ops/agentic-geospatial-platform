import { ChevronDown, ChevronUp, Eye, EyeOff, LocateFixed, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isPointLayer } from '../geo/features.ts';
import { rangeOf, zoomToLayer } from '../geo/mapController.ts';
import { rampCss, RAMPS } from '../geo/ramps.ts';
import { symbologyOf } from '../geo/symbology.ts';
import { applyTool, TOOLS, type ToolId } from '../geo/tools.ts';
import { addSampleLayers } from '../samples/index.ts';
import {
  moveLayer, patchLayer, patchRasterStyle, patchVectorStyle, removeLayer, selectLayer, useLayers,
} from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { errorText, notify, useWorkspace } from '../store/workspace.ts';
import type { Layer, RampName, RasterLayer, VectorLayer, VectorRenderer } from '../types.ts';
import { IconButton } from './ui.tsx';

const RAMP_NAMES = Object.keys(RAMPS) as RampName[];
const num = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString('en', { maximumFractionDigits: 0 }) : String(Number(v.toPrecision(3))));

export function LayersPanel() {
  const { layers, selectedId } = useLayers();
  if (!layers.length) {
    return (
      <div className="p-4 text-soft">
        <p>No layers yet. Drop a file anywhere on this page, search for imagery, or run a script.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-line" onClick={() => useWorkspace.setState({ dialog: 'import' })}>Import data</button>
          <button
            type="button" className="btn btn-line"
            onClick={() => void addSampleLayers().catch((e: unknown) => notify(errorText(e), 'error'))}
          >
            Add sample layers
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <ul>{layers.map((l, i) => <LayerRow key={l.id} layer={l} open={l.id === selectedId} first={i === 0} last={i === layers.length - 1} />)}</ul>
      <VectorTools />
    </>
  );
}

function swatch(layer: Layer): string {
  if (layer.kind === 'raster') {
    return layer.style.mode === 'rgb' ? 'linear-gradient(135deg,#c26b5c,#7fae7a 50%,#5b8fc0)' : rampCss(layer.style.ramp);
  }
  const s = symbologyOf(layer);
  if (layer.style.renderer !== 'standard' || s.type === 'numeric') return rampCss(layer.style.ramp);
  if (s.type === 'category') return `linear-gradient(90deg, ${s.entries.slice(0, 4).map((e, i, a) => `${e.color} ${(i / a.length) * 100}% ${((i + 1) / a.length) * 100}%`).join(', ') || `${s.other}, ${s.other}`})`;
  return s.color;
}

function LayerRow({ layer, open, first, last }: { layer: Layer; open: boolean; first: boolean; last: boolean }) {
  return (
    <li className={`border-b border-line ${open ? 'bg-deep/50' : ''}`} data-testid="layer">
      <div className="flex items-center gap-1.5 py-1.5 pr-1.5 pl-2">
        <IconButton icon={layer.visible ? Eye : EyeOff} label={layer.visible ? 'Hide layer' : 'Show layer'} onClick={() => patchLayer(layer.id, { visible: !layer.visible })} />
        <span className="h-4 w-5 shrink-0 rounded-sm" style={{ background: swatch(layer) }} />
        <button
          type="button" aria-expanded={open} onClick={() => selectLayer(open ? null : layer.id)}
          className={`min-w-0 flex-1 truncate text-left font-medium ${layer.visible ? '' : 'text-soft'}`} title={layer.name}
        >
          {layer.name}
        </button>
        <IconButton icon={LocateFixed} label="Zoom to layer" disabled={!layer.bbox} onClick={() => zoomToLayer(layer.id)} />
        <IconButton icon={Trash2} label="Remove layer" onClick={() => removeLayer(layer.id)} />
      </div>
      {open && (
        <div className="space-y-3 px-3 pb-3.5">
          <div className="flex items-end gap-2">
            <label className="flex-1">
              <span className="label">Opacity, {Math.round(layer.opacity * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={layer.opacity} onChange={(e) => patchLayer(layer.id, { opacity: Number(e.target.value) })} />
            </label>
            <IconButton icon={ChevronUp} label="Move up" disabled={first} onClick={() => moveLayer(layer.id, -1)} />
            <IconButton icon={ChevronDown} label="Move down" disabled={last} onClick={() => moveLayer(layer.id, 1)} />
          </div>
          {layer.kind === 'vector' ? <VectorOptions layer={layer} /> : <RasterOptions layer={layer} />}
        </div>
      )}
    </li>
  );
}

function RampPicker({ value, onChange }: { value: RampName; onChange: (r: RampName) => void }) {
  return (
    <div role="radiogroup" aria-label="Color ramp" className="grid grid-cols-3 gap-1.5">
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
        {layer.data.features.length.toLocaleString('en')} feature{layer.data.features.length === 1 ? '' : 's'}. In SQL: <code className="font-mono text-ink select-all">{layer.table}</code>
      </p>
      {points && (
        <label className="block">
          <span className="label">Draw points as</span>
          <select className="field" value={style.renderer} onChange={(e) => set({ renderer: e.target.value as VectorRenderer })}>
            <option value="standard">Points</option>
            <option value="heatmap">Heatmap</option>
            <option value="hexbin">Hexagon bins</option>
          </select>
        </label>
      )}
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="label">{style.renderer === 'standard' ? 'Color by' : 'Weight by'}</span>
          <select className="field" value={style.colorBy ?? ''} onChange={(e) => set({ colorBy: e.target.value || null })}>
            <option value="">{style.renderer === 'standard' ? 'Single color' : 'Number of points'}</option>
            {layer.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>
        {s.type === 'single' && style.renderer === 'standard' && (
          <input type="color" aria-label="Layer color" value={/^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#6fb7c9'} onChange={(e) => set({ color: e.target.value })} />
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
          <li className="flex items-center gap-2 text-soft"><span className="size-3 shrink-0 rounded-sm" style={{ background: s.other }} />Other</li>
        </ul>
      )}
      <label className="block">
        <span className="label">{points ? 'Point size' : 'Line width'}</span>
        <input
          type="range" min={points ? 1 : 0} max={points ? 20 : 8} step={0.5} value={points ? style.radius : style.lineWidth}
          onChange={(e) => set(points ? { radius: Number(e.target.value) } : { lineWidth: Number(e.target.value) })}
        />
      </label>
      {layer.geometryTypes.some((t) => t.endsWith('Polygon')) && (
        <label className="block">
          <span className="label">Fill</span>
          <input type="range" min={0} max={1} step={0.05} value={style.fillOpacity} onChange={(e) => set({ fillOpacity: Number(e.target.value) })} />
        </label>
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
    else notify('The minimum must be below the maximum.', 'error');
  };
  return (
    <>
      <p className="text-xs text-soft">
        {layer.style.mode === 'normalized-difference' ? 'Normalized difference of bands' : layer.style.bands.length > 1 ? 'Bands' : 'Band'} {layer.style.bands.join(', ')}. Click the map to read values.
      </p>
      {layer.style.mode !== 'rgb' && <RampPicker value={layer.style.ramp} onChange={(ramp) => patchRasterStyle(layer.id, { ramp })} />}
      {range && (
        <div className="grid grid-cols-2 gap-2" key={range.join()}>
          {(['Minimum', 'Maximum'] as const).map((label, i) => (
            <label key={label}>
              <span className="label">{label}</span>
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

/** Quick vector operations with Turf.js, without writing code. */
function VectorTools() {
  const vectors = useLayers((s) => s.layers).filter((l): l is VectorLayer => l.kind === 'vector');
  const drawn = useMap((s) => s.drawn);
  const [tool, setTool] = useState<ToolId>('buffer');
  const [inputId, setInputId] = useState('');
  const [otherId, setOtherId] = useState('drawn');
  const [distance, setDistance] = useState('1000');
  const [field, setField] = useState('');
  const [busy, setBusy] = useState(false);
  if (!vectors.length) return null;
  const input = vectors.find((l) => l.id === inputId) ?? vectors[0]!;
  const needs = TOOLS.find((t) => t.id === tool)!.needs;
  const run = () => {
    setBusy(true);
    // Let the button repaint before the main thread gets busy.
    setTimeout(() => {
      try {
        const other = otherId === 'drawn'
          ? { type: 'FeatureCollection' as const, features: drawn }
          : vectors.find((l) => l.id === otherId)?.data;
        const result = applyTool(tool, input, { distance: Number(distance), field: field || null, other });
        notify(`Added ${result.name}`);
      } catch (e) {
        notify(errorText(e), 'error');
      }
      setBusy(false);
    }, 20);
  };
  return (
    <form
      className="space-y-2.5 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        run();
      }}
    >
      <h3 className="font-medium">Vector tools</h3>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="label">Tool</span>
          <select className="field" value={tool} onChange={(e) => setTool(e.target.value as ToolId)}>
            {TOOLS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <label>
          <span className="label">Layer</span>
          <select className="field" value={input.id} onChange={(e) => setInputId(e.target.value)}>
            {vectors.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      </div>
      {needs === 'distance' && (
        <label className="block"><span className="label">Distance in metres</span><input className="field" type="number" value={distance} onChange={(e) => setDistance(e.target.value)} /></label>
      )}
      {needs === 'field' && (
        <label className="block">
          <span className="label">Merge features that share</span>
          <select className="field" value={field} onChange={(e) => setField(e.target.value)}>
            <option value="">Everything into one</option>
            {input.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>
      )}
      {(needs === 'mask' || needs === 'overlay') && (
        <label className="block">
          <span className="label">{needs === 'mask' ? 'Clip to' : 'Intersect with'}</span>
          <select className="field" value={otherId} onChange={(e) => setOtherId(e.target.value)}>
            <option value="drawn">Drawn polygons</option>
            {vectors.filter((l) => l.id !== input.id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      )}
      <button type="submit" className="btn btn-line w-full" disabled={busy}>{busy ? 'Working' : TOOLS.find((t) => t.id === tool)!.label}</button>
    </form>
  );
}
