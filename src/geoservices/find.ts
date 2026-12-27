import { fold } from '../agent/osmKinds.ts';
import { t } from '../i18n.ts';
import { backgroundFor, searchCatalog } from './catalog.ts';
import { listLayers } from './ows.ts';
import type { ServiceLayer, ServiceType } from './types.ts';

export type Use = 'background' | 'layer' | 'data';
const SERVICES: Record<Use, ServiceType[]> = { background: ['WMTS', 'WMS'], layer: ['WMTS', 'WMS'], data: ['WFS'] };

/** The best layers for a request, best first. The others are tried if a service does not answer. */
export async function findService({ query, owner, as, url, near }: {
  query: string; owner: string | null; as: Use; url?: string; near?: [number, number];
}): Promise<{ hits: ServiceLayer[]; as: Use; note: string }> {
  if (url) return fromAddress(url, query, as);
  if (as !== 'data') {
    const ready = backgroundFor(query, owner);
    if (ready) return { hits: [ready], as, note: '' };
    const national = owner?.startsWith('KT_') && backgroundFor(query, null);
    if (national) return { hits: [national], as, note: t('There is no ready-made map for this canton, so this is the one from swisstopo.') };
  }
  const services = SERVICES[as];
  const search = (o: string | null, s: ServiceType[]) => searchCatalog({ query, owner: o, services: s, near: o ? undefined : near, limit: 12 }).then((r) => spread(r.hits));
  let hits = await search(owner, services);
  if (hits.length) return { hits, as, note: others(hits) };
  if (as === 'data') {
    hits = await search(owner, SERVICES.layer);
    if (hits.length) return { hits, as: 'layer', note: t('This is only published as a map image, not as data.') };
  }
  // geodienste.ch carries the same topics for all cantons.
  if (owner?.startsWith('KT_')) {
    hits = await search('Geodienste', services);
    if (hits.length) return { hits, as, note: '' };
  }
  throw new Error(t('No geoservice was found for "{query}".', { query }));
}

/** The runners-up by name, because a topic often has several layers. */
function others(hits: ServiceLayer[]): string {
  const names = [...new Set(hits.map((h) => h.title))].slice(1, 4);
  return names.length ? t('Also available: {names}.', { names: names.join(', ') }) : '';
}

/** At most three layers per server, so one server that is down does not use up all attempts. */
function spread(hits: ServiceLayer[]): ServiceLayer[] {
  const count = new Map<string, number>();
  return hits.filter((h) => {
    const host = new URL(h.url).host;
    count.set(host, (count.get(host) ?? 0) + 1);
    return count.get(host)! <= 3;
  }).slice(0, 5);
}

async function fromAddress(url: string, query: string, as: Use): Promise<{ hits: ServiceLayer[]; as: Use; note: string }> {
  const layers = await listLayers(url);
  const key = fold(query).trim();
  const inUrl = /[?&](?:layers?|typenames?)=([^&]+)/i.exec(url)?.[1];
  const name = inUrl && decodeURIComponent(inUrl);
  const chosen = layers.find((l) => l.name === name || l.name === query || (key && fold(l.title) === key))
    ?? (key ? layers.find((l) => fold(`${l.title} ${l.name}`).includes(key)) : undefined) ?? (layers.length === 1 ? layers[0] : undefined);
  if (!chosen) {
    const some = layers.slice(0, 15).map((l) => l.title).join(', ');
    throw new Error(t('This service has {n} layers. Name one of them, or open the address under Geoservices: {names}.', { n: layers.length, names: some + (layers.length > 15 ? ' …' : '') }));
  }
  return { hits: [chosen], as: chosen.service === 'WFS' ? 'data' : as === 'data' ? 'layer' : as, note: '' };
}
