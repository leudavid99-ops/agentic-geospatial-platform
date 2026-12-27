import { Code2, Plus, SquareDashed } from 'lucide-react';
import { useRef, useState } from 'react';
import { addRasterSource } from '../engine/bridge.ts';
import { fitBounds } from '../geo/mapController.ts';
import { COMPOSITES, compose, compositeName, DATASETS, pythonFor, aboutImage, searchItems, thumbnailOf, type CompositeId, type Dataset, type StacItem } from '../stac/stac.ts';
import { t } from '../i18n.ts';
import { useMap } from '../store/map.ts';
import { errorText, notify } from '../store/workspace.ts';
import { insertCode } from './editorHandle.ts';
import { IconButton } from './ui.tsx';

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

export function StacPanel() {
  const [datasetId, setDatasetId] = useState(DATASETS[0]!.id);
  const [start, setStart] = useState(() => day(-90));
  const [end, setEnd] = useState(() => day(0));
  const [cloud, setCloud] = useState(20);
  const [composite, setComposite] = useState<CompositeId>('true-color');
  const [state, setState] = useState<{ busy: boolean; error?: string; items?: StacItem[]; dataset?: Dataset }>({ busy: false });
  const [adding, setAdding] = useState<string | null>(null);
  const abort = useRef<AbortController>(null);

  const search = async () => {
    abort.current?.abort();
    const controller = (abort.current = new AbortController());
    const dataset = DATASETS.find((d) => d.id === datasetId)!;
    if (start > end) return setState({ busy: false, error: t('The start date is after the end date.') });
    setState({ busy: true });
    try {
      const items = await searchItems(dataset, { bbox: useMap.getState().bbox, start, end, maxCloud: cloud }, controller.signal);
      setState({ busy: false, items, dataset });
    } catch (e) {
      if (!controller.signal.aborted) setState({ busy: false, error: errorText(e) });
    }
  };

  const add = async (item: StacItem, dataset: Dataset) => {
    setAdding(item.id);
    try {
      const { source, style } = compose(item, dataset, composite);
      const label = t(compositeName(composite));
      const name = `${label} ${(item.properties.datetime ?? '').slice(0, 10)} ${item.id.split('_')[1] ?? ''}`.trim();
      await addRasterSource(source, { name, bands: style.bands, style }, 'stac', aboutImage(item, dataset, style));
    } catch (e) {
      notify(errorText(e), 'error');
    }
    setAdding(null);
  };
  const insert = (item: StacItem, dataset: Dataset) => {
    try {
      const code = pythonFor(item, dataset, composite);
      insertCode('python', code);
      notify(t('Added code to the Python tab'));
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };

  return (
    <div>
      <form
        className="space-y-2.5 border-b border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label className="block">
          <span className="label">{t('Dataset')}</span>
          <select className="field" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
            {DATASETS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label><span className="label">{t('From')}</span><input type="date" required className="field" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label><span className="label">{t('To')}</span><input type="date" required className="field" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <label className="block">
          <span className="label">{t('Cloud cover up to')} {cloud}%</span>
          <input type="range" min={0} max={100} step={5} value={cloud} onChange={(e) => setCloud(Number(e.target.value))} />
        </label>
        <button type="submit" className="btn btn-line w-full" disabled={state.busy}>{state.busy ? t('Searching') : t('Search the map view')}</button>
      </form>
      {state.error && <p className="p-3 text-bad" role="alert">{state.error}</p>}
      {state.items?.length === 0 && (
        <p className="p-3 text-soft">{t('No scenes match. Allow more cloud, widen the dates or move the map.')}</p>
      )}
      {!!state.items?.length && (
        <>
          <label className="flex items-center gap-2 px-3 pt-3">
            <span className="shrink-0 text-xs text-soft">{t('Show as')}</span>
            <select className="field" value={composite} onChange={(e) => setComposite(e.target.value as CompositeId)}>
              {COMPOSITES.map((c) => <option key={c.id} value={c.id}>{t(c.label)}</option>)}
            </select>
          </label>
          <ul className="p-3 pt-2">
            {state.items.map((item) => {
              const thumb = thumbnailOf(item);
              const cover = item.properties['eo:cloud_cover'];
              return (
                <li key={item.id} className="flex gap-2.5 py-1.5" data-testid="scene">
                  <span className="size-14 shrink-0 overflow-hidden rounded-sm bg-raised">
                    {thumb && <img src={thumb} alt="" loading="lazy" className="size-full object-cover" onError={(e) => (e.currentTarget.hidden = true)} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium tabular-nums">{(item.properties.datetime ?? '').slice(0, 10)}</span>
                    <span className="block text-xs text-soft">{cover == null ? t('Cloud unknown') : `${cover.toFixed(cover < 1 ? 1 : 0)}% ${t('cloud')}`}</span>
                    <span className="block truncate text-xs text-soft" title={item.id}>{item.id}</span>
                  </span>
                  <span className="grid shrink-0 grid-cols-2 content-start">
                    <IconButton icon={Plus} label={t('Add to map')} disabled={adding !== null} active={adding === item.id} onClick={() => void add(item, state.dataset!)} />
                    <IconButton icon={Code2} label={t('Insert Python code')} onClick={() => insert(item, state.dataset!)} />
                    <IconButton icon={SquareDashed} label={t('Zoom to scene')} onClick={() => fitBounds(item.bbox)} />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
