import { t } from '../i18n.ts';
import type { BBox, TileGrid } from '../types.ts';
import { publishedMetadata } from './metadata.ts';
import { apiRoot, listCollections } from './ogcapi.ts';
import type { ServiceLayer, ServiceType } from './types.ts';

/** Reading what a WMS, WMTS or WFS offers. */

const OWS_PARAMS = /^(service|request|version|layers?|styles?|format|outputformat|typenames?|bbox|crs|srs|srsname|width|height|transparent|count|maxfeatures|startindex|resulttype)$/i;

/** Adds parameters to a service address and drops any that belong to another request. */
export function serviceUrl(base: string, params: Record<string, string | number> = {}): string {
  const u = new URL(base.replace(/^http:\/\/(?!localhost|127\.)/, 'https://'));
  for (const key of [...u.searchParams.keys()]) if (OWS_PARAMS.test(key)) u.searchParams.delete(key);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.href;
}

export class HttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** fetch() with an explanation when the browser gives none. */
export async function fetchService(url: string, signal?: AbortSignal, seconds = 25, accept?: string): Promise<Response> {
  const timeout = AbortSignal.timeout(seconds * 1000);
  const host = new URL(url).host;
  let r: Response;
  try {
    r = await fetch(url, { ...(accept ? { headers: { Accept: accept } } : {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new Error(t('{host} took too long to answer.', { host }), { cause: e });
    throw new Error(t('{host} did not answer, or it does not allow access from a browser.', { host }), { cause: e });
  }
  if (!r.ok) throw new HttpError(t('{host} answered with error {status}.', { host, status: r.status }), r.status);
  return r;
}

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error(t('The service sent an answer that is not valid XML.'));
  const failed = all(doc, 'ServiceException')[0] ?? all(doc, 'ExceptionText')[0];
  if (failed) throw new Error(t('The service reports: {message}', { message: failed.textContent.trim().slice(0, 300) }));
  return doc;
}
export const all = (node: Document | Element, name: string) => [...node.getElementsByTagNameNS('*', name)];
export const child = (node: Element, name: string) => [...node.children].find((c) => c.localName === name);
const text = (node: Element | undefined, name: string) => (node && child(node, name)?.textContent?.trim()) || '';
const numbers = (s: string) => s.trim().split(/[\s,]+/).map(Number);
/** "urn:ogc:def:crs:EPSG::2056" and "http://…/EPSG/0/2056" to 2056. */
export const epsgOf = (crs: string) => (/CRS:?84/i.test(crs) ? 4326 : /900913/.test(crs) ? 3857 : Number(/(\d+)\s*$/.exec(crs)?.[1] ?? NaN));

const documents = new Map<string, Promise<Document>>();
/** Capabilities are often megabytes, so each is read once. */
export function capabilities(url: string, service: ServiceType): Promise<Document> {
  const address = service === 'WMTS' && !/[?&]service=wmts/i.test(url) && /\.xml($|\?)/i.test(url) ? url : serviceUrl(url, { SERVICE: service, REQUEST: 'GetCapabilities' });
  let doc = documents.get(address);
  if (!doc) {
    doc = fetchService(address).then((r) => r.text()).then(parseXml);
    doc.catch(() => documents.delete(address));
    documents.set(address, doc);
  }
  return doc;
}

function wgs84Box(node: Element): BBox | null {
  const g = child(node, 'EX_GeographicBoundingBox');
  if (g) return ['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude'].map((n) => Number(text(g, n))) as BBox;
  const w = child(node, 'WGS84BoundingBox');
  if (w) return [...numbers(text(w, 'LowerCorner')), ...numbers(text(w, 'UpperCorner'))] as BBox;
  const l = child(node, 'LatLonBoundingBox');
  return l ? (['minx', 'miny', 'maxx', 'maxy'].map((n) => Number(l.getAttribute(n))) as BBox) : null;
}

/** Which kind of service an address is. */
export function serviceTypeOf(url: string): ServiceType | null {
  const m = /[?&]service=(wmts|wms|wfs)/i.exec(url) ?? /(wmts|wms|wfs)/i.exec(url);
  return m ? (m[1]!.toUpperCase() as ServiceType) : null;
}

const linkIn = (node: Element | undefined) =>
  node && (node.getAttribute('xlink:href') ?? all(node, 'OnlineResource')[0]?.getAttribute('xlink:href') ?? node.textContent.trim());

/** Everything a service offers, for an address the user entered. */
export async function listLayers(url: string): Promise<ServiceLayer[]> {
  const root = apiRoot(url);
  if (root) return listCollections(root);
  const guess = serviceTypeOf(url);
  let problem: unknown;
  for (const service of guess ? [guess] : (['WMS', 'WMTS', 'WFS'] as const)) {
    try {
      const doc = await capabilities(url, service);
      const nodes = service === 'WMS' ? all(doc, 'Layer').filter((n) => child(n, 'Name')) : service === 'WMTS' ? all(doc, 'Layer') : all(doc, 'FeatureType');
      if (!nodes.length) continue;
      const owner = new URL(url).host;
      return nodes.map((n) => {
        const name = text(n, service === 'WMTS' ? 'Identifier' : 'Name');
        let holder: Element | null = n;
        let bbox = wgs84Box(n);
        while (!bbox && (holder = holder.parentElement)) bbox = wgs84Box(holder);
        return {
          service, name, title: text(n, 'Title') || name, owner, bbox,
          url: service === 'WMTS' ? url : serviceUrl(url),
          metadata: publishedMetadata(linkIn(all(n, 'MetadataURL')[0]), text(n, 'Abstract')),
          legend: all(n, 'LegendURL')[0]?.getAttribute('xlink:href') ?? all(n, 'LegendURL')[0]?.getElementsByTagName('OnlineResource')[0]?.getAttribute('xlink:href') ?? null,
        };
      });
    } catch (e) {
      problem ??= e;
    }
  }
  // The address says nothing about its kind, so it may be the newer one.
  const found = guess ? [] : await listCollections(url.replace(/[?#].*$|\/$/g, '')).catch(() => []);
  if (found.length) return found;
  throw problem instanceof Error ? problem : new Error(t('This address is not a WMS, WMTS, WFS or OGC API.'));
}

/** Projections the app can draw, best first. */
const DRAWABLE = [3857, 2056, 21781];

/** The projection to ask a WMS for. A layer inherits those of its parents. */
export async function wmsCrs(url: string, layer: string): Promise<string> {
  const doc = await capabilities(url, 'WMS');
  let node: Element | null | undefined = all(doc, 'Layer').find((n) => text(n, 'Name') === layer);
  if (!node) throw new Error(t('The service has no layer called "{name}" any more.', { name: layer }));
  const codes = new Set<number>();
  for (; node; node = node.parentElement) {
    for (const c of node.children) if (c.localName === 'CRS' || c.localName === 'SRS') c.textContent.trim().split(/\s+/).forEach((x) => codes.add(epsgOf(x)));
  }
  const found = DRAWABLE.find((c) => codes.has(c));
  if (!found) throw new Error(t('The service offers no projection this map can draw.'));
  return `EPSG:${found}`;
}

/** The tile grid of a WMTS layer. */
export async function wmtsGrid(url: string, layer: string): Promise<{ grid: TileGrid; bbox: BBox | null }> {
  const doc = await capabilities(url, 'WMTS');
  const node = all(doc, 'Layer').find((n) => text(n, 'Identifier') === layer);
  if (!node) throw new Error(t('The service has no layer called "{name}" any more.', { name: layer }));
  const sets = all(doc, 'TileMatrixSet').filter((n) => child(n, 'TileMatrix'));
  const links = all(node, 'TileMatrixSetLink').map((n) => text(n, 'TileMatrixSet'));
  const set = DRAWABLE.map((code) => sets.find((s) => links.includes(text(s, 'Identifier')) && epsgOf(text(s, 'SupportedCRS')) === code)).find(Boolean);
  if (!set) throw new Error(t('The service offers no projection this map can draw.'));
  const crs = `EPSG:${epsgOf(text(set, 'SupportedCRS'))}`;
  const style = all(node, 'Style').find((s) => s.getAttribute('isDefault') === 'true') ?? all(node, 'Style')[0];
  const styleId = text(style, 'Identifier');
  const formats = [...node.children].filter((c) => c.localName === 'Format').map((c) => c.textContent.trim());
  const format = formats.find((f) => /png/.test(f)) ?? formats.find((f) => /jpe?g|webp/.test(f)) ?? 'image/png';
  const resource = all(node, 'ResourceURL').filter((r) => r.getAttribute('resourceType') === 'tile');
  const dimensions = Object.fromEntries(all(node, 'Dimension').map((d) => [text(d, 'Identifier').toLowerCase(), text(d, 'Default') || text(d, 'Value')]));
  let template = (resource.find((r) => r.getAttribute('format') === format) ?? resource[0])?.getAttribute('template');
  if (template) {
    template = template.replace(/\{(\w+)\}/g, (whole, key: string) => {
      const k = key.toLowerCase();
      if (k === 'style') return styleId;
      if (k === 'tilematrixset') return text(set, 'Identifier');
      return dimensions[k] ?? whole;
    });
  } else {
    template = serviceUrl(url, {
      SERVICE: 'WMTS', REQUEST: 'GetTile', VERSION: '1.0.0', LAYER: layer, STYLE: styleId, FORMAT: format, TILEMATRIXSET: text(set, 'Identifier'), ...dimensions,
    });
    template += '&TILEMATRIX={TileMatrix}&TILEROW={TileRow}&TILECOL={TileCol}';
  }
  const levels = all(set, 'TileMatrix').map((m): TileGrid['levels'][number] => {
    const [a, b] = numbers(text(m, 'TopLeftCorner')) as [number, number];
    // Some services give the Swiss corner as north, east.
    const flipped = crs !== 'EPSG:3857' && a < b;
    return {
      id: text(m, 'Identifier'), resolution: Number(text(m, 'ScaleDenominator')) * 0.00028, origin: flipped ? [b, a] : [a, b],
      tile: [Number(text(m, 'TileWidth')), Number(text(m, 'TileHeight'))], count: [Number(text(m, 'MatrixWidth')), Number(text(m, 'MatrixHeight'))],
    };
  }).sort((x, y) => y.resolution - x.resolution);
  return { grid: { template: template.replace(/^http:/, 'https:'), crs, levels }, bbox: wgs84Box(node) };
}
