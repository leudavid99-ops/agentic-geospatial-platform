import * as turf from '@turf/turf';
import type { Feature } from 'geojson';
import type { BasemapId } from '../config.ts';
import { fitBounds, settled, zoomMap } from '../geo/mapController.ts';
import { isPublicBody } from '../geo/provenance.ts';
import type { Area } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import { addTiles, addVector, patchLayer, removeBackground } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import type { BBox, Metadata, Provenance, TileLayer, TileSource, VectorLayer } from '../types.ts';
import { loadCatalog } from './catalog.ts';
import { lookUp } from './geocat.ts';
import { metadataOf } from './metadata.ts';
import { wmsCrs, wmtsGrid } from './ows.ts';
import { loadItems } from './ogcapi.ts';
import { creditOf, ownerBox, ownerName } from './owners.ts';
import { getMapUrl, mercatorBox, serviceTile } from './tiles.ts';
import type { ServiceLayer } from './types.ts';
import { loadWfs } from './wfs.ts';

/** The service works but has no objects in the area. */
export class NothingHere extends Error {}

export const layerKey = (l: ServiceLayer) => `${l.service} ${l.url} ${l.name}`;
export const layerTitle = (l: ServiceLayer) => (l.owner ? `${l.title}, ${ownerName(l.owner)}` : l.title);

/** Changes the basemap, which also takes away a background from a geoservice. */
export function chooseBasemap(basemap: BasemapId): void {
  removeBackground();
  useMap.setState({ basemap });
}

const tileOf = ([lng, lat]: [number, number], z: number) => {
  const [x, y] = turf.toMercator([lng, lat]) as [number, number];
  const size = 40075016.685578488 / 2 ** z;
  return [z, Math.floor((x + 20037508.342789244) / size), Math.floor((20037508.342789244 - y) / size)] as const;
};

async function sourceOf(l: ServiceLayer, near: [number, number], signal: AbortSignal): Promise<{ source: TileSource; bbox: BBox | null }> {
  if (l.service === 'WMTS') {
    const { grid, bbox } = await wmtsGrid(l.url, l.name);
    return { source: { type: 'wmts', grid }, bbox: l.bbox ?? bbox };
  }
  const source = { type: 'wms' as const, url: l.url, layer: l.name, crs: 'EPSG:3857' };
  // Most services know web mercator. Asking for a small picture is quicker than reading all they offer.
  const r = await fetch(getMapUrl(source, mercatorBox(...tileOf(near, 15)), 64, 64), { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) }).catch(() => null);
  signal.throwIfAborted();
  const picture = r?.ok && /^image\//.test(r.headers.get('content-type') ?? '') ? await createImageBitmap(await r.blob()).catch(() => null) : null;
  // Some answer with an empty picture instead of an error, so an empty one is checked against what the service offers.
  if (!picture) source.crs = await wmsCrs(l.url, l.name);
  else if (oneColor(picture)) source.crs = await wmsCrs(l.url, l.name).catch(() => source.crs);
  return { source, bbox: l.bbox };
}

/** True for a layer that shows nothing at a place and scale. */
const isBlank = async (source: TileSource, at: [number, number], zoom: number, signal: AbortSignal) => oneColor(await serviceTile(source, ...tileOf(at, zoom), signal));
function oneColor(image: ImageBitmap): boolean {
  const canvas = new OffscreenCanvas(64, 64);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, 64, 64);
  const px = new Uint32Array(ctx.getImageData(0, 0, 64, 64).data.buffer);
  return px.every((v) => v === px[0]);
}

const overlaps = (a: BBox, b: BBox) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Puts a WMS or WMTS layer on the map. Fails before anything changes if the service cannot be used. */
export async function addServiceMap(l: ServiceLayer, { background, target, signal }: { background: boolean; target?: BBox | null; signal: AbortSignal }): Promise<{ layer: TileLayer; note: string }> {
  const home = target ?? l.bbox ?? ownerBox(l.owner);
  const { bbox: seen, view } = useMap.getState();
  // Stay where the user is looking, unless the layer has nothing there or a place was named.
  const move = !!target || !(view.center[0] >= home[0] && view.center[0] <= home[2] && view.center[1] >= home[1] && view.center[1] <= home[3] && overlaps(seen, home));
  const near: [number, number] = move ? [(home[0] + home[2]) / 2, (home[1] + home[3]) / 2] : view.center;
  const { source, bbox } = await sourceOf(l, near, signal);
  signal.throwIfAborted();
  const layer = addTiles({
    name: layerTitle(l), source, background, key: layerKey(l), legend: l.legend, bbox: bbox ?? (l.owner.startsWith('KT_') && !background ? ownerBox(l.owner) : null),
    attribution: `© ${creditOf(l)}`, metadata: metadataOf(l), provenance: provenanceOf(l),
  });
  void describe(l).then((metadata) => metadata && patchLayer(layer.id, { metadata }));
  if (move) fitBounds(home);
  await settled();

  // Many layers are drawn only from a certain scale on.
  const { center, zoom } = useMap.getState().view;
  const now = Math.round(zoom);
  let note = '';
  // A slow service must not hold up the answer.
  const hurry = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  try {
    if (await isBlank(source, center, now, hurry)) {
      for (const z of [now + 1, now + 2, now + 3, now + 4, now + 6]) {
        if (z > 18 || (await isBlank(source, center, z, hurry))) continue;
        if (move) zoomMap(z);
        else note = t('Zoom in to see it.');
        break;
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  return { layer, note };
}

/** Finds the page of exactly this dataset. That takes a moment, so the layer does not wait for it. Null leaves the link it has. */
async function describe(l: ServiceLayer): Promise<Metadata | null> {
  if (!isPublicBody(l.owner)) return null;
  // The ready-made backgrounds are not linked to the catalogue.
  const metadata = l.metadata ?? (await loadCatalog().catch(() => [])).find((e) => e.owner === l.owner && e.name === l.name && e.metadata)?.metadata ?? null;
  return (await lookUp({ ...l, metadata }).catch(() => null)) ?? metadata;
}

const provenanceOf = (l: ServiceLayer): Provenance => ({ kind: isPublicBody(l.owner) ? 'official' : 'external', publisher: creditOf(l) });

const COLORS = ['#6fb7c9', '#e6c477', '#93c98a', '#d58fb0', '#a99ad8'];
let color = 0;

/** Loads a WFS layer as features the user can analyze. The layer grows on the map as pages arrive. */
export async function addServiceData(l: ServiceLayer, { area, signal, onProgress, place }: {
  area: Area | null;
  signal: AbortSignal;
  /** Added to the name when only a part of a nationwide layer is loaded. */
  place?: string;
  onProgress?: (count: number, total: number | null, name: string) => void;
}): Promise<{ layer: VectorLayer; note: string }> {
  const name = place ? `${l.title}, ${place}` : layerTitle(l);
  const style = { color: COLORS[color++ % COLORS.length]!, lineWidth: 1.2, fillOpacity: 0.4 };
  let added: VectorLayer | null = null;
  let metadata = metadataOf(l);
  void describe(l).then((m) => {
    if (!m) return;
    metadata = m;
    if (added) patchLayer(added.id, { metadata: m });
  });
  const show = (features: Feature[], partial = true) => {
    const layer = addVector({ type: 'FeatureCollection', features }, { name, origin: 'service', metadata, provenance: { ...provenanceOf(l), partial }, ...(added ? {} : { style }) });
    added = layer;
    return layer;
  };
  const { features, note, partial } = await (l.api ? loadItems : loadWfs)(l, area, {
    signal,
    onPart: (f, total) => {
      if (f.length) show(f);
      onProgress?.(f.length, total, name);
    },
  });
  if (!features.length) throw new NothingHere(t('"{name}" has no objects here.', { name: l.title }));
  return { layer: show(features, !!area || partial), note };
}
