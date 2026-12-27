import * as turf from '@turf/turf';
import type { Feature, Geometry, MultiPolygon, Polygon } from 'geojson';
import { getLanguage, t } from '../i18n.ts';
import { areas, unionAll, type Area } from '../geo/tools.ts';
import { CANTONS, localName, ownerBox, ownerIn, ownerName } from '../geoservices/owners.ts';
import { findLayer } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import type { BBox } from '../types.ts';
import { currentPerimeter } from '../store/perimeter.ts';
import { fold } from './osmKinds.ts';

export interface Place {
  label: string;
  bbox: BBox;
  /** The boundary if there is one, otherwise the box. */
  area: Area;
  /** True when `area` is a real boundary. */
  boundary: boolean;
  /** What the place search calls it, such as place, boundary or shop. */
  category?: string;
  /** True for what the map shows right now. */
  view?: boolean;
}

const VIEW = /^(view|here|map( view| extent)?|current (view|extent|map)|this area|hier|karte|(aktueller?n? )?(karten)?(ausschnitt|ansicht)|sichtbarer bereich)$/;
const DRAWN = /^(drawn|drawing|(my |the )?(drawn|drawing)( shape| polygon| area| box)?|(gezeichnete[nrs]?|meine[nrm]?)( \S+)?|zeichnung)$/;

const boxPlace = (label: string, bbox: BBox): Place => ({ label, bbox, area: turf.bboxPolygon(bbox) as Area, boundary: false });
export function viewPlace(): Place {
  return { ...boxPlace(t('map view'), useMap.getState().bbox), view: true };
}
function drawnPlace(): Place | null {
  const polygons = areas({ type: 'FeatureCollection', features: useMap.getState().drawn as Feature[] });
  const area = unionAll(polygons);
  return area && { label: t('drawn area'), bbox: turf.bbox(area) as BBox, area, boundary: true };
}
const PERIMETER = /^(the |der |dem )?(projekt|project )?perimeter$/;
function perimeterPlace(): Place | null {
  const area = currentPerimeter();
  return area && { label: t('Perimeter'), bbox: turf.bbox(area) as BBox, area, boundary: true };
}

const cache = new Map<string, Place>();

/** Understands "view", "drawn", a layer name, or the name of a place anywhere on Earth. */
export async function resolvePlace(text: string | undefined, signal: AbortSignal): Promise<Place> {
  const query = text?.trim() ?? '';
  const key = fold(query);
  if (!key) return perimeterPlace() ?? drawnPlace() ?? viewPlace();
  if (VIEW.test(key)) return viewPlace();
  if (PERIMETER.test(key)) {
    const place = perimeterPlace();
    if (!place) throw new Error(t('There is no perimeter yet. Draw one under Tools first.'));
    return place;
  }
  if (DRAWN.test(key)) {
    const drawn = drawnPlace();
    if (!drawn) throw new Error(t('Nothing is drawn yet. Draw a box or polygon on the map first.'));
    return drawn;
  }
  const layer = /^kanton /.test(key) ? undefined : findLayer(query);
  if (layer?.bbox) {
    const polygons = layer.kind === 'vector' ? areas(layer.data) : [];
    const area = polygons.length && polygons.length <= 200 ? unionAll(polygons) : null;
    return area ? { label: layer.name, bbox: layer.bbox, area, boundary: true } : boxPlace(layer.name, layer.bbox);
  }
  const known = cache.get(key);
  if (known) return known;
  const place = await geocode(query, signal).catch(async (e: unknown) => {
    // "Riehen und Bettingen"
    const parts = query.split(/\s+(?:und|and|sowie)\s+/i);
    if (parts.length < 2) throw e;
    const each: Place[] = [];
    for (const p of parts) each.push(await geocode(p, signal, each[0]?.bbox));
    const area = unionAll(each.map((p) => p.area).flatMap((a) => areas({ type: 'FeatureCollection', features: [a] })));
    if (!area) throw e;
    return { label: each.map((p) => p.label).join(', '), bbox: turf.bbox(area) as BBox, area, boundary: each.every((p) => p.boundary) };
  });
  cache.set(key, place);
  return place;
}

/** Points and single houses get some surroundings, at least about 1 km. */
function roomy([w, s, e, n]: BBox): BBox {
  const [cx, cy] = [(w + e) / 2, (s + n) / 2];
  const h = Math.max((n - s) / 2, 0.005);
  const half = Math.max((e - w) / 2, 0.005 / Math.max(0.05, Math.cos((cy * Math.PI) / 180)));
  return [cx - half, cy - h, cx + half, cy + h];
}

interface NominatimHit { display_name: string; name?: string; boundingbox: [string, string, string, string]; geojson?: Geometry; category?: string }
interface PhotonHit { geometry: { coordinates: [number, number] }; properties: { name?: string; extent?: [number, number, number, number] } }

async function geocode(query: string, signal: AbortSignal, near?: BBox): Promise<Place> {
  const q = encodeURIComponent(query);
  // Of two places with one name, the closer one is meant: Bettingen near Basel, not the one in Lorraine.
  const { bbox: seen, view } = useMap.getState();
  const box = near ?? (view.zoom >= 7 ? seen : null);
  const close = box ? `&viewbox=${[box[0] - 0.3, box[3] + 0.3, box[2] + 0.3, box[1] - 0.3].map((v) => v.toFixed(2)).join(',')}` : '';
  const lang = getLanguage();
  const get = async <T,>(url: string): Promise<T | null> => {
    try {
      const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
      return r.ok ? ((await r.json()) as T) : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  };
  // "Kanton Zürich" must not become the city of Zurich.
  const canton = /^(kanton|canton( of| de| du)?|cantone)\s/i.test(query) ? ownerIn(query) : null;
  const what = canton?.startsWith('KT_') ? `state=${encodeURIComponent(localName(canton))}&country=ch` : `q=${q}`;
  const hits = await get<NominatimHit[]>(`https://nominatim.openstreetmap.org/search?${what}&format=jsonv2&limit=1&polygon_geojson=1&polygon_threshold=0.0003&accept-language=${lang}${close}`);
  const hit = hits?.[0];
  if (hit) {
    const [s, n, w, e] = hit.boundingbox.map(Number) as [number, number, number, number];
    const g = hit.geojson;
    const label = canton ? `${t('Canton of')} ${ownerName(canton)}` : hit.name || hit.display_name.split(',')[0]!;
    const { category } = hit;
    if ((g?.type === 'Polygon' || g?.type === 'MultiPolygon') && hit.category !== 'building') {
      return { label, bbox: [w, s, e, n], area: turf.feature(g as Polygon | MultiPolygon) as Area, boundary: true, category };
    }
    return { ...boxPlace(label, roomy([w, s, e, n])), category };
  }
  if (!hits) {
    const other = (await get<{ features: PhotonHit[] }>(`https://photon.komoot.io/api/?q=${q}&limit=1&lang=${lang}`))?.features;
    if (other?.[0]) {
      const { geometry: { coordinates: [x, y] }, properties: p } = other[0];
      const x4 = p.extent;
      return boxPlace(p.name ?? query, roomy(x4 ? [x4[0], x4[3], x4[2], x4[1]] : [x, y, x, y]));
    }
    const bundled = await bundledPlace(query);
    if (bundled) return bundled;
    if (!other) throw new Error(t('The place search did not answer. Move the map to {place} yourself and ask again for "here".', { place: query }));
  }
  throw new Error(t('No place called "{place}" was found.', { place: query }));
}

const cantons = new Map<string, string | null>();
/** The canton a point lies in, or null outside Switzerland. */
export async function cantonAt([lng, lat]: [number, number], signal: AbortSignal): Promise<string | null> {
  const key = `${lng.toFixed(2)},${lat.toFixed(2)}`;
  const known = cantons.get(key);
  if (known !== undefined) return known;
  const near = CANTONS.filter((id) => {
    const [w, s, e, n] = ownerBox(id);
    return lng >= w && lng <= e && lat >= s && lat <= n;
  });
  if (!near.length) return null;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}&zoom=10&format=jsonv2`, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    const { address } = (await r.json()) as { address?: Record<string, string> };
    const code = /^CH-([A-Z]{2})$/.exec(address?.['ISO3166-2-lvl4'] ?? '')?.[1];
    const found = code ? `KT_${code}` : null;
    cantons.set(key, found);
    return found;
  } catch {
    signal.throwIfAborted();
    // Without the search, the smallest box around the point is the best guess.
    const size = (id: string) => ((b) => (b[2] - b[0]) * (b[3] - b[1]))(ownerBox(id));
    return near.toSorted((a, b) => size(a) - size(b))[0]!;
  }
}

/** Large cities and countries that ship with the app, for when the place search is down. */
async function bundledPlace(query: string): Promise<Place | null> {
  const [cities, countries] = await Promise.all([import('../samples/data/cities.json'), import('../samples/data/countries.json')]);
  const match = (f: { properties: unknown }) => fold(String((f.properties as { name?: string }).name)) === fold(query);
  const city = (cities.default as unknown as { features: Feature<{ type: 'Point'; coordinates: [number, number] }>[] }).features.find(match);
  if (city) {
    const [x, y] = city.geometry.coordinates;
    const dx = 0.04 / Math.cos((y * Math.PI) / 180);
    return boxPlace(query, [x - dx, y - 0.04, x + dx, y + 0.04]);
  }
  const country = (countries.default as unknown as { features: Area[] }).features.find(match);
  return country ? { label: query, bbox: turf.bbox(country) as BBox, area: country, boundary: true } : null;
}
