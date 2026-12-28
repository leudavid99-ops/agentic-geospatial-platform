import * as turf from '@turf/turf';
import type { Feature, Geometry } from 'geojson';
import { eachPosition } from '../geo/features.ts';
import type { Area } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import type { BBox } from '../types.ts';
import { epsgOf, fetchService, HttpError } from './ows.ts';
import { publishedMetadata } from './metadata.ts';
import type { ServiceLayer } from './types.ts';
import { collector, reader, stopped, stoppedNote, type Job, type Loaded } from './wfs.ts';

/** OGC API Features, the successor of WFS. Basel-Stadt moves its datasets there one by one. */

interface Link { href: string; rel?: string; type?: string }
interface Collection {
  id: string; title?: string; description?: string; itemType?: string; crs?: string[]; links?: Link[];
  extent?: { spatial?: { bbox?: number[][] } };
}
interface Page { features?: Feature[]; numberMatched?: number; links?: Link[] }

/** The address of the service in any address below it, or null if this is another kind of service. */
export function apiRoot(address: string): string | null {
  const u = new URL(address);
  if (/[?&]service=/i.test(u.search)) return null;
  const path = u.pathname.replace(/\/(?:collections|conformance)(?:[/.].*)?$/i, '');
  const known = path !== u.pathname || (/\/(?:wfs3|ogcapi|oapif|ogc)(?=\/|$)/i.test(path) && !/wms|wmts|wfs(?!3)/i.test(path));
  return known ? u.origin + path.replace(/\/+$/, '') : null;
}
/** The collection an address points at. */
export const collectionIn = (address: string) => {
  const id = /\/collections\/([^/?#]+)/.exec(address)?.[1]?.replace(/\.(?:json|html)$/, '');
  return id ? decodeURIComponent(id) : null;
};

/**
 * Without a wish, some servers send a web page. Asking for plain JSON also gets features. The service of Basel-Stadt
 * answers with error 400 when GeoJSON is asked for anywhere else than for features.
 */
async function getJson<T>(url: string, signal?: AbortSignal, seconds?: number): Promise<T> {
  const r = await fetchService(url, signal, seconds, 'application/json');
  if (!/html/i.test(r.headers.get('content-type') ?? '')) return (await r.json()) as T;
  const u = new URL(url);
  u.searchParams.set('f', 'json');
  return (await (await fetchService(u.href, signal, seconds)).json()) as T;
}

/** The address of the next page. Servers behind a proxy often give their inner name, so only the parameters are taken over. */
function nextOf(links: Link[] | undefined, from: string): string | null {
  const href = links?.find((l) => l.rel === 'next')?.href;
  if (!href) return null;
  const next = new URL(from);
  next.search = new URL(href, from).search;
  return next.href === from ? null : next.href;
}

const read = new Map<string, Promise<Collection[]>>();
/** Everything the service offers. Read once. */
function collections(root: string): Promise<Collection[]> {
  let all = read.get(root);
  if (!all) {
    all = (async () => {
      const out: Collection[] = [];
      for (let url: string | null = `${root}/collections`, pages = 0; url && pages < 50; pages++) {
        const page: { collections?: Collection[]; links?: Link[] } = await getJson(url, undefined, 60);
        if (!Array.isArray(page.collections)) throw new Error(t('This address is not a WMS, WMTS, WFS or OGC API.'));
        out.push(...page.collections);
        url = nextOf(page.links, url);
      }
      return out;
    })();
    all.catch(() => read.delete(root));
    read.set(root, all);
  }
  return all;
}

/** One dataset, without reading the whole list, which takes Basel-Stadt about 20 seconds. Null if the service does not have it. */
async function collectionOf(root: string, id: string, signal?: AbortSignal): Promise<Collection | null> {
  try {
    const c = await getJson<Collection>(`${root}/collections/${encodeURIComponent(id)}`, signal, 60);
    return c.id === id ? c : null;
  } catch (e) {
    if (e instanceof HttpError && e.status >= 400 && e.status < 500) return null;
    throw e;
  }
}

/** Services that are not in the weekly list of geoservices. They are asked directly, so new datasets are there at once. */
export const LIVE = [{ owner: 'KT_BS', root: 'https://api.geo.bs.ch/ogc/v1/wfs3' }];

const ownerOf = (root: string) => LIVE.find((l) => l.root === root)?.owner ?? new URL(root).host;
const holdsFeatures = (c: Collection) => !c.itemType || c.itemType === 'feature';

export async function listCollections(root: string): Promise<ServiceLayer[]> {
  return (await collections(root)).filter(holdsFeatures).map((c) => layerFrom(root, c));
}
/** The dataset with this name in a publisher's own service, or null. */
export async function liveLayer(owner: string, name: string, signal: AbortSignal): Promise<ServiceLayer | null> {
  const root = LIVE.find((l) => l.owner === owner)?.root;
  const c = root ? await collectionOf(root, name, signal) : null;
  return c && holdsFeatures(c) ? layerFrom(root!, c) : null;
}
function layerFrom(root: string, c: Collection): ServiceLayer {
  const b = c.extent?.spatial?.bbox?.[0] ?? [];
  // With heights, a box has six numbers.
  const box = b.length === 6 ? [b[0], b[1], b[3], b[4]] : b;
  const usable = box.length === 4 && box.every((v) => Number.isFinite(v)) && box[0]! < box[2]! && box[1]! < box[3]! && Math.abs(box[0]!) <= 180 && Math.abs(box[3]!) <= 90;
  const about = c.links?.find((l) => /^(?:describedby|about)$/.test(l.rel ?? '') && /html/.test(l.type ?? 'html'))?.href;
  return {
    service: 'WFS', api: true, url: root, name: c.id, title: c.title?.trim() || c.id, owner: ownerOf(root), bbox: usable ? (box as BBox) : null, legend: null,
    metadata: publishedMetadata(about, c.description ?? ''),
  };
}

/** How exact the coordinates are, in decimals of a degree. */
export function decimalsOf(features: Feature[]): number {
  let most = 0;
  for (const f of features.slice(0, 200)) {
    if (f.geometry) eachPosition(f.geometry, ([x, y]) => { for (const v of [x!, y!]) most = Math.max(most, String(v).split('.')[1]?.length ?? 0); });
  }
  return most;
}

/** Large pages are quicker, but each server has its own limit. */
const LIMITS = [5000, 1000, 100];

/** Loads the objects of a collection in longitude and latitude, page by page. */
export async function loadItems(layer: ServiceLayer, area: Area | null, { signal, onPart }: Job): Promise<Loaded> {
  const collection = await collectionOf(layer.url, layer.name, signal);
  if (!collection) throw new Error(t('The service has no layer called "{name}" any more.', { name: layer.name }));
  // The national grid is more exact than degrees with few decimals, so it is used once a service offers it.
  const swiss = collection.crs?.find((c) => epsgOf(c) === 2056);
  const url = new URL(`${layer.url}/collections/${encodeURIComponent(layer.name)}/items`);
  if (area) url.searchParams.set('bbox', (turf.bbox(area) as number[]).map((v) => Number(v.toFixed(7))).join(','));
  if (swiss) url.searchParams.set('crs', swiss);

  const { take, features, points, missing } = collector(area, reader(swiss ? 2056 : 4326, false, layer.bbox), signal);
  let total: number | null = null;
  let received = 0;
  let decimals = 0;
  let next: string | null = null;
  let size = 0;
  for (;;) {
    let page: Page;
    if (next) page = await getJson<Page>(next, signal, 120);
    else {
      // A server refuses a page that is larger than it allows.
      for (;;) {
        url.searchParams.set('limit', String(LIMITS[size]!));
        try {
          page = await getJson<Page>(url.href, signal, 120);
          break;
        } catch (e) {
          if (!(e instanceof HttpError && e.status >= 400 && e.status < 500 && ++size < LIMITS.length)) throw e;
        }
      }
      next = url.href;
    }
    const raw = page.features ?? [];
    if (Number.isFinite(page.numberMatched)) total = page.numberMatched!;
    if (!received && !swiss) decimals = decimalsOf(raw);
    received += raw.length;
    await take(raw.map((f) => ({ ...f, properties: flat(f.properties) }) as Feature<Geometry>), () => onPart(features, total));
    if (!raw.length || stopped(received, points())) break;
    const from: string = next;
    next = nextOf(page.links, from);
    if (next) continue;
    if (total === null || received >= total) break;
    const u = new URL(from);
    u.searchParams.set('offset', String(received));
    next = u.href;
  }
  const partial = stopped(received, points(), total);
  const notes = [partial ? stoppedNote(features.length, total) : '', missing() ? t('{n} objects without a shape are left out.', { n: missing() }) : ''];
  if (decimals > 3 && decimals < 7) notes.push(t('The service rounds the coordinates to about {size}.', { size: { 4: '10 m', 5: '1 m', 6: '10 cm' }[decimals]! }));
  return { features, note: notes.filter(Boolean).join(' '), partial: partial || missing() > 0 };
}
/** Lists and nested values become text, so that no attribute is lost. */
const flat = (p: Feature['properties']) => Object.fromEntries(Object.entries(p ?? {}).map(([k, v]: [string, unknown]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : v]));
