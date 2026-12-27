import { fold } from '../agent/osmKinds.ts';
import { t } from '../i18n.ts';
import { backgroundFor, missingService, searchCatalog } from './catalog.ts';
import { collectionIn } from './ogcapi.ts';
import { listLayers } from './ows.ts';
import { cantonOfCity } from './owners.ts';
import type { ServiceLayer, ServiceType } from './types.ts';

export type Use = 'background' | 'layer' | 'data';
export interface Hit { layer: ServiceLayer; as: Use }
export interface Match {
  /** Best first. The others are tried if a service does not answer. */
  hits: Hit[];
  /** False when nothing fits well, so a person should choose. */
  sure: boolean;
  note: string;
}
const MAPS: ServiceType[] = ['WMTS', 'WMS'];

/** The layers that fit a request, from the canton first, then from geodienste.ch and the Confederation, which cover all cantons. */
export async function findService({ query, owner, as, url, near }: {
  query: string; owner: string | null; as: Use; url?: string; near?: [number, number];
}): Promise<Match> {
  if (url) return fromAddress(url, query, as);
  if (as !== 'data') {
    const ready = backgroundFor(query, owner);
    if (ready) return { hits: [{ layer: ready, as }], sure: true, note: '' };
    const national = owner?.startsWith('KT_') && backgroundFor(query, null);
    if (national) return { hits: [{ layer: national, as }], sure: true, note: t('There is no ready-made map for this canton, so this is the one from swisstopo.') };
  }
  const canton = owner && cantonOfCity(owner);
  const publishers = canton ? [owner, canton, 'Geodienste', 'Bund'] : owner && !owner.startsWith('KT_') ? [owner] : [...(owner ? [owner] : []), 'Geodienste', 'Bund'];
  const kinds: [Use, ServiceType[]][] = as === 'data' ? [['data', ['WFS']], ['layer', MAPS]] : [[as, MAPS], ['data', ['WFS']]];
  const sure: Hit[] = [];
  const guesses: Hit[] = [];
  // Parts of a canton that is published one municipality at a time.
  const parts: Hit[] = [];
  for (const [use, services] of kinds) {
    for (const publisher of publishers) {
      const found = await searchCatalog({ query, owner: publisher, services, near: publisher === owner || publisher === canton ? undefined : near, limit: 12 });
      (!found.sure ? guesses : publisher === owner && inSeries(found.hits) ? parts : sure).push(...spread(found.hits).map((layer) => ({ layer, as: use })));
    }
  }
  if (sure.length) return { hits: [...sure, ...parts], sure: true, note: '' };
  const note = as === 'data' ? missingService(owner) : '';
  guesses.unshift(...parts);
  if (!owner || guesses.length < 3) {
    const found = await searchCatalog({ query, services: as === 'data' ? undefined : MAPS, near, limit: 12 });
    const hits = spread(found.hits).map((layer): Hit => ({ layer, as: layer.service === 'WFS' ? 'data' : as === 'background' ? as : 'layer' }));
    if (found.sure && !owner) return { hits, sure: true, note: '' };
    guesses.push(...hits);
  }
  return { hits: guesses, sure: false, note };
}

/** True for "Zonenplan, Altendorf, Grundnutzung", "Zonenplan, Arth, Grundnutzung" and so on. */
function inSeries(hits: ServiceLayer[]): boolean {
  const count = new Map<string, number>();
  for (const { title } of hits.slice(0, 8)) {
    const p = title.split(/\s*[,|:/]\s*|\s+-\s+/);
    if (p.length < 3) continue;
    for (let i = 1; i < p.length; i++) {
      const key = p.with(i, '*').join('|');
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  return Math.max(0, ...count.values()) >= 5;
}

/** Few layers per server, so one server that is down does not use up all attempts. */
function spread(hits: ServiceLayer[]): ServiceLayer[] {
  const count = new Map<string, number>();
  const titles = new Set<string>();
  return hits.filter((h) => {
    const host = new URL(h.url).host;
    count.set(host, (count.get(host) ?? 0) + 1);
    const again = titles.has(h.title);
    titles.add(h.title);
    return !again && count.get(host)! <= 4;
  }).slice(0, 5);
}

async function fromAddress(url: string, query: string, as: Use): Promise<Match> {
  const layers = await listLayers(url);
  const key = fold(query).trim();
  const inUrl = /[?&](?:layers?|typenames?)=([^&]+)/i.exec(url)?.[1];
  const name = inUrl ? decodeURIComponent(inUrl) : collectionIn(url);
  const chosen = layers.find((l) => l.name === name || l.name === query || (key && fold(l.title) === key))
    ?? (key ? layers.find((l) => fold(`${l.title} ${l.name}`).includes(key)) : undefined) ?? (layers.length === 1 ? layers[0] : undefined);
  const hit = (layer: ServiceLayer): Hit => ({ layer, as: layer.service === 'WFS' ? 'data' : as === 'data' ? 'layer' : as });
  if (chosen) return { hits: [hit(chosen)], sure: true, note: '' };
  return { hits: layers.slice(0, 6).map(hit), sure: false, note: t('This service has {n} layers. Under Geoservices you can see all of them.', { n: layers.length }) };
}
