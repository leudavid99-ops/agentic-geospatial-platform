import { useRef, useState } from 'react';
import { applyTool, TOOLS, type ToolId } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { errorText, notify } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { PerimeterTool } from './PerimeterTool.tsx';

const OTHER_LABEL: Partial<Record<ToolId, string>> = {
  intersect: 'Intersect with', clip: 'Clip to', difference: 'Take away', near: 'Near to', count: 'Points to count',
};

export function ToolsPanel() {
  return (
    <>
      <PerimeterTool />
      <h3 className="px-3 pt-3 font-semibold">{t('Analyze layers')}</h3>
      <LayerTools />
    </>
  );
}

/** The analysis tools as a form, for when a chat request is not what you want. */
function LayerTools() {
  const vectors = useLayers((s) => s.layers).filter((l): l is VectorLayer => l.kind === 'vector');
  const drawn = useMap((s) => s.drawn);
  const [tool, setTool] = useState<ToolId>('buffer');
  const [inputId, setInputId] = useState('');
  const [otherId, setOtherId] = useState('drawn');
  const [distance, setDistance] = useState('100');
  const [merge, setMerge] = useState(true);
  const [field, setField] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const abort = useRef<AbortController>(null);
  if (!vectors.length) return <p className="p-3 text-soft">{t('The tools work on vector layers. Load some data first.')}</p>;
  const input = vectors.find((l) => l.id === inputId) ?? vectors[0]!;
  const { needs, label } = TOOLS.find((x) => x.id === tool)!;
  const hasOther = needs?.startsWith('other');
  const run = async () => {
    const other = otherId === 'drawn'
      ? { type: 'FeatureCollection' as const, features: drawn }
      : vectors.find((l) => l.id === otherId)?.data;
    abort.current = new AbortController();
    setProgress(0);
    try {
      const result = await applyTool(tool, input, { distance: Number(distance), field: field || null, other, merge }, undefined, {
        signal: abort.current.signal, onProgress: (_, done, total) => setProgress(done / total),
      });
      notify(t('Added {name}', { name: result.name }));
    } catch (e) {
      if (!abort.current.signal.aborted) notify(errorText(e), 'error');
    }
    setProgress(null);
  };
  return (
    <form
      className="space-y-3 p-3" aria-label={t('Tools')}
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <div role="radiogroup" aria-label={t('Tool')} className="grid grid-cols-2 gap-1.5">
        {TOOLS.map((x) => (
          <button
            key={x.id} type="button" role="radio" aria-checked={tool === x.id} onClick={() => setTool(x.id)}
            className={`min-h-9 rounded border px-2 py-1 text-left leading-tight ${tool === x.id ? 'border-shoal bg-raised' : 'border-line hover:bg-raised'}`}
          >
            {t(x.label)}
          </button>
        ))}
      </div>
      <label className="block">
        <span className="label">{t('Layer')}</span>
        <select className="field" value={input.id} onChange={(e) => setInputId(e.target.value)}>
          {vectors.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      {hasOther && (
        <label className="block">
          <span className="label">{t(OTHER_LABEL[tool]!)}</span>
          <select className="field" value={otherId} onChange={(e) => setOtherId(e.target.value)}>
            <option value="drawn">{t('Drawn shapes')}</option>
            {vectors.filter((l) => l.id !== input.id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      )}
      {needs?.endsWith('distance') && (
        <label className="block"><span className="label">{t('Distance in metres')}</span><input className="field" type="number" value={distance} onChange={(e) => setDistance(e.target.value)} /></label>
      )}
      {tool === 'buffer' && (
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-shoal" checked={merge} onChange={(e) => setMerge(e.target.checked)} /> {t('Merge overlapping buffers')}</label>
      )}
      {needs === 'field' && (
        <label className="block">
          <span className="label">{t('Merge features that share')}</span>
          <select className="field" value={field} onChange={(e) => setField(e.target.value)}>
            <option value="">{t('Everything into one')}</option>
            {input.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>
      )}
      {progress === null ? (
        <button type="submit" className="btn btn-main w-full">{t(label)}</button>
      ) : (
        <button type="button" className="btn btn-line w-full" onClick={() => abort.current?.abort()}>{t('Stop')} ({Math.round(progress * 100)}%)</button>
      )}
    </form>
  );
}
