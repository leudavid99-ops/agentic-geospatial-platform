import type { Layer as DeckLayer } from '@deck.gl/core';
import { booleanPointInPolygon } from '@turf/turf';
import type { Geometry, Position } from 'geojson';
import {
  addProtocol, Map as MapLibreMap, NavigationControl, Popup, ScaleControl, setWorkerUrl,
  type GeoJSONSource, type LayerSpecification, type StyleSpecification,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  TerraDraw, TerraDrawLineStringMode, TerraDrawPointMode, TerraDrawPolygonMode,
  TerraDrawRectangleMode, TerraDrawSelectMode,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import { BASEMAPS, DECK_POINT_THRESHOLD } from '../config.ts';
import { featureInfo, serviceTile, TILE } from '../geoservices/tiles.ts';
import { allLayers, findLayer, useLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { imageLimit, isPerimeter, layerInPerimeter, usePerimeter } from '../store/perimeter.ts';
import { errorText, notify } from '../store/workspace.ts';
import type { BBox, DrawMode, DrawnFeature, Layer, PerimeterMode, RasterLayer, VectorLayer } from '../types.ts';
import { clipTile } from './clipTile.ts';
import { isPointLayer } from './features.ts';
import { outsideOf } from './perimeter.ts';
import { hexToRgb, RAMPS } from './ramps.ts';
import { displayRange, openRaster, renderTile, valuesAt } from './raster.ts';
import { colorExpression, colorOf, symbologyOf } from './symbology.ts';

setWorkerUrl(workerUrl);

const PREFIX = 'geoai:';
const DRAW = '#e2679a';
let map: MapLibreMap | null = null;
let draw: TerraDraw | null = null;
let ready = false;
let overlay: { setProps(p: { layers: DeckLayer[] }): void } | null = null;
let overlayLoading = false;
/** What each source on the map currently shows, so unchanged data is never sent again. */
const applied = new Map<string, number>();

export const getMap = () => map;

/* ---------- COG tiles ---------- */

addProtocol('cog', async (params, abort) => {
  // cog://<layer id>/<version>/<z>/<x>/<y>
  const [id, , z, x, y] = params.url.slice('cog://'.length).split('/');
  const layer = allLayers().find((l) => l.id === id);
  if (layer?.kind !== 'raster') throw new Error('Layer was removed');
  const raster = await openRaster(layer.source);
  const range = await rangeOf(layer);
  const tile = [Number(z), Number(x), Number(y)] as const;
  return { data: await clipTile(imageLimit(), ...tile, () => renderTile(raster, layer.style, range, ...tile, abort.signal)) };
});

// ows://<layer id>/<z>/<x>/<y>, for maps from a WMS or WMTS.
addProtocol('ows', async (params, abort) => {
  const [id, z, x, y] = params.url.slice('ows://'.length).split('/');
  const layer = allLayers().find((l) => l.id === id);
  if (layer?.kind !== 'tiles') throw new Error('Layer was removed');
  const tile = [Number(z), Number(x), Number(y)] as const;
  const limit = layer.background ? null : imageLimit();
  return { data: await clipTile(limit, ...tile, () => serviceTile(layer.source, ...tile, abort.signal)) };
});

const ranges = new WeakMap<object, Promise<[number, number]>>();
/** The display range of a raster layer, computed once per style. */
export function rangeOf(layer: RasterLayer): Promise<[number, number]> {
  let r = ranges.get(layer.style);
  if (!r) {
    r = openRaster(layer.source).then((raster) => displayRange(raster, layer.style));
    r.catch(() => ranges.delete(layer.style));
    ranges.set(layer.style, r);
  }
  return r;
}

/* ---------- Layer store → map ---------- */

const usesDeck = (l: VectorLayer) =>
  isPointLayer(l.geometryTypes) &&
  (l.style.renderer !== 'standard' || l.data.features.length > DECK_POINT_THRESHOLD);

/** Colors come from all objects of a layer, also when only those in the perimeter are drawn. */
const symbologyFor = (l: VectorLayer) => symbologyOf((findLayer(l.id) as VectorLayer | undefined) ?? l);

function subLayers(layer: Layer): LayerSpecification[] {
  const source = PREFIX + layer.id;
  const visibility = layer.visible ? ('visible' as const) : ('none' as const);
  const id = (part: string) => `${source}:${part}`;
  if (layer.kind !== 'vector') {
    return [{
      id: id('raster'), type: 'raster', source, layout: { visibility },
      paint: { 'raster-opacity': layer.opacity, 'raster-fade-duration': 120 },
    }];
  }
  if (usesDeck(layer)) return [];
  const color = colorExpression(symbologyFor(layer));
  const has = (t: string) => layer.geometryTypes.some((g) => g.endsWith(t) || g === 'GeometryCollection');
  const out: LayerSpecification[] = [];
  if (has('Polygon')) {
    out.push({
      id: id('fill'), type: 'fill', source, layout: { visibility },
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': color, 'fill-opacity': layer.style.fillOpacity * layer.opacity },
    });
  }
  if (has('Polygon') || has('LineString')) {
    out.push({
      id: id('line'), type: 'line', source,
      layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
      filter: ['!=', ['geometry-type'], 'Point'],
      paint: { 'line-color': color, 'line-width': layer.style.lineWidth, 'line-opacity': layer.opacity },
    });
  }
  if (has('Point')) {
    out.push({
      id: id('circle'), type: 'circle', source, layout: { visibility },
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-color': color, 'circle-radius': layer.style.radius,
        'circle-opacity': layer.opacity * 0.9, 'circle-stroke-opacity': layer.opacity,
        'circle-stroke-color': '#12212a', 'circle-stroke-width': 1,
      },
    });
  }
  return out;
}

function sync(): void {
  const m = map;
  if (!m || !ready) return;
  const layers = useLayers.getState().layers.map(layerInPerimeter);
  const wanted = new Map(layers.map((l) => [PREFIX + l.id, l]));
  const specs = layers.toReversed().flatMap(subLayers);
  const backdrop = syncMask(m);
  if (backdrop) {
    // Above the background map, below the data.
    const base = layers.findLast((l) => l.kind === 'tiles' && l.background);
    specs.splice(base ? subLayers(base).length : 0, 0, backdrop);
  }
  const specIds = new Set(specs.map((s) => s.id));
  for (const id of m.getLayersOrder()) if (id.startsWith(PREFIX) && !specIds.has(id)) m.removeLayer(id);

  for (const [sourceId, layer] of wanted) {
    const deck = layer.kind === 'vector' && usesDeck(layer);
    const existing = deck ? undefined : m.getSource(sourceId);
    if (deck) {
      if (m.getSource(sourceId)) m.removeSource(sourceId);
      applied.delete(sourceId);
    } else if (layer.kind === 'vector') {
      if (!existing) {
        m.addSource(sourceId, { type: 'geojson', data: layer.data as GeoJSON.FeatureCollection, generateId: true });
      } else if (applied.get(sourceId) !== layer.version) {
        void (existing as GeoJSONSource).setData(layer.data as GeoJSON.FeatureCollection);
      }
      applied.set(sourceId, layer.version);
    } else if (!existing || applied.get(sourceId) !== layer.version) {
      for (const s of specs) if ('source' in s && s.source === sourceId && m.getLayer(s.id)) m.removeLayer(s.id);
      if (existing) m.removeSource(sourceId);
      m.addSource(sourceId, {
        type: 'raster', maxzoom: 22,
        ...(layer.kind === 'tiles'
          ? { tileSize: TILE, tiles: [`ows://${layer.id}/{z}/{x}/{y}`], attribution: escapeHtml(layer.attribution) }
          : { tileSize: 256, tiles: [`cog://${layer.id}/${layer.version}/{z}/{x}/{y}`] }),
        ...(layer.bbox ? { bounds: layer.bbox } : {}),
      });
      applied.set(sourceId, layer.version);
    }
  }
  for (const sourceId of Object.keys(m.getStyle().sources)) {
    if (sourceId.startsWith(PREFIX) && !wanted.has(sourceId)) {
      m.removeSource(sourceId);
      applied.delete(sourceId);
    }
  }

  // Everything of ours sits above the basemap and below the drawings.
  const anchor = m.getLayersOrder().find((id) => id.startsWith('td-'));
  for (const spec of specs) {
    if (!m.getLayer(spec.id)) m.addLayer(spec, anchor);
    else {
      for (const [k, v] of Object.entries(spec.paint ?? {})) m.setPaintProperty(spec.id, k as never, v as never);
      m.setLayoutProperty(spec.id, 'visibility', spec.layout?.visibility ?? 'visible');
      m.moveLayer(spec.id, anchor);
    }
  }
  void syncDeck(layers);
}

const MASK = 'perimeter-mask';
let masked: object | null = null;
/** The shade over everything outside the perimeter. */
function syncMask(m: MapLibreMap): LayerSpecification | null {
  const { area, only, around } = usePerimeter.getState();
  if (!area || !only || around === 'show') {
    if (m.getLayer(MASK)) m.removeLayer(MASK);
    return null;
  }
  const source = m.getSource<GeoJSONSource>(MASK);
  if (!source) m.addSource(MASK, { type: 'geojson', data: outsideOf(area) });
  else if (masked !== area) void source.setData(outsideOf(area));
  masked = area;
  return { id: MASK, type: 'fill', source: MASK, paint: { 'fill-color': '#12212a', 'fill-opacity': around === 'hide' ? 1 : 0.62, 'fill-antialias': false } };
}

/** deck.gl draws heatmaps, hexagons and very large point layers. It loads on first use. */
async function syncDeck(layers: Layer[]): Promise<void> {
  const mine = layers.filter((l): l is VectorLayer => l.kind === 'vector' && usesDeck(l));
  if (!overlay) {
    if (mine.length === 0 || overlayLoading || !map) return;
    overlayLoading = true;
    const { MapLibreOverlay } = await import('@deck.gl/maplibre');
    const created = new MapLibreOverlay({ interleaved: false, layers: [] });
    map.addControl(created);
    overlay = created;
    return syncDeck(useLayers.getState().layers.map(layerInPerimeter));
  }
  const [{ ScatterplotLayer }, { HeatmapLayer, HexagonLayer }] = await Promise.all([
    import('@deck.gl/layers'), import('@deck.gl/aggregation-layers'),
  ]);
  type Row = { position: [number, number]; value: unknown };
  const deckLayers = mine.toReversed().map((l) => {
    const field = l.style.colorBy;
    const data: Row[] = l.data.features.flatMap((f): Row[] => {
      const g = f.geometry;
      const value: unknown = field ? f.properties?.[field] : null;
      if (g?.type === 'Point') return [{ position: g.coordinates as [number, number], value }];
      if (g?.type === 'MultiPoint') return g.coordinates.map((c) => ({ position: c as [number, number], value }));
      return [];
    });
    const id = `${PREFIX}${l.id}:${l.version}`;
    const common = { data, visible: l.visible, opacity: l.opacity, getPosition: (d: Row) => d.position };
    const colorRange = RAMPS[l.style.ramp].map(hexToRgb);
    const weight = (d: Row) => (typeof d.value === 'number' ? Math.max(0, d.value) : 1);
    if (l.style.renderer === 'heatmap') {
      return new HeatmapLayer<Row>({
        ...common, id: `${id}:heat`, colorRange, getWeight: weight,
        radiusPixels: l.style.radius * 8, updateTriggers: { getWeight: field },
      });
    }
    if (l.style.renderer === 'hexbin') {
      const lat = l.bbox ? (l.bbox[1] + l.bbox[3]) / 2 : 0;
      const width = l.bbox ? (l.bbox[2] - l.bbox[0]) * 111_320 * Math.cos((lat * Math.PI) / 180) : 1000;
      return new HexagonLayer<Row>({
        ...common, id: `${id}:hex`, colorRange, gpuAggregation: false,
        radius: Math.max(20, width / 60), coverage: 0.92, getColorWeight: weight,
        updateTriggers: { getColorWeight: field },
      });
    }
    const s = symbologyFor(l);
    return new ScatterplotLayer<Row>({
      ...common, id: `${id}:points`, radiusUnits: 'pixels', getRadius: l.style.radius * 0.6,
      getFillColor: (d) => hexToRgb(colorOf(s, d.value)),
      updateTriggers: { getFillColor: JSON.stringify(s), getRadius: l.style.radius },
    });
  });
  overlay.setProps({ layers: deckLayers as unknown as DeckLayer[] });
}

/* ---------- Drawing ---------- */

const EDITABLE = { feature: { draggable: true, coordinates: { midpoints: true, draggable: true, deletable: true } } };

const FLAGS = { polygon: EDITABLE, linestring: EDITABLE, rectangle: EDITABLE, point: { feature: { draggable: true } } };
const PERIMETER_MODES: PerimeterMode[] = ['perimeter', 'perimeter-box'];

function startDrawing(m: MapLibreMap): void {
  const line = { lineStringColor: DRAW, lineStringWidth: 2.5 } as const;
  const area = { fillColor: DRAW, fillOpacity: 0.15, outlineColor: DRAW, outlineWidth: 2.5 } as const;
  // Without a fill, the colors of the data inside stay true.
  const outline = { fillOpacity: 0, outlineWidth: 3 } as const;
  draw = new TerraDraw({
    adapter: new TerraDrawMapLibreGLAdapter({ map: m }),
    modes: [
      new TerraDrawSelectMode({
        // The perimeter is locked until someone edits it, so that clicks inside reach the data.
        flags: FLAGS,
        styles: {
          selectedPolygonColor: DRAW, selectedPolygonOutlineColor: '#f4f8f8', selectedPolygonFillOpacity: 0.22,
          selectedLineStringColor: '#f4f8f8', selectedPointColor: DRAW, selectionPointColor: '#f4f8f8', midPointColor: DRAW,
        },
      }),
      new TerraDrawPointMode({ styles: { pointColor: DRAW, pointWidth: 6, pointOutlineColor: '#f4f8f8', pointOutlineWidth: 1.5 } }),
      new TerraDrawLineStringMode({ styles: { ...line, closingPointColor: '#f4f8f8' } }),
      new TerraDrawPolygonMode({ styles: { ...area, closingPointColor: '#f4f8f8' } }),
      new TerraDrawRectangleMode({ styles: area }),
      new TerraDrawPolygonMode({ modeName: PERIMETER_MODES[0]!, styles: { ...area, ...outline, closingPointColor: '#f4f8f8' } }),
      new TerraDrawRectangleMode({ modeName: PERIMETER_MODES[1]!, styles: { ...area, ...outline } }),
    ],
  });
  draw.start();
  usePerimeter.setState({ editing: false });
  const publish = () => {
    const drawn = draw!.getSnapshot().filter(
      (f) => !f.properties['midPoint'] && !f.properties['selectionPoint'] && !f.properties['currentlyDrawing'] &&
        !f.properties['closingPoint'] && !f.properties['snappingPoint'] && !f.properties['coordinatePoint'],
    ) as unknown as DrawnFeature[];
    const old = useMap.getState().drawn;
    if (JSON.stringify(old) !== JSON.stringify(drawn)) useMap.setState({ drawn });
  };
  draw.on('change', publish);
  draw.on('finish', (_id, context) => {
    publish();
    // Return to the pointer after one shape, but keep a measurement on screen.
    if (context.action === 'draw') setTimeout(() => setDrawMode('select'), 0);
  });
  const keep = useMap.getState().drawn;
  if (keep.length) draw.addFeatures(keep as unknown as Parameters<TerraDraw['addFeatures']>[0]);
  setDrawMode(useMap.getState().drawMode);
}

export function setDrawMode(mode: DrawMode, measuring = false): void {
  draw?.setMode(mode);
  useMap.setState(mode === 'select' ? { drawMode: mode } : { drawMode: mode, measuring });
}
/** Removes the perimeter and leaves other drawings alone. */
export function clearPerimeter(): void {
  const ids = useMap.getState().drawn.filter(isPerimeter).map((f) => f.id!);
  editPerimeter(false);
  draw?.removeFeatures(ids);
  useMap.setState((s) => ({ drawn: s.drawn.filter((f) => !isPerimeter(f)) }));
}
/** Unlocks the perimeter and shows its corners, or locks it again. */
export function editPerimeter(on: boolean): void {
  if (!draw) return;
  setDrawMode('select');
  draw.updateModeOptions<typeof TerraDrawSelectMode>('select', { flags: Object.fromEntries(PERIMETER_MODES.map((k) => [k, on ? EDITABLE : {}])) });
  usePerimeter.setState({ editing: on });
  const id = useMap.getState().drawn.findLast(isPerimeter)?.id;
  if (on && id !== undefined) draw.selectFeature(id);
}
/** Turns polygons that are already drawn into the perimeter. */
export function drawingsToPerimeter(): void {
  const shapes = useMap.getState().drawn.filter((f) => f.geometry.type === 'Polygon' && !isPerimeter(f));
  if (!draw || !shapes.length) return;
  setDrawMode('select');
  draw.removeFeatures(shapes.map((f) => f.id!));
  draw.addFeatures(shapes.map((f) => ({ type: 'Feature', geometry: f.geometry, properties: { mode: PERIMETER_MODES[0] } })) as unknown as Parameters<TerraDraw['addFeatures']>[0]);
}
export function clearDrawings(): void {
  draw?.clear();
  useMap.setState({ drawn: [], measuring: false });
}
/** Adds a shape as if it had been drawn. */
export function addDrawing(geometry: Geometry): void {
  const mode = { Point: 'point', LineString: 'linestring', Polygon: 'polygon' }[geometry.type as 'Point'];
  if (!mode || !draw) return;
  const round = (c: unknown): unknown => (Array.isArray(c) ? c.map(round) : Number((c as number).toFixed(9)));
  draw.addFeatures([{
    type: 'Feature', properties: { mode },
    geometry: { type: geometry.type, coordinates: round((geometry as { coordinates: Position }).coordinates) },
  }] as unknown as Parameters<TerraDraw['addFeatures']>[0]);
}

/* ---------- Camera ---------- */

export function fitBounds(bbox: BBox): void {
  if (!map) return;
  const [w, s, e, n] = bbox;
  if (w === e && s === n) map.flyTo({ center: [w, s], zoom: Math.max(map.getZoom(), 13) });
  else map.fitBounds([[w, Math.max(s, -85)], [e, Math.min(n, 85)]], { padding: 48, duration: 700, maxZoom: 17 });
}
/** Waits until the camera has stopped. */
export const settled = () => new Promise<void>((done) => (map?.isMoving() ? void map.once('moveend', () => done()) : done()));
export const zoomMap = (zoom: number) => void map?.easeTo({ zoom });

export function zoomToLayer(key: string): void {
  const layer = findLayer(key);
  if (!layer) throw new Error(`There is no layer called "${key}".`);
  if (layer.bbox) fitBounds(layer.bbox);
}

/* ---------- Inspector ---------- */

const escapeHtml = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v: unknown) =>
  typeof v === 'number' ? (Number.isInteger(v) ? v.toLocaleString('en') : Number(v.toPrecision(6)).toString())
    : v == null ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v);
const rows = (entries: [string, unknown][]) =>
  `<table>${entries.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(show(v))}</td></tr>`).join('')}</table>`;

function startInspector(m: MapLibreMap): void {
  const tip = new Popup({ closeButton: false, closeOnClick: false, className: 'tip', maxWidth: '280px', offset: 10 });
  const pinned = new Popup({ className: 'inspect', maxWidth: '340px' });
  const hit = (point: { x: number; y: number }) => {
    const layers = m.getLayersOrder().filter((id) => id.startsWith(PREFIX) && !id.endsWith(':raster'));
    if (layers.length === 0) return null;
    const feature = m.queryRenderedFeatures([[point.x - 3, point.y - 3], [point.x + 3, point.y + 3]], { layers })[0];
    if (!feature) return null;
    const layer = allLayers().find((l) => PREFIX + l.id === feature.source);
    return layer ? { layer, properties: Object.entries(feature.properties ?? {}) } : null;
  };
  const limited = (lng: number, lat: number) => {
    const area = imageLimit();
    return !!area && !booleanPointInPolygon([lng, lat], area);
  };
  const covers = ({ bbox: b }: Layer, lng: number, lat: number) => !limited(lng, lat) && (!b || (lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3]));
  let asking: AbortController | undefined;
  let frame = 0;
  m.on('mousemove', (e) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const found = useMap.getState().drawMode === 'select' ? hit(e.point) : null;
      if (useMap.getState().drawMode === 'select') m.getCanvas().style.cursor = found ? 'pointer' : '';
      if (!found) return void tip.remove();
      const more = found.properties.length - 5;
      tip.setLngLat(e.lngLat).setHTML(
        `<b>${escapeHtml(found.layer.name)}</b>${rows(found.properties.slice(0, 5))}${more > 0 ? `<i>${more} more, click to see all</i>` : ''}`,
      ).addTo(m);
    });
  });
  m.on('mouseout', () => tip.remove());
  m.on('click', async (e) => {
    if (useMap.getState().drawMode !== 'select') return;
    const found = hit(e.point);
    tip.remove();
    if (found) {
      pinned.setLngLat(e.lngLat).setHTML(`<b>${escapeHtml(found.layer.name)}</b>${rows(found.properties)}`).addTo(m);
      return;
    }
    const { lng, lat } = e.lngLat;
    const image = allLayers().find((l) => l.kind !== 'vector' && l.visible && covers(l, lng, lat) && (l.kind === 'raster' || (!l.background && l.source.type === 'wms')));
    if (!image) return void pinned.remove();
    asking?.abort();
    if (image.kind === 'tiles') {
      const { signal } = (asking = new AbortController());
      const entries = await featureInfo(image, lng, lat, m.getZoom(), signal).catch(() => []);
      if (signal.aborted) return;
      if (entries.length) pinned.setLngLat(e.lngLat).setHTML(`<b>${escapeHtml(image.name)}</b>${rows(entries)}`).addTo(m);
      else pinned.remove();
      return;
    }
    const raster = image as RasterLayer;
    try {
      const values = (await valuesAt(await openRaster(raster.source), raster.style, lng, lat)).filter((v) => v !== null);
      if (values.length === 0) return void pinned.remove();
      const entries: [string, unknown][] = values.map((v) => [`Band ${v.band}`, v.value]);
      if (raster.style.mode === 'normalized-difference' && values.length === 2) {
        const [a, b] = [values[0]!.value, values[1]!.value];
        entries.push(['(a − b) / (a + b)', (a - b) / (a + b)]);
      }
      pinned.setLngLat(e.lngLat).setHTML(`<b>${escapeHtml(raster.name)}</b>${rows(entries)}`).addTo(m);
    } catch (error) {
      notify(errorText(error), 'error');
    }
  });
}

/** Gives the neutral dark basemap the colours of the app, so land and water are easy to tell apart. */
function tint(m: MapLibreMap): void {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const low = [15, 29, 37];
  const high = [150, 174, 182];
  const recolor = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(recolor);
    if (typeof value !== 'string' || !/^(#|rgb|hsl)/.test(value)) return value;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, , , a] = ctx.getImageData(0, 0, 1, 1).data;
    const t = Math.min(1, r! / 115);
    const mixed = low.map((c, i) => Math.round(c + (high[i]! - c) * t));
    return `rgba(${mixed.join(',')},${(a! / 255).toFixed(2)})`;
  };
  for (const layer of m.getStyle().layers) {
    if (layer.id === 'water') {
      m.setPaintProperty(layer.id, 'fill-color', '#1d4152');
      continue;
    }
    for (const [name, value] of Object.entries(layer.paint ?? {})) {
      if (name.endsWith('-color')) m.setPaintProperty(layer.id, name as never, recolor(value) as never);
    }
  }
}

/* ---------- Lifecycle ---------- */

export function createMap(container: HTMLElement): () => void {
  const { view, basemap } = useMap.getState();
  const styleOf = (id: string) => BASEMAPS.find((b) => b.id === id)!.style as string | StyleSpecification;
  let m: MapLibreMap;
  try {
    m = new MapLibreMap({
      container, style: styleOf(basemap), center: view.center, zoom: view.zoom,
      attributionControl: { compact: true }, canvasContextAttributes: { preserveDrawingBuffer: true },
      maxPitch: 70,
    });
  } catch {
    container.textContent = 'The map needs WebGL2. Turn on hardware acceleration in your browser settings, then reload.';
    container.classList.add('map-failed');
    return () => {};
  }
  map = m;
  m.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
  m.addControl(new ScaleControl({ maxWidth: 110 }), 'bottom-left');

  const publishView = () => {
    const b = m.getBounds();
    const c = m.getCenter();
    useMap.setState({
      bbox: [
        Math.max(-180, b.getWest()), Math.max(-90, b.getSouth()),
        Math.min(180, b.getEast()), Math.min(90, b.getNorth()),
      ],
      view: { center: [c.lng, c.lat], zoom: m.getZoom() },
    });
  };
  m.on('moveend', publishView);
  publishView();

  const styled = () => {
    if (useMap.getState().basemap === 'dark') tint(m);
    ready = true;
    applied.clear();
    draw?.stop();
    startDrawing(m);
    sync();
  };
  m.on('style.load', styled);
  startInspector(m);

  let lastError = '';
  m.on('error', (e) => {
    const text = errorText(e.error);
    if (/abort|Layer was removed/i.test(text) || text === lastError) return;
    lastError = text;
    const sourceId = (e as { sourceId?: string }).sourceId;
    if (sourceId?.startsWith(PREFIX)) notify(text, 'error');
    else console.warn('Map:', text);
    if (!ready && useMap.getState().basemap !== 'none') {
      notify('The basemap did not load, so the map is using a plain background.', 'error');
      useMap.setState({ basemap: 'none' });
    }
  });

  const stopLayers = useLayers.subscribe((s, p) => s.layers !== p.layers && sync());
  const stopPerimeter = usePerimeter.subscribe((s, p) => {
    if (s.area !== p.area || s.settled !== p.settled || s.only !== p.only || s.around !== p.around || s.selections !== p.selections) sync();
  });
  const stopMap = useMap.subscribe((s, p) => {
    if (s.basemap === p.basemap) return;
    ready = false;
    draw?.stop();
    draw = null;
    m.setStyle(styleOf(s.basemap), { diff: false });
  });
  const resize = new ResizeObserver(() => m.resize());
  resize.observe(container);
  return () => {
    stopLayers();
    stopPerimeter();
    stopMap();
    resize.disconnect();
    if (draw?.enabled) draw.stop();
    draw = null;
    overlay = null;
    overlayLoading = false;
    ready = false;
    applied.clear();
    m.remove();
    map = null;
  };
}
