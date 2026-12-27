import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { addServiceData, addServiceMap, layerKey } from '../geoservices/add.ts';
import { BACKGROUNDS } from '../geoservices/backgrounds.ts';
import { missingService, searchCatalog } from '../geoservices/catalog.ts';
import { listLayers } from '../geoservices/ows.ts';
import { CANTONS, OWNER_IDS, ownerBox, ownerName } from '../geoservices/owners.ts';
import { serviceName, type ServiceLayer, type ServiceType } from '../geoservices/types.ts';
import { getLanguage, t } from '../i18n.ts';
import { viewPlace } from '../agent/places.ts';
import { useLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { errorText, notify, useWorkspace } from '../store/workspace.ts';

type Found = { hits: ServiceLayer[]; total: number };
const OTHERS = OWNER_IDS.filter((id) => !CANTONS.includes(id));
const byName = (a: string, b: string) => ownerName(a).localeCompare(ownerName(b), 'de');

/** Maps and data that the cantons, the Confederation and cities publish, and any other service by address. */
export function ServicesPanel() {
  const open = useWorkspace((s) => s.panel === 'services');
  const [owner, setOwner] = useState('');
  const [query, setQuery] = useState('');
  const [service, setService] = useState<ServiceType | ''>('');
  const [address, setAddress] = useState('');
  const [listed, setListed] = useState<{ url: string; layers: ServiceLayer[] } | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const wanted = useDeferredValue(query);

  useEffect(() => {
    if (!open || listed) return;
    let live = true;
    const start = !wanted.trim() && !service;
    const ready = start ? BACKGROUNDS.filter((b) => b.owner === (owner || 'Bund')) : [];
    if (start && !owner) {
      setFound({ hits: ready, total: ready.length });
      setState({});
      return;
    }
    setState({ busy: true });
    const timer = setTimeout(() => {
      searchCatalog({ query: wanted, owner: owner || null, services: service ? [service] : undefined, typing: true, near: owner ? undefined : useMap.getState().view.center })
        .then(({ hits, total }) => {
          if (!live) return;
          const rest = hits.filter((h) => !ready.some((r) => r.name === h.name));
          setFound({ hits: [...ready, ...rest], total: Math.max(total, ready.length + rest.length) });
          setState({});
        }, (e: unknown) => live && setState({ error: errorText(e) }));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, owner, wanted, service, listed]);

  const read = async () => {
    const url = address.trim();
    setState({ busy: true });
    try {
      const layers = await listLayers(url);
      setListed({ url, layers });
      setState({});
    } catch (e) {
      setListed(null);
      setState({ error: e instanceof TypeError ? t('This is not a valid address.') : errorText(e) });
    }
  };
  const key = query.trim().toLowerCase();
  const own = listed?.layers.filter((l) => !key || `${l.title} ${l.name}`.toLowerCase().includes(key));
  const rows = own ? own.slice(0, 80) : (found?.hits ?? []);
  const gap = !listed && found && !state.busy && service !== 'WMS' && service !== 'WMTS' ? missingService(owner) : '';
  const total = own ? own.length : (found?.total ?? 0);

  return (
    <div>
      <div className="space-y-2.5 border-b border-line p-3">
        {listed ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate" title={listed.url}>{new URL(listed.url).host}</p>
            <button type="button" className="btn btn-line" onClick={() => setListed(null)}>{t('Back to all services')}</button>
          </div>
        ) : (
          <label className="block">
            <span className="label">{t('Canton or publisher')}</span>
            <select className="field" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">{t('All of Switzerland')}</option>
              <optgroup label={t('Cantons')}>{CANTONS.toSorted(byName).map((id) => <option key={id} value={id}>{ownerName(id)}</option>)}</optgroup>
              <optgroup label={t('Others')}>{OTHERS.map((id) => <option key={id} value={id}>{id === 'Bund' ? t('Confederation, swisstopo') : ownerName(id)}</option>)}</optgroup>
            </select>
          </label>
        )}
        <div className="flex gap-2">
          <label className="min-w-0 flex-1">
            <span className="label">{t('Topic')}</span>
            <input type="search" className="field" value={query} placeholder={t('Orthofoto, Zonenplan, Wald')} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {!listed && (
            <label className="w-20 shrink-0">
              <span className="label">{t('Type')}</span>
              <select className="field" value={service} onChange={(e) => setService(e.target.value as ServiceType | '')}>
                <option value="">{t('All')}</option><option>WMS</option><option>WMTS</option><option>WFS</option>
              </select>
            </label>
          )}
        </div>
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void read(); }}>
          <label className="min-w-0 flex-1">
            <span className="label">{t('Or the address of a WMS, WMTS, WFS or OGC API')}</span>
            <input type="url" required className="field" value={address} placeholder="https://" onChange={(e) => setAddress(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-line" disabled={state.busy}>{t('Open')}</button>
        </form>
      </div>
      {state.error && <p className="p-3 text-bad" role="alert">{state.error}</p>}
      {state.busy && !rows.length && <p className="p-3 text-soft">{t('Searching')}</p>}
      {!state.busy && !state.error && !rows.length && <p className="p-3 text-soft">{t('Nothing found. Try another word, for example the one the canton uses itself.')}</p>}
      <ul data-testid="services">{rows.map((l) => <Row key={layerKey(l)} layer={l} whole={!listed && owner.startsWith('KT_')} detail={rows.some((o) => o !== l && o.title === l.title && o.service === l.service)} />)}</ul>
      {gap && <p className="p-3 text-xs text-soft">{gap}</p>}
      {total > rows.length && <p className="p-3 text-soft">{t('and {n} more', { n: (total - rows.length).toLocaleString(getLanguage()) })}</p>}
      {!listed && (
        <p className="p-3 text-xs text-soft">
          {t('List of services:')} <a className="underline" href="https://github.com/davidoesch/geoservice_harvester_poc" target="_blank" rel="noreferrer">geoservice_harvester_poc</a>
        </p>
      )}
    </div>
  );
}

/** `detail` tells layers with the same title apart by their technical name. */
function Row({ layer, detail, whole }: { layer: ServiceLayer; detail: boolean; whole: boolean }) {
  const [busy, setBusy] = useState('');
  const job = useRef<AbortController>(null);
  const active = useLayers((s) => s.layers.some((l) => l.kind === 'tiles' && l.key === layerKey(layer)));
  const run = async (work: (signal: AbortSignal) => Promise<{ note: string }>) => {
    const { signal } = (job.current = new AbortController());
    setBusy(t('Loading'));
    try {
      const { note } = await work(signal);
      if (note) notify(note);
    } catch (e) {
      if (!signal.aborted) notify(errorText(e), 'error');
    }
    setBusy('');
  };
  const show = (background: boolean) => run((signal) => addServiceMap({ ...layer, bbox: layer.bbox ?? ownerBox(layer.owner) }, { background, signal }));
  const load = () => run((signal) => addServiceData(layer, {
    // A chosen canton is loaded as a whole.
    area: whole ? null : viewPlace().area, signal,
    onProgress: (n, total) => setBusy(total ? t('{n} of {total}', { n: n.toLocaleString(getLanguage()), total: total.toLocaleString(getLanguage()) }) : n.toLocaleString(getLanguage())),
  }));
  return (
    <li className="border-b border-line px-3 py-2">
      <p className="leading-snug [overflow-wrap:anywhere]" title={layer.name}>{layer.title}</p>
      {detail && <p className="text-xs text-soft [overflow-wrap:anywhere]">{layer.name}, {new URL(layer.url).pathname.split('/').findLast((x) => x && !/^(wms|wfs|WMSServer|WFSServer|MapServer)$/.test(x)) ?? new URL(layer.url).host}</p>}
      <div className="mt-1 flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-soft">{serviceName(layer)}{layer.owner ? `, ${ownerName(layer.owner)}` : ''}</span>
        {busy ? (
          <><span className="text-xs text-soft tabular-nums">{busy}</span><button type="button" className="btn btn-line !px-2 !py-0.5 text-xs" onClick={() => job.current?.abort()}>{t('Stop')}</button></>
        ) : layer.service === 'WFS' ? (
          <button type="button" className="btn btn-line !px-2 !py-0.5 text-xs" onClick={() => void load()}>{whole ? t('Load data') : t('Load data in view')}</button>
        ) : (
          <>
            <button type="button" className={`btn btn-line !px-2 !py-0.5 text-xs ${active ? '!text-shoal' : ''}`} onClick={() => void show(true)}>{t('Background')}</button>
            <button type="button" className="btn btn-line !px-2 !py-0.5 text-xs" onClick={() => void show(false)}>{t('Layer')}</button>
          </>
        )}
      </div>
    </li>
  );
}
