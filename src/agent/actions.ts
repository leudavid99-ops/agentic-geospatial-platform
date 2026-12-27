import * as turf from '@turf/turf';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { BASEMAPS, type BasemapId } from '../config.ts';
import { addRasterSource, zoomTo } from '../engine/bridge.ts';
import { runCode } from '../engine/run.ts';
import { fitBounds } from '../geo/mapController.ts';
import { baseName, importData } from '../geo/importers.ts';
import { addServiceData, addServiceMap, chooseBasemap, layerKey, NothingHere } from '../geoservices/add.ts';
import { findService, type Hit, type Match, type Use } from '../geoservices/find.ts';
import { ownerBox, ownerIn, ownerName } from '../geoservices/owners.ts';
import { loadCatalog, searchCatalog } from '../geoservices/catalog.ts';
import { serviceName, type ServiceType } from '../geoservices/types.ts';
import { applyTool, formatArea, formatLength, solid, TOOLS, type ToolId } from '../geo/tools.ts';
import { areaOf, lengthOf } from '../geo/planar.ts';
import { selectedFrom } from '../geo/provenance.ts';
import { getLanguage, t } from '../i18n.ts';
import { COMPOSITES, compose, compositeName, DATASETS, aboutImage, searchItems, type CompositeId } from '../stac/stac.ts';
import { useConsole } from '../store/console.ts';
import { addVector, allLayers, findLayer, patchLayer, patchRasterStyle, patchVectorStyle, removeLayer } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { addPerimeterLayer } from '../store/perimeter.ts';
import { download } from '../geo/exporters.ts';
import { FORMATS, formatById } from '../geo/export/formats.ts';
import { inSwitzerland } from '../geo/export/table.ts';
import type { ConsoleEntry, Language, Layer, Metadata, RampName, VectorLayer, VectorRenderer } from '../types.ts';
import { loadOsm } from './osm.ts';
import { fold, kindById, kindsIn, OSM_KINDS } from './osmKinds.ts';
import { cantonAt, resolvePlace, viewPlace, type Place } from './places.ts';

export interface StepUpdate {
  label?: string;
  detail?: string;
  /** 0 to 1, or null when the length is unknown. */
  fraction?: number | null;
  /** Layer that a click on the step shows. */
  layer?: string;
}
/** Another thing the person can pick instead. */
export interface Choice { label: string; name: string; args: Args }
/** Thrown when several things could be meant, and the person has to say which. */
export class Unsure extends Error {
  constructor(message: string, readonly choices: Choice[]) {
    super(message);
  }
}
export interface ActionContext {
  signal: AbortSignal;
  update: (u: StepUpdate) => void;
  /** Shows code and waits until the user allows or refuses it. */
  confirm: (language: Language, code: string) => Promise<boolean>;
}
type Args = Record<string, unknown>;
const OSM_SOURCE: Metadata = { url: 'https://www.openstreetmap.org/copyright', kind: 'source' };
export interface Result { text: string; data: unknown; choices?: Choice[] }
export interface Action {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  properties: Record<string, object>;
  required?: string[];
  /** What the step is called while it runs. */
  label: (a: Args) => string;
  /** Returns the text for the person and the data for the model. */
  run: (a: Args, c: ActionContext) => Promise<Result>;
}

/** Finds a field by name or by the everyday word for it. */
function fieldOf(layer: VectorLayer, wanted: unknown): string {
  const key = fold(str(wanted));
  const names = layer.fields.map((f) => f.name);
  const alias = /^(hohe|hoehe|height|gebaudehohe)$/.test(key) ? 'height_m' : /^(art|typ|klasse|kategorie|type|kind|category)$/.test(key) ? 'class'
    : /^(anzahl|number)$/.test(key) ? 'count' : '';
  const found = names.find((n) => fold(n) === key) ?? names.find((n) => n === alias) ?? names.find((n) => fold(n).includes(key));
  if (found) return found;
  throw new Error(t('{layer} has no field called "{field}". Fields: {fields}.', { layer: layer.name, field: str(wanted), fields: names.join(', ') || '–' }));
}
const num = (n: number) => n.toLocaleString(getLanguage());
const str = (v: unknown) => (v == null ? '' : String(v));
const AREA = {
  type: 'string',
  description: 'Where: a place name such as "Bern" or "Zürich Altstadt", "view" for the visible map, "drawn" for the shape the user drew, "perimeter" for the project perimeter, or a layer name.',
};
const LAYER = { type: 'string', description: 'Exact name of a vector layer, "drawn" for the shapes the user drew, or "perimeter" for the project perimeter.' };

const CANTON = { type: 'string', description: 'Swiss canton, such as "Zürich", or a publisher such as "swisstopo" or "Stadt Zürich"' };
const CANTON_BOX = (owner: string) => (owner.startsWith('KT_') ? ownerBox(owner) : null);

/** Finds a layer by name, by part of its name, or by the kind of data it holds. "" means the newest. */
export function layerByText(text: string): Layer | undefined {
  const layers = allLayers();
  const exact = findLayer(text);
  if (exact) return exact;
  const key = fold(text).trim();
  if (!key) return layers[0];
  const kind = kindsIn(text)[0]?.kind;
  const named = kind ? layers.filter((l) => [kind.en, kind.de].some((n) => fold(l.name).startsWith(fold(n)))) : [];
  const matches = layers.filter((l) => fold(l.name).includes(key));
  // Prefer the data itself over something derived from it.
  return matches.find((l) => l.origin === 'osm') ?? matches[0] ?? named.find((l) => l.origin === 'osm') ?? named[0];
}
function need(text: unknown): Layer {
  const layer = layerByText(str(text));
  if (layer) return layer;
  const names = allLayers().map((l) => l.name).join(', ');
  throw new Error(names
    ? t('There is no layer called "{name}". Layers on the map: {names}.', { name: str(text), names })
    : t('There is no layer on the map yet. Load some data first.'));
}
export function vectorInput(text: unknown): VectorLayer {
  if (/^(drawn|gezeichnet)/i.test(str(text)) && !findLayer(str(text))) {
    const { drawn } = useMap.getState();
    if (!drawn.length) throw new Error(t('Nothing is drawn yet. Draw a box or polygon on the map first.'));
    return addVector({ type: 'FeatureCollection', features: structuredClone(drawn).map((f, i) => ({ ...f, properties: { id: i + 1 } })) }, { name: t('Drawn shapes'), origin: 'tool', provenance: { kind: 'own' } });
  }
  if (/^perimeter$/i.test(str(text)) && !findLayer(str(text))) return addPerimeterLayer();
  const layer = need(text);
  if (layer.kind === 'vector') return layer;
  throw new Error(t('"{name}" is an image. This needs a vector layer.', { name: layer.name }));
}

const about = (l: VectorLayer) => ({
  layer: l.name, table: l.table, features: l.data.features.length, geometry: l.geometryTypes,
  fields: l.fields.map((f) => `${f.name}:${f.type}`).slice(0, 30),
});
const sentences = (...parts: string[]) => parts.filter(Boolean).map((p) => p.replace(/\.$/, '')).join('. ');
const objects = (n: number) => (n === 1 ? t('1 object') : t('{n} objects', { n: num(n) }));

/** Total length and area in words, for the shapes that have them. */
export function totals(data: FeatureCollection<Geometry | null>): { count: number; length_m: number; area_m2: number } {
  let [length, area] = [0, 0];
  for (const f of solid(data)) {
    if (f.geometry.type.endsWith('LineString')) length += lengthOf(f);
    else if (f.geometry.type.endsWith('Polygon')) area += areaOf(f);
  }
  return { count: data.features.length, length_m: Math.round(length), area_m2: Math.round(area) };
}

const COLORS: Record<string, string> = {
  red: '#e0604f', rot: '#e0604f', blue: '#4f8fd6', blau: '#4f8fd6', green: '#6fb56a', grun: '#6fb56a', gruen: '#6fb56a',
  yellow: '#f0d25a', gelb: '#f0d25a', orange: '#f2a65a', purple: '#a77fd0', violett: '#a77fd0', lila: '#a77fd0',
  pink: '#e2679a', rosa: '#e79ab9', white: '#f4f8f8', weiss: '#f4f8f8', black: '#0b1216', schwarz: '#0b1216',
  gray: '#9aa9af', grey: '#9aa9af', grau: '#9aa9af', brown: '#a3764f', braun: '#a3764f', turquoise: '#4fc4bb', turkis: '#4fc4bb', tuerkis: '#4fc4bb',
};
export const COLOR_WORDS = Object.keys(COLORS);
const colorOf = (text: string) => {
  const hex = COLORS[fold(text)] ?? text;
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  throw new Error(t('"{color}" is not a color I know. Use a name such as red, or a code such as #e2679a.', { color: text }));
};

/** The result of the console since an entry, as text. */
function outputSince(id: number): string {
  const lines = useConsole.getState().entries.filter((e) => e.id > id).flatMap((e: ConsoleEntry): string[] => {
    if (e.kind === 'table') return [e.table.columns.join('\t'), ...e.table.rows.slice(0, 20).map((r) => r.map((v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 80)).join('\t')), `(${e.table.total} rows)`];
    return e.kind === 'stdout' || e.kind === 'stderr' || e.kind === 'info' || e.kind === 'error' ? [e.text] : [];
  });
  return lines.join('\n').slice(0, 4000);
}
const code = (language: Language, label: string, description: string): Action => ({
  name: `run_${language}`, description,
  properties: { code: { type: 'string', description: `Complete ${label} code.` } }, required: ['code'],
  label: () => t('Run {language}', { language: label }),
  async run(a, c) {
    if (!(await c.confirm(language, str(a.code)))) return { text: t('Not run'), data: 'The user chose not to run this code. Ask what they want instead.' };
    c.signal.throwIfAborted();
    const before = useConsole.getState().entries.at(-1)?.id ?? 0;
    const stop = () => void import('../engine/run.ts').then((m) => m.stopRun());
    c.signal.addEventListener('abort', stop, { once: true });
    const ok = await runCode(language, str(a.code), true);
    c.signal.removeEventListener('abort', stop);
    c.signal.throwIfAborted();
    const output = outputSince(before);
    if (!ok) throw new Error(output || t('The code failed.'));
    return { text: output.split('\n').slice(0, 12).join('\n') || t('Done'), data: { output } };
  },
});

const tool = (name: string, id: ToolId, o: {
  description: string; properties: Record<string, object>; required: string[];
  label: (layer: string, other: string, a: Args) => string;
}): Action => ({
  name, description: o.description, required: o.required,
  properties: { ...o.properties, name: { type: 'string', description: 'Optional name for the result layer.' } },
  label: (a) => o.label(str(a.layer) || t('newest layer'), str(a.other), a),
  async run(a, c) {
    const layer = vectorInput(a.layer);
    const other = TOOLS.find((x) => x.id === id)!.needs?.startsWith('other') ? vectorInput(a.other) : undefined;
    const title = o.label(layer.name, other?.name ?? '', a);
    c.update({ label: title, fraction: 0 });
    // Merging thousands of buffers would take minutes, and overlaps do little harm there.
    const merge = id === 'buffer' && a.merge !== false && layer.data.features.length <= 4000;
    const result = await applyTool(id, layer, {
      distance: a.distance_m == null ? undefined : Number(a.distance_m), field: a.field ? fieldOf(layer, a.field) : null, other: other?.data, merge,
    }, str(a.name) || title, {
      signal: c.signal,
      onProgress: (out, done, total) => c.update({ detail: objects(out.length), fraction: done / total, layer: title }),
    });
    const sum = totals(result.data);
    return {
      text: [objects(sum.count), sum.area_m2 ? formatArea(sum.area_m2) : '', sum.length_m ? formatLength(sum.length_m) : ''].filter(Boolean).join(', '),
      data: { ...about(result), ...sum },
    };
  },
});
const meters = (a: Args) => formatLength(Number(a.distance_m) || 0);

export const ACTIONS: Action[] = [
  {
    name: 'load_osm',
    description: 'Loads OpenStreetMap objects for an area as a new vector layer. The map fills up while it loads.',
    properties: { kind: { type: 'string', enum: OSM_KINDS.map((k) => k.id) }, area: AREA },
    required: ['kind', 'area'],
    label: (a) => t('Load {kind}', { kind: t(kindById(str(a.kind))?.en ?? str(a.kind)) }),
    async run(a, c) {
      const kind = kindById(str(a.kind)) ?? kindsIn(str(a.kind))[0]?.kind;
      if (!kind) throw new Error(t('"{kind}" cannot be loaded from OpenStreetMap here.', { kind: str(a.kind) }));
      const place = await resolvePlace(str(a.area), c.signal);
      const name = place.view ? t(kind.en) : `${t(kind.en)}, ${place.label}`;
      c.update({ label: t('Load {kind}', { kind: name }), fraction: 0 });
      if (!place.view) fitBounds(place.bbox);
      const style = { color: kind.color, radius: 5, lineWidth: kind.shape === 'line' ? 2 : 1, fillOpacity: 0.55 };
      let added = false;
      const show = (features: Feature[]) => {
        const layer = addVector({ type: 'FeatureCollection', features }, { name, origin: 'osm', metadata: OSM_SOURCE, ...(added ? {} : { style }) });
        added = true;
        return layer;
      };
      const { features, note } = await loadOsm(kind, place.bbox, place.area, {
        signal: c.signal,
        onProgress: (done, total, count) =>
          c.update({ detail: t('{done} of {total} map tiles, {objects}', { done, total, objects: objects(count) }), fraction: done / total, layer: name }),
        onPartial: show,
      });
      if (!features.length) throw new Error(t('OpenStreetMap has no {kind} here.', { kind: t(kind.en) }));
      const layer = show(features);
      const sum = totals(layer.data);
      const where = place.view && a.implied ? t('Only the map view, because no place was named.') : '';
      // Tiles split lines, so a number of lines would mean nothing.
      const size = kind.shape === 'line' ? formatLength(sum.length_m) : objects(sum.count);
      return {
        text: [size, kind.shape === 'area' && kind.id !== 'buildings' ? formatArea(sum.area_m2) : '', where, note].filter(Boolean).join('. ').replace(/^(.*?)\. (?=[\d.,]+ (km²|ha|m²))/, '$1, '),
        data: { ...about(layer), ...sum, ...(kind.shape === 'line' ? { remark: 'Lines are split into segments. Report the length, not the count.' } : {}), note },
      };
    },
  },
  {
    name: 'load_satellite',
    description: 'Shows the clearest recent satellite image of an area: true color, false color, NDVI (vegetation) or NDWI (water).',
    properties: {
      area: AREA, image: { type: 'string', enum: COMPOSITES.map((x) => x.id) },
      satellite: { type: 'string', enum: ['sentinel-2', 'landsat'] },
      start: { type: 'string', description: 'First day, YYYY-MM-DD. Default: 90 days ago.' }, end: { type: 'string', description: 'Last day, YYYY-MM-DD. Default: today.' },
      max_cloud: { type: 'number', description: 'Most cloud cover in percent. Default 20.' },
    },
    required: ['area'],
    label: () => t('Load satellite image'),
    async run(a, c) {
      const place = await resolvePlace(str(a.area), c.signal);
      const image = (COMPOSITES.find((x) => x.id === a.image)?.id ?? 'true-color') as CompositeId;
      const dataset = DATASETS.find((d) => d.id === (a.satellite === 'landsat' ? 'landsat-pc' : 's2-e84'))!;
      if (!place.view) fitBounds(place.bbox);
      c.update({ label: t('Load {kind}', { kind: `${t(compositeName(image))}, ${place.label}` }), detail: t('Searching for a clear image'), fraction: null });
      const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
      const [w, s, e, n] = place.bbox;
      const middle: [number, number] = [(w + e) / 2, (s + n) / 2];
      const search = async (start: string, cloud: number) => {
        const items = await searchItems(dataset, { bbox: [middle[0], middle[1], middle[0] + 1e-4, middle[1] + 1e-4], start, end: str(a.end) || day(0), maxCloud: cloud, limit: 40 }, c.signal);
        return items.filter((i) => turf.booleanPointInPolygon(middle, turf.feature(i.geometry) as never))
          .sort((x, y) => (x.properties['eo:cloud_cover'] ?? 100) - (y.properties['eo:cloud_cover'] ?? 100))[0];
      };
      const cloud = a.max_cloud == null ? 20 : Number(a.max_cloud);
      const item = (await search(str(a.start) || day(-90), cloud)) ?? (a.start ? undefined : await search(day(-365), Math.max(cloud, 40)));
      if (!item) throw new Error(t('No clear image was found. Allow more cloud or a longer period.'));
      const date = (item.properties.datetime ?? '').slice(0, 10);
      const { source, style } = compose(item, dataset, image);
      const name = `${t(compositeName(image))}, ${place.label}, ${date}`;
      c.update({ detail: t('Opening the image from {date}', { date }) });
      await addRasterSource(source, { name, bands: style.bands, style }, 'stac', aboutImage(item, dataset, style));
      const cover = Number(item.properties['eo:cloud_cover'] ?? 0).toFixed(1);
      const covered = place.boundary || place.bbox[2] - place.bbox[0] > 0.3 ? turf.booleanContains(turf.feature(item.geometry) as never, turf.bboxPolygon(place.bbox)) : true;
      c.update({ layer: name });
      return {
        text: t('{date}, {cloud}% cloud', { date, cloud: cover }) + (covered ? '' : `. ${t('One image does not cover the whole area.')}`),
        data: { layer: name, date, cloud_cover: cover, covers_whole_area: covered, scene: item.id },
      };
    },
  },
  {
    name: 'load_url',
    description: 'Loads GeoJSON, GeoParquet, CSV with coordinates, GeoTIFF or a zipped Shapefile from a web address the user gave.',
    properties: { url: { type: 'string' } }, required: ['url'],
    label: (a) => t('Load {kind}', { kind: baseName(str(a.url)) }),
    async run(a, c) {
      const { name, note } = await importData(str(a.url));
      const layer = findLayer(name);
      c.update({ layer: name });
      return {
        text: [layer?.kind === 'vector' ? objects(layer.data.features.length) : t('Image'), note].filter(Boolean).join('. '),
        data: layer?.kind === 'vector' ? about(layer) : { layer: name, kind: 'raster' },
      };
    },
  },
  {
    name: 'find_geoservices',
    description: 'Searches 44,000 official Swiss map layers (WMS, WMTS) and data layers (WFS) of the cantons, the Confederation and some cities. Topics are in German, French or Italian, such as "Nutzungsplanung", "Gefahrenkarte" or "forêt". Then load one with add_geoservice, using its exact title.',
    properties: { query: { type: 'string', description: 'Topic only, without the canton' }, canton: CANTON, service: { type: 'string', enum: ['WMS', 'WMTS', 'WFS'] } },
    required: ['query'],
    label: (a) => t('Search the geoservices for {query}', { query: str(a.query) }),
    async run(a) {
      const owner = a.canton ? ownerIn(str(a.canton)) : null;
      const { hits, total } = await searchCatalog({ query: str(a.query), owner, services: a.service ? [str(a.service) as ServiceType] : undefined, near: owner ? undefined : useMap.getState().view.center, limit: 25 });
      if (!hits.length) throw new Error(t('No geoservice was found for "{query}".', { query: str(a.query) }));
      return {
        text: [t('{n} found', { n: num(total) }), ...hits.slice(0, 6).map((h) => `${h.title}, ${ownerName(h.owner)} (${serviceName(h)})`)].join('\n'),
        data: { total, layers: hits.map((h) => ({ title: h.title, canton: ownerName(h.owner), service: h.service })) },
      };
    },
  },
  {
    name: 'add_geoservice',
    description: 'Adds a layer of a Swiss canton or of swisstopo, or from any WMS, WMTS, WFS or OGC API Features address: as the background map, as a map image on top, or as data to analyze. Use "data" for buffers, overlays and SQL. Aerial photos and base maps are "background".',
    properties: {
      query: { type: 'string', description: 'Title or topic, such as "Orthofoto", "Basisplan" or "Nutzungsplanung", without the canton' }, canton: CANTON,
      as: { type: 'string', enum: ['background', 'layer', 'data'] }, area: { ...AREA, description: `${AREA.description} Default: the whole canton for data.` },
      url: { type: 'string', description: 'Address of a service, only if the user gave one' },
    },
    required: ['query', 'as'],
    label: (a) => t('Load {kind}', { kind: [str(a.query) || t('geoservice'), str(a.canton)].filter(Boolean).join(', ') }),
    async run(a, c) {
      const wanted: Use = a.as === 'data' || a.as === 'layer' ? a.as : 'background';
      const query = str(a.query);
      c.update({ detail: t('Searching the geoservices'), fraction: null });
      const { view } = useMap.getState();
      let place: Place | null = null;
      try {
        place = a.area ? await resolvePlace(str(a.area), c.signal) : null;
      } catch (e) {
        // What looked like a place belongs to the topic.
        if (!a.phrase) throw e;
        return await this.run({ ...a, query: a.phrase, phrase: undefined, area: undefined }, c);
      }
      const middle: [number, number] = place ? [(place.bbox[0] + place.bbox[2]) / 2, (place.bbox[1] + place.bbox[3]) / 2] : view.center;
      const named = ownerIn(str(a.canton));
      // Without a canton, it is the one of the place, or the one the map shows.
      const owner = named ?? (!a.url && (place || view.zoom >= 8) ? await cantonAt(middle, c.signal) : null);
      const exact = str(a.exact);
      const match: Match = exact
        ? { hits: (await loadCatalog(named)).filter((l) => layerKey(l) === exact).slice(0, 1).map((layer) => ({ layer, as: wanted })), sure: true, note: '' }
        : await findService({ query, owner, as: wanted, url: str(a.url) || undefined, near: middle });
      const choice = ({ layer: l, as }: Hit): Choice => ({
        label: `${l.title}${l.owner ? `, ${ownerName(l.owner)}` : ''} (${as === 'data' ? t('data') : t('map')})`,
        name: 'add_geoservice', args: { ...a, query: l.title, as, ...(a.url ? { url: a.url, query: l.name } : { exact: layerKey(l) }), ...(named || !owner ? {} : { canton: ownerName(owner), area: a.area ?? 'view' }) },
      });
      const others = (used?: Hit) => [...new Map(match.hits.filter((h) => h !== used && h.layer.title !== used?.layer.title).map((h) => [`${h.layer.title}${h.layer.owner}`, choice(h)])).values()];
      if (!match.sure || !match.hits.length) {
        // "Fruchtfolgeflächen und Grundwasserschutzzonen" are two datasets.
        const both = query.split(/\s+(?:und|and)\s+/i);
        if (both.length > 1 && !a.url && !exact) {
          const each = await Promise.all(both.map((q) => findService({ query: q, owner, as: wanted, near: middle })));
          if (each.every((m) => m.sure && m.hits.length)) {
            const done: Result[] = [];
            for (const q of both) done.push(await this.run({ ...a, query: q }, c));
            return { text: done.map((r) => r.text).join('\n'), data: done.map((r) => r.data) };
          }
        }
        // "Nutzungsplanung Riehen" ends in a place.
        const tail = /^(.+?)\s+(\p{Lu}[\p{L}-]+)$/u.exec(query);
        if (tail && !place && !a.url && !exact) {
          const at = await resolvePlace(tail[2], c.signal).catch(() => null);
          const there = at?.boundary && (await findService({ query: tail[1]!, owner: named, as: wanted, near: middle }));
          if (there && there.sure && there.hits.length) return await this.run({ ...a, query: tail[1], area: tail[2] }, c);
        }
        const choices = others().slice(0, 5);
        const kind = kindById(str(a.osm));
        if (kind) choices.unshift({ label: `${getLanguage() === 'de' ? kind.de : kind.en} (OpenStreetMap)`, name: 'load_osm', args: { kind: kind.id, area: a.osm_area } });
        throw new Unsure(sentences(t('No dataset called "{query}" was found{where}.', { query, where: owner ? ` (${ownerName(owner)})` : '' }), match.note, choices.length ? t('Did you mean one of these?') : t('Try another word, or search under Geoservices.')) + (choices.length ? '' : '.'), choices);
      }
      let problem: unknown;
      const down = new Set<string>();
      for (const hit of match.hits) {
        const { layer: l, as } = hit;
        const host = new URL(l.url).host;
        if (down.has(host)) continue;
        c.signal.throwIfAborted();
        c.update({ label: t('Load {kind}', { kind: [l.title, l.owner && ownerName(l.owner)].filter(Boolean).join(', ') }), detail: host, fraction: null });
        const box = place ? (place.view ? null : place.bbox) : named ? CANTON_BOX(named) : null;
        const only = as !== wanted && wanted === 'data' ? t('This is only published as a map image, not as data.') : '';
        try {
          if (as === 'data') {
            if (box) fitBounds(box);
            // A service for all of Switzerland is cut to the canton that was asked for.
            const canton = named?.startsWith('KT_') && l.owner !== named ? await resolvePlace(`Kanton ${ownerName(named)}`, c.signal) : null;
            const area = place?.area ?? canton?.area ?? (named || a.url ? null : viewPlace().area);
            const { layer, note } = await addServiceData(l, {
              area, signal: c.signal, place: canton?.label,
              onProgress: (n, total, name) => c.update({ detail: total ? t('{n} of {total}', { n: num(n), total: objects(total) }) : objects(n), fraction: total ? n / total : null, layer: name }),
            });
            c.update({ layer: layer.name });
            const sum = totals(layer.data);
            const where = !named && (!place || place.view) && !a.url ? t('in the map view') : '';
            return { text: sentences([objects(sum.count), where].filter(Boolean).join(' '), note), data: { ...about(layer), ...sum, source: l.url, note }, choices: others(hit).slice(0, 3) };
          }
          const { layer, note } = await addServiceMap(l, { background: as === 'background', target: box, signal: c.signal });
          c.update({ layer: layer.name });
          return {
            text: sentences(`${as === 'background' ? t('Background map') : t('Map image')}, ${l.service} ${host}`, only, note, match.note),
            data: { layer: layer.name, shown_as: as, service: l.service, source: l.url, note: [only, match.note, note].filter(Boolean).join(' ') }, choices: others(hit).slice(0, 3),
          };
        } catch (e) {
          c.signal.throwIfAborted();
          problem ??= e;
          // An empty layer says nothing about the server.
          if (!(e instanceof NothingHere)) down.add(host);
        }
      }
      throw problem;
    },
  },
  tool('buffer', 'buffer', {
    description: 'Draws a buffer around every feature. Overlapping buffers are merged into one area unless merge is false.',
    properties: { layer: LAYER, distance_m: { type: 'number', description: 'Metres' }, merge: { type: 'boolean' } }, required: ['layer', 'distance_m'],
    label: (l, _, a) => `${l}, ${t('buffer')} ${meters(a)}`,
  }),
  tool('intersect', 'intersect', {
    description: 'Overlay: keeps the parts of `layer` that lie inside the polygons of `other` and joins the attributes of both.',
    properties: { layer: LAYER, other: LAYER }, required: ['layer', 'other'],
    label: (l, o) => `${l} ∩ ${o}`,
  }),
  tool('clip', 'clip', {
    description: 'Cuts `layer` to the outline of the polygons in `other`. Attributes of `layer` stay as they are.',
    properties: { layer: LAYER, other: LAYER }, required: ['layer', 'other'],
    label: (l, o) => t('{layer} clipped to {other}', { layer: l, other: o }),
  }),
  tool('difference', 'difference', {
    description: 'Removes from `layer` everything covered by the polygons of `other`.',
    properties: { layer: LAYER, other: LAYER }, required: ['layer', 'other'],
    label: (l, o) => t('{layer} without {other}', { layer: l, other: o }),
  }),
  tool('select_near', 'near', {
    description: 'Selects whole features of `layer` within a distance of features in `other`. Distance 0 means touching or overlapping.',
    properties: { layer: LAYER, other: LAYER, distance_m: { type: 'number', description: 'Metres' } }, required: ['layer', 'other', 'distance_m'],
    label: (l, o, a) => (Number(a.distance_m) ? t('{layer} within {distance} of {other}', { layer: l, other: o, distance: meters(a) }) : t('{layer} touching {other}', { layer: l, other: o })),
  }),
  tool('count_in_polygons', 'count', {
    description: 'Counts the features of `other` in each polygon of `layer`. The result has the fields count and per_km2 and is colored by count.',
    properties: { layer: { ...LAYER, description: 'Polygon layer' }, other: LAYER }, required: ['layer', 'other'],
    label: (l, o) => t('{other} per {layer}', { layer: l, other: o }),
  }),
  tool('dissolve', 'dissolve', {
    description: 'Merges polygons into one, or into one per value of a field.',
    properties: { layer: LAYER, field: { type: 'string' } }, required: ['layer'],
    label: (l) => t('{layer} merged', { layer: l }),
  }),
  tool('centroids', 'centroids', {
    description: 'Makes a point in the middle of each feature.',
    properties: { layer: LAYER }, required: ['layer'],
    label: (l) => t('{layer} centers', { layer: l }),
  }),
  {
    name: 'filter',
    description: 'Copies the features of a layer that match a condition on one field into a new layer.',
    properties: {
      layer: LAYER, field: { type: 'string' }, operator: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'contains'] },
      value: { type: ['string', 'number', 'boolean'] },
    },
    required: ['layer', 'field', 'operator', 'value'],
    label: (a) => `${str(a.layer)}: ${str(a.field)} ${str(a.operator)} ${str(a.value)}`,
    async run(a, c) {
      const layer = vectorInput(a.layer);
      const field = fieldOf(layer, a.field);
      const wanted = str(a.value);
      const n = wanted.trim() === '' ? NaN : Number(wanted);
      const test = (v: unknown): boolean => {
        if (v == null) return false;
        const same = typeof v === 'number' && Number.isFinite(n) ? v === n : fold(String(v)) === fold(wanted);
        switch (a.operator) {
          case '=': return same;
          case '!=': return !same;
          case 'contains': return fold(String(v)).includes(fold(wanted));
          case '>': return Number(v) > n;
          case '>=': return Number(v) >= n;
          case '<': return Number(v) < n;
          case '<=': return Number(v) <= n;
          default: throw new Error(`Unknown operator ${str(a.operator)}`);
        }
      };
      const features = layer.data.features.filter((f) => test(f.properties?.[field]));
      if (!features.length) throw new Error(t('No object matches this condition.'));
      const result = addVector({ type: 'FeatureCollection', features }, { name: `${layer.name}: ${field} ${str(a.operator)} ${wanted}`, origin: 'tool', provenance: selectedFrom(layer) });
      c.update({ layer: result.name });
      return { text: t('{n} of {total}', { n: num(features.length), total: objects(layer.data.features.length) }), data: about(result) };
    },
  },
  {
    name: 'summarize',
    description: 'Counts features and adds up their length and area, optionally per value of a field.',
    properties: { layer: LAYER, group_by: { type: 'string' } }, required: ['layer'],
    label: (a) => t('Measure {layer}', { layer: str(a.layer) || t('newest layer') }),
    async run(a, c) {
      const layer = vectorInput(a.layer);
      c.update({ label: t('Measure {layer}', { layer: layer.name }), layer: layer.name });
      const field = a.group_by ? fieldOf(layer, a.group_by) : null;
      const describe = (s: ReturnType<typeof totals>) => [
        s.length_m && layer.origin === 'osm' ? '' : objects(s.count), s.length_m ? formatLength(s.length_m) : '', s.area_m2 ? formatArea(s.area_m2) : '',
      ].filter(Boolean).join(', ');
      const total = totals(layer.data);
      if (!field) return { text: describe(total), data: { layer: layer.name, ...total } };
      const groups = [...Map.groupBy(layer.data.features, (f) => str(f.properties?.[field]) || '–')]
        .map(([value, features]) => ({ value, ...totals({ type: 'FeatureCollection', features }) })).sort((x, y) => y.count - x.count);
      return {
        text: groups.slice(0, 12).map((g) => `${g.value}: ${describe(g)}`).join('\n') + (groups.length > 12 ? `\n${t('and {n} more', { n: groups.length - 12 })}` : ''),
        data: { layer: layer.name, total, groups: groups.slice(0, 40) },
      };
    },
  },
  {
    name: 'style_layer',
    description: 'Changes how a layer looks. Give only what should change.',
    properties: {
      layer: { type: 'string' }, color: { type: 'string', description: 'Color name or #rrggbb' }, color_by: { type: 'string', description: 'Field that sets the color' },
      ramp: { type: 'string', enum: ['viridis', 'magma', 'terrain', 'vegetation', 'water', 'gray'] }, opacity: { type: 'number', description: '0 to 1' },
      size: { type: 'number', description: 'Point radius or line width in pixels' }, renderer: { type: 'string', enum: ['standard', 'heatmap', 'hexbin'], description: 'Heatmap and hexbin work for points only.' },
      visible: { type: 'boolean' },
    },
    required: ['layer'],
    label: (a) => t(a.visible === false ? 'Hide {layer}' : a.visible === true ? 'Show {layer}' : 'Style {layer}', { layer: str(a.layer) || t('newest layer') }),
    async run(a, c) {
      const layer = need(a.layer);
      c.update({ label: t(a.visible === false ? 'Hide {layer}' : a.visible === true ? 'Show {layer}' : 'Style {layer}', { layer: layer.name }), layer: layer.name });
      if (a.visible != null || a.opacity != null) {
        patchLayer(layer.id, {
          ...(a.visible != null ? { visible: a.visible === true } : {}),
          ...(a.opacity != null ? { opacity: Math.max(0, Math.min(1, Number(a.opacity))) } : {}),
        });
      }
      const ramp = a.ramp ? { ramp: str(a.ramp) as RampName } : {};
      if (layer.kind !== 'vector') {
        if (a.ramp && layer.kind === 'raster') patchRasterStyle(layer.id, ramp);
        return { text: t('Done'), data: { ok: true } };
      }
      const field = a.color_by ? fieldOf(layer, a.color_by) : null;
      const size = Number(a.size);
      patchVectorStyle(layer.id, {
        ...ramp,
        ...(a.color ? { color: colorOf(str(a.color)), colorBy: null } : {}),
        ...(field ? { colorBy: field } : {}),
        ...(a.size != null && size > 0 ? { radius: Math.min(40, size), lineWidth: Math.min(20, size) } : {}),
        ...(a.renderer ? { renderer: str(a.renderer) as VectorRenderer } : {}),
      });
      return { text: t('Done'), data: { ok: true } };
    },
  },
  {
    name: 'remove_layer', description: 'Removes a layer from the map. The user can undo it.',
    properties: { layer: { type: 'string', description: 'Layer name, or "all"' } }, required: ['layer'],
    label: (a) => t('Remove {layer}', { layer: /^(all|alle?s?)$/i.test(str(a.layer)) ? t('all layers') : str(a.layer) || t('newest layer') }),
    async run(a, c) {
      const targets = /^(all|alle?s?)$/i.test(str(a.layer)) ? [...allLayers()] : [need(a.layer)];
      if (targets.length === 1) c.update({ label: t('Remove {layer}', { layer: targets[0]!.name }) });
      targets.forEach((l) => removeLayer(l.id));
      return { text: t('Done'), data: { removed: targets.map((l) => l.name) } };
    },
  },
  {
    name: 'export_layer', description: 'Saves a vector layer as a file on the computer of the user.',
    properties: {
      layer: LAYER, format: { type: 'string', enum: FORMATS.map((f) => f.id), description: 'gpkg unless the user asks for another one' },
      crs: { type: 'string', enum: ['EPSG:2056', 'EPSG:4326'], description: 'Only if the user asks. Layers in Switzerland are saved in EPSG:2056 otherwise.' },
    }, required: ['layer'],
    label: (a) => t('Export {layer}', { layer: str(a.layer) || t('newest layer') }),
    async run(a, c) {
      const layer = vectorInput(a.layer);
      const format = formatById(str(a.format) || 'gpkg');
      if (!format) throw new Error(t('Unknown format. Possible are {formats}.', { formats: FORMATS.map((f) => f.label).join(', ') }));
      const swiss = inSwitzerland(layer);
      if (str(a.crs) === 'EPSG:2056' && !swiss) throw new Error(t('LV95 is only for data in Switzerland.'));
      const crs = format.id === 'geojson' || !swiss || str(a.crs) === 'EPSG:4326' ? 4326 : 2056;
      c.update({ label: t('Export {layer}', { layer: layer.name }), detail: `${format.label}, EPSG:${crs}`, fraction: null });
      const { exportInBrowser } = await import('../geo/export/client.ts');
      const { name, blob, notes } = await exportInBrowser(layer, format.id, crs, c.signal);
      c.signal.throwIfAborted();
      download(name, blob);
      const lv95 = format.id === 'geojson' && str(a.crs) === 'EPSG:2056' ? [t('GeoJSON is always in longitude and latitude.')] : [];
      return { text: sentences(t('Saved as {name}', { name }), objects(layer.data.features.length), ...lv95, ...notes), data: { file: name, crs: `EPSG:${crs}`, notes } };
    },
  },
  {
    name: 'zoom_to', description: 'Moves the map to a place or layer.',
    properties: { target: AREA }, required: ['target'],
    label: (a) => t('Go to {place}', { place: str(a.target) }),
    async run(a, c) {
      const layer = findLayer(str(a.target));
      if (layer?.bbox) {
        zoomTo({ layer: layer.id });
        return { text: t('Done'), data: { ok: true } };
      }
      const target = str(a.target);
      // "Zeige X" may name a place or a dataset. An article speaks for a dataset, a town or region for a place.
      const topic = a.or_data === true && !ownerIn(target);
      const place = topic && a.article === true ? null : await resolvePlace(target, c.signal).catch((e: unknown) => {
        if (topic) return null;
        throw e;
      });
      if (topic && !(place?.view || /^(place|boundary|natural|waterway|landuse|tourism|railway|aeroway|leisure)$/.test(place?.category ?? ''))) {
        return actionByName('add_geoservice')!.run({ query: target, as: 'layer' }, c);
      }
      if (!place) throw new Error(t('No place called "{place}" was found.', { place: target }));
      if (!place.view) fitBounds(place.bbox);
      return { text: place.label, data: { place: place.label, bbox: place.bbox } };
    },
  },
  {
    name: 'load_boundary', description: 'Adds the boundary of a place, such as a city, canton or country, as a polygon layer.',
    properties: { place: { type: 'string' } }, required: ['place'],
    label: (a) => t('Load {kind}', { kind: `${t('Boundary')}, ${str(a.place)}` }),
    async run(a, c) {
      const place = await resolvePlace(str(a.place), c.signal);
      if (!place.boundary) throw new Error(t('No boundary was found for "{place}".', { place: place.label }));
      const name = `${t('Boundary')}, ${place.label}`;
      const layer = addVector({ ...place.area, properties: { name: place.label, area_km2: Number((areaOf(place.area) / 1e6).toFixed(2)) } }, { name, origin: 'osm', metadata: OSM_SOURCE, style: { color: '#e2679a', fillOpacity: 0.08, lineWidth: 2 } });
      if (!place.view) fitBounds(place.bbox);
      c.update({ layer: name });
      return { text: formatArea(areaOf(place.area)), data: { ...about(layer), area_m2: Math.round(areaOf(place.area)) } };
    },
  },
  {
    name: 'set_basemap', description: 'Changes the background map.',
    properties: { basemap: { type: 'string', enum: BASEMAPS.map((b) => b.id) } }, required: ['basemap'],
    label: () => t('Change the basemap'),
    async run(a) {
      const base = BASEMAPS.find((b) => b.id === a.basemap);
      if (!base) throw new Error(`Unknown basemap ${str(a.basemap)}`);
      chooseBasemap(base.id as BasemapId);
      return { text: t(base.label), data: { ok: true } };
    },
  },
  code('sql', 'SQL', 'Runs DuckDB spatial SQL when no other tool fits. The user must allow it first.'),
  code('python', 'Python', 'Runs Python when no other tool fits, for example for clustering or charts. The user must allow it first.'),
];
export const actionByName = (name: string) => ACTIONS.find((a) => a.name === name);
