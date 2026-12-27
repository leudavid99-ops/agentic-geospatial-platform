import * as turf from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { create } from 'zustand';
import { Pace } from '../geo/pace.ts';
import { crossesItself, emptySelection, selectSteps, type PerimeterRule, type Selection } from '../geo/perimeter.ts';
import { areaOf } from '../geo/planar.ts';
import { derivedFrom, selectedFrom } from '../geo/provenance.ts';
import { areas, unionAll, type Area } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import type { BBox, DrawnFeature, Layer, VectorLayer } from '../types.ts';
import { addVector, isBackground, patchLayer, useLayers, vectorLayers } from './layers.ts';
import { useMap } from './map.ts';
import { errorText, notify } from './workspace.ts';

/** The perimeter of a project, and what lies inside it. Layers themselves are never changed by it. */
interface Entry {
  /** The layer data, perimeter and rule this selection was made from. */
  version: number;
  area: Area;
  rule: PerimeterRule;
  selection: Selection;
  /** Unique per selection, so the map knows when to redraw. */
  revision: number;
}
interface PerimeterState {
  /** Follows the drawing at once. */
  area: Area | null;
  /** Follows a moment after the last change. Selections and image tiles use this one. */
  settled: { area: Area; revision: number } | null;
  /** True when an outline crosses itself. Then there is no area. */
  crossed: boolean;
  /** Show layers only inside. */
  only: boolean;
  rule: PerimeterRule;
  /** True while the corners can be moved. */
  editing: boolean;
  /** How the map looks around the perimeter. */
  around: 'dim' | 'hide' | 'show';
  selections: Record<string, Entry>;
  busy: { layer: string; done: number; total: number } | null;
}
export const usePerimeter = create<PerimeterState>(() => ({
  area: null, settled: null, crossed: false, only: true, rule: 'cut', editing: false, around: 'dim', selections: {}, busy: null,
}));
const set = usePerimeter.setState;
const get = usePerimeter.getState;

export const isPerimeter = (f: DrawnFeature) => f.properties.mode === 'perimeter' || f.properties.mode === 'perimeter-box';
export const currentPerimeter = () => get().area;
let revision = 1;

/* ---------- Drawing → area ---------- */

const SETTLE_MS = 200;
let timer: ReturnType<typeof setTimeout> | undefined;
let known = '';
useMap.subscribe(({ drawn }, before) => {
  if (drawn === before.drawn) return;
  const shapes = drawn.filter(isPerimeter);
  const key = JSON.stringify(shapes.map((f) => f.geometry));
  if (key === known) return;
  known = key;
  const crossed = shapes.some((f) => crossesItself(f as Feature<Polygon>));
  const area = crossed ? null : unionAll(areas({ type: 'FeatureCollection', features: structuredClone(shapes) as Feature[] }));
  set({ area, crossed });
  clearTimeout(timer);
  const settle = () => {
    set({ settled: area && { area, revision: ++revision }, ...(area ? {} : { selections: {} }) });
    void select();
  };
  if (area && get().settled) timer = setTimeout(settle, SETTLE_MS);
  else settle();
});
useLayers.subscribe((s, p) => s.layers !== p.layers && void select());
usePerimeter.subscribe((s, p) => s.rule !== p.rule && void select());

/* ---------- Area → selections ---------- */

const isCurrent = (l: VectorLayer) => {
  const [e, { settled, rule }] = [get().selections[l.id], get()];
  return !!e && e.version === l.version && e.area === settled?.area && e.rule === rule;
};
export const selectionOf = (l: VectorLayer): Selection | null => (isCurrent(l) ? get().selections[l.id]!.selection : null);

let working = false;
/** Brings the selections of all visible layers up to date, one layer after another. */
async function select(): Promise<void> {
  if (working) return;
  working = true;
  try {
    for (;;) {
      const { settled, rule } = get();
      const layer = settled && vectorLayers().find((l) => l.visible && !isCurrent(l));
      if (!layer) break;
      const { area } = settled;
      const selection = emptySelection();
      const pace = new Pace();
      const total = layer.data.features.length;
      let done = 0;
      let outdated = false;
      for (const _ of selectSteps(layer.data, area, rule, selection)) {
        done++;
        pace.redraw(() => set({ busy: { layer: layer.name, done, total } }));
        await pace.breathe();
        // A layer that is still loading is finished anyway, so that it grows on the map.
        outdated = get().settled?.area !== area || get().rule !== rule;
        if (outdated) break;
      }
      if (!outdated) set((s) => ({ selections: { ...s.selections, [layer.id]: { version: layer.version, area, rule, selection, revision: ++revision } } }));
    }
  } catch (e) {
    notify(errorText(e), 'error');
  } finally {
    working = false;
    const ids = new Set(useLayers.getState().layers.map((l) => l.id));
    const { selections } = get();
    const kept = Object.entries(selections).filter(([id]) => ids.has(id));
    set({ busy: null, ...(kept.length < Object.keys(selections).length ? { selections: Object.fromEntries(kept) } : {}) });
  }
}

/* ---------- For the map ---------- */

const NOTHING = emptySelection().shown;
/**
 * A layer as the map should draw it. Negative versions mark data that comes from a selection.
 * The background map stays whole, because it is there for orientation.
 */
export function layerInPerimeter(l: Layer): Layer {
  const { only, settled, selections } = get();
  if (!only || !settled || isBackground(l)) return l;
  if (l.kind === 'vector') {
    const entry = selections[l.id];
    return { ...l, data: entry?.selection.shown ?? NOTHING, version: entry ? -entry.revision : -1 };
  }
  const p = turf.bbox(settled.area) as BBox;
  const b = l.bbox ?? p;
  const bbox: BBox = [Math.max(p[0], b[0]), Math.max(p[1], b[1]), Math.min(p[2], b[2]), Math.min(p[3], b[3])];
  const outside = bbox[0] >= bbox[2] || bbox[1] >= bbox[3];
  // The pixels change with the layer's own version as well as with the perimeter.
  return { ...l, version: -(settled.revision * 10_000 + l.version), ...(outside ? { visible: false } : { bbox }) } as Layer;
}
/** The area that images are cut to, or null when they are shown whole. */
export const imageLimit = () => (get().only ? (get().settled?.area ?? null) : null);

/* ---------- Results as layers ---------- */

const OUTLINE = '#e2679a';
export function addPerimeterLayer(): VectorLayer {
  const { area, crossed } = get();
  if (crossed) throw new Error(t('The outline of the perimeter crosses itself. Move a corner so that it no longer does.'));
  if (!area) throw new Error(t('There is no perimeter yet. Draw one under Tools first.'));
  return addVector({ ...area, properties: { name: t('Perimeter'), area_m2: Math.round(areaOf(area)) } }, {
    name: t('Perimeter'), origin: 'tool', provenance: { kind: 'own' }, style: { color: OUTLINE, fillOpacity: 0, lineWidth: 2.5 },
  });
}

/** Adds what is selected as layers of their own and hides the originals. Returns the new names. */
export function keepSelections(): string[] {
  const names: string[] = [];
  const suffix = ` (${t('Perimeter')})`;
  for (const l of vectorLayers()) {
    const selection = l.visible && !l.name.endsWith(suffix) ? selectionOf(l) : null;
    if (!selection?.shown.features.length) continue;
    const added = addVector(structuredClone(selection.shown), {
      name: l.name + suffix, origin: 'tool', style: l.style, metadata: l.metadata ?? null,
      provenance: selection.changed ? derivedFrom([l]) : selectedFrom(l),
    });
    patchLayer(l.id, { visible: false });
    names.push(added.name);
  }
  return names;
}
