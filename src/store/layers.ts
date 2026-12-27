import { create } from 'zustand';
import {
  assertLonLat, bboxOf, fieldsOf, geometryTypesOf, tableName, toFeatureCollection, unique,
} from '../geo/features.ts';
import { usualProvenance } from '../geo/provenance.ts';
import { CATEGORICAL } from '../geo/ramps.ts';
import type {
  BBox, Layer, RasterLayer, RasterSource, RasterStyle, TileLayer, VectorLayer, VectorStyle, Metadata, Provenance,
} from '../types.ts';

interface LayerState {
  /** Index 0 is drawn on top. */
  layers: Layer[];
  selectedId: string | null;
}
export const useLayers = create<LayerState>(() => ({ layers: [], selectedId: null }));

const set = useLayers.setState;
const get = useLayers.getState;
let colorIndex = 0;

export const allLayers = () => get().layers;
export const vectorLayers = () => get().layers.filter((l): l is VectorLayer => l.kind === 'vector');

/** Finds a layer by id, display name or table name. */
export function findLayer(key: string): Layer | undefined {
  const { layers } = get();
  return (
    layers.find((l) => l.id === key || l.name === key) ??
    layers.find((l) => l.table === key || l.table === tableName(key))
  );
}

function names(name: string, existing: Layer | undefined): { name: string; table: string } {
  if (existing) return { name: existing.name, table: existing.table };
  const { layers } = get();
  const finalName = unique(name.trim() || 'Layer', new Set(layers.map((l) => l.name)), ' ');
  return {
    name: finalName,
    table: unique(tableName(finalName), new Set(layers.map((l) => l.table)), '_'),
  };
}

export const isBackground = (l: Layer | undefined) => l?.kind === 'tiles' && l.background;

function upsert(layer: Layer): void {
  set((s) => {
    const at = s.layers.findIndex((l) => l.id === layer.id);
    if (at < 0) {
      // An image goes above other images but beneath vector layers, which it would hide.
      // The background map lies beneath them all.
      const image = layer.kind === 'vector' ? 0 : isBackground(layer) ? -1 : s.layers.findIndex((l) => l.kind !== 'vector');
      return { layers: s.layers.toSpliced(image < 0 ? s.layers.length : image, 0, layer), selectedId: layer.id };
    }
    return { layers: s.layers.with(at, layer) };
  });
}

/** Adding a layer under a name that exists replaces its data, so re-running a script is tidy. */
export function addVector(
  input: unknown,
  opts: {
    name: string;
    origin: Layer['origin'];
    style?: Partial<VectorStyle>;
    replace?: boolean;
    metadata?: Metadata | null;
    provenance?: Provenance;
  },
): VectorLayer {
  const data = toFeatureCollection(input);
  const bbox = bboxOf(data);
  assertLonLat(bbox);
  const found = opts.replace === false ? undefined : get().layers.find((l) => l.name === opts.name);
  const old = found?.kind === 'vector' ? found : undefined;
  if (found && !old) removeLayer(found.id);
  const fields = fieldsOf(data);
  const style: VectorStyle = {
    color: old?.style.color ?? CATEGORICAL[colorIndex++ % CATEGORICAL.length]!,
    colorBy: null, ramp: 'viridis', radius: 5, lineWidth: 1.5, fillOpacity: 0.35, renderer: 'standard',
    ...old?.style,
    ...opts.style,
  };
  if (style.colorBy && !fields.some((f) => f.name === style.colorBy)) style.colorBy = null;
  const layer: VectorLayer = {
    kind: 'vector',
    id: old?.id ?? crypto.randomUUID(),
    ...names(opts.name, old),
    visible: true,
    opacity: old?.opacity ?? 1,
    bbox,
    origin: opts.origin,
    metadata: opts.metadata ?? null,
    provenance: opts.provenance ?? usualProvenance(opts.origin),
    data,
    version: (old?.version ?? 0) + 1,
    fields,
    geometryTypes: geometryTypesOf(data),
    style,
  };
  upsert(layer);
  return layer;
}

export function addRaster(opts: {
  name: string;
  origin: Layer['origin'];
  source: RasterSource;
  style: RasterStyle;
  bbox: BBox | null;
  metadata?: Metadata | null;
  provenance?: Provenance;
}): RasterLayer {
  const found = get().layers.find((l) => l.name === opts.name);
  const old = found?.kind === 'raster' ? found : undefined;
  if (found && !old) removeLayer(found.id);
  const layer: RasterLayer = {
    kind: 'raster',
    id: old?.id ?? crypto.randomUUID(),
    ...names(opts.name, old),
    visible: true,
    opacity: old?.opacity ?? 1,
    bbox: opts.bbox,
    origin: opts.origin,
    metadata: opts.metadata ?? null,
    provenance: opts.provenance ?? usualProvenance(opts.origin),
    source: opts.source,
    style: opts.style,
    version: (old?.version ?? 0) + 1,
  };
  upsert(layer);
  return layer;
}

/** Adds a map from a WMS or WMTS. A new background takes the place of the old one. */
export function addTiles(opts: Pick<TileLayer, 'name' | 'source' | 'bbox' | 'background' | 'key' | 'attribution' | 'legend' | 'metadata' | 'provenance'>): TileLayer {
  const same = get().layers.find((l) => l.kind === 'tiles' && l.key === opts.key);
  for (const l of get().layers) if (l === same || (opts.background && isBackground(l))) removeLayer(l.id);
  const layer: TileLayer = {
    ...opts, kind: 'tiles', id: crypto.randomUUID(), ...names(opts.name, undefined), visible: true, opacity: 1, origin: 'service', version: 1,
  };
  upsert(layer);
  return layer;
}
export function removeBackground(): void {
  for (const l of get().layers) if (isBackground(l)) removeLayer(l.id);
}

export function patchLayer(id: string, patch: { visible?: boolean; opacity?: number; metadata?: Metadata }): void {
  set((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
}
export function patchVectorStyle(id: string, style: Partial<VectorStyle>): void {
  set((s) => ({
    layers: s.layers.map((l) =>
      l.id === id && l.kind === 'vector' ? { ...l, style: { ...l.style, ...style } } : l,
    ),
  }));
}
export function patchRasterStyle(id: string, style: Partial<RasterStyle>): void {
  set((s) => ({
    layers: s.layers.map((l) =>
      l.id === id && l.kind === 'raster'
        ? { ...l, style: { ...l.style, ...style }, version: l.version + 1 }
        : l,
    ),
  }));
}
export function removeLayer(id: string): void {
  set((s) => ({
    layers: s.layers.filter((l) => l.id !== id),
    selectedId: s.selectedId === id ? null : s.selectedId,
  }));
}
export function moveLayer(id: string, by: -1 | 1): void {
  set((s) => {
    const from = s.layers.findIndex((l) => l.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= s.layers.length || isBackground(s.layers[from]) || isBackground(s.layers[to])) return s;
    const layers = [...s.layers];
    [layers[from], layers[to]] = [layers[to]!, layers[from]!];
    return { layers };
  });
}
export const selectLayer = (id: string | null) => set({ selectedId: id });
