import type { Feature, FeatureCollection, Polygon } from 'geojson';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { crossesItself, emptySelection, outsideOf, reportSteps, selectSteps, type PerimeterRule } from '../../src/geo/perimeter.ts';
import { reportCsv } from '../../src/geo/perimeterCsv.ts';
import { areaOf, lengthOf, perimeterOf } from '../../src/geo/planar.ts';
import { transformer } from '../../src/geo/projection.ts';
import type { Area } from '../../src/geo/tools.ts';
import { addVector, useLayers } from '../../src/store/layers.ts';
import { useMap } from '../../src/store/map.ts';
import { currentPerimeter, keepSelections, layerInPerimeter, selectionOf, usePerimeter } from '../../src/store/perimeter.ts';
import type { DrawnFeature } from '../../src/types.ts';

const lv95 = transformer('EPSG:2056');
/** Coordinates are metres from a point in Bern, so expected sizes are exact. */
const at = (x: number, y: number) => lv95.inverse(2_600_000 + x, 1_200_000 + y);
const box = (x: number, y: number, w: number, h: number, properties = {}): Feature<Polygon> => ({
  type: 'Feature', properties,
  geometry: { type: 'Polygon', coordinates: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h), at(x, y)]] },
});
const fc = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });
const perimeter = box(0, 0, 100, 100) as Area;
const select = (data: FeatureCollection, rule: PerimeterRule = 'cut', area = perimeter) => {
  const out = emptySelection();
  for (const _ of selectSteps(data, area, rule, out)) { /* run to the end */ }
  return out;
};
const report = (data: FeatureCollection, field: string | null = null) => {
  const steps = reportSteps(select(data), areaOf(perimeter), field);
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
};

describe('sizes', () => {
  it('match the Swiss grid', () => {
    expect(areaOf(perimeter)).toBeCloseTo(10_000, 1);
    expect(perimeterOf(perimeter)).toBeCloseTo(400, 2);
    const holed = structuredClone(perimeter) as Feature<Polygon>;
    holed.geometry.coordinates.push(box(10, 10, 20, 20).geometry.coordinates[0]!);
    expect(areaOf(holed)).toBeCloseTo(9600, 1);
  });
  it('match the ellipsoid elsewhere', () => {
    const utm = transformer('EPSG:32633');
    // On the central meridian UTM shrinks lengths by exactly 0.9996.
    const p = (x: number, y: number) => utm.inverse(500_000 + x * 0.9996, 5_800_000 + y * 0.9996);
    const g: Polygon = { type: 'Polygon', coordinates: [[p(0, 0), p(1000, 0), p(1000, 1000), p(0, 1000), p(0, 0)]] };
    expect(Math.abs(areaOf(g) / 1e6 - 1)).toBeLessThan(1e-4);
    expect(lengthOf({ type: 'LineString', coordinates: [p(0, 0), p(1000, 0)] })).toBeCloseTo(1000, 1);
  });
});

describe('selection', () => {
  const data = fc(
    box(10, 10, 20, 20, { id: 'in' }), box(90, 40, 20, 10, { id: 'edge' }), box(100, 0, 50, 50, { id: 'neighbour' }), box(300, 0, 10, 10, { id: 'far' }),
  );
  const ids = (rule: PerimeterRule) => select(data, rule).shown.features.map((f) => f.properties!['id'] as string);
  it('follows the rule at the edge and ignores a neighbour that only shares the edge', () => {
    expect(ids('cut')).toEqual(['in', 'edge']);
    expect(ids('touch')).toEqual(['in', 'edge']);
    expect(ids('inside')).toEqual(['in']);
  });
  it('cuts shapes to size, keeps attributes and leaves the source alone', () => {
    const before = JSON.stringify(data);
    const cut = select(data);
    expect(areaOf(cut.shown.features[1]!.geometry!)).toBeCloseTo(100, 1);
    expect(cut).toMatchObject({ total: 4, changed: true, damaged: 0 });
    const whole = select(data, 'touch');
    expect(whole.changed).toBe(false);
    expect(whole.shown.features[1]).toBe(data.features[1]);
    expect(areaOf(whole.inside[1]!)).toBeCloseTo(100, 1);
    expect(JSON.stringify(data)).toBe(before);
  });
  it('keeps one object that enters twice as one object', () => {
    const line: Feature = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [at(-10, 20), at(110, 20), at(110, 60), at(-10, 60)] } };
    const { shown } = select(fc(line));
    expect(shown.features).toHaveLength(1);
    expect(shown.features[0]!.geometry!.type).toBe('MultiLineString');
    expect(lengthOf(shown.features[0]!.geometry!)).toBeCloseTo(200, 1);
  });
  it('handles points, missing shapes and a perimeter of two areas', () => {
    const point = (x: number, y: number): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: at(x, y) } });
    const two = { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [perimeter.geometry.coordinates, box(200, 0, 50, 50).geometry.coordinates] } } as Area;
    const mixed = fc(point(5, 5), point(150, 5), point(210, 5), { type: 'Feature', properties: {}, geometry: null } as unknown as Feature);
    expect(select(mixed, 'inside', two).shown.features).toHaveLength(2);
    expect((outsideOf(two).geometry as { coordinates: unknown[][] }).coordinates[0]).toHaveLength(3);
  });
  it('notices an outline that crosses itself', () => {
    expect(crossesItself(perimeter as Feature<Polygon>)).toBe(false);
    expect(crossesItself({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[at(0, 0), at(10, 10), at(10, 0), at(0, 10), at(0, 0)]] } })).toBe(true);
  });
});

describe('evaluation', () => {
  const zones = fc(box(0, 0, 50, 100, { zone: 'W2', floors: 2 }), box(50, 0, 100, 100, { zone: 'G', floors: 4 }), box(0, 0, 50, 50, { zone: 'W2', floors: 3 }));
  it('counts overlapping ground once and breaks down by value', () => {
    const r = report(zones, 'zone');
    expect(r.total).toMatchObject({ count: 3 });
    expect(r.total.area).toBeCloseTo(10_000, 0);
    expect(r.total.share).toBeCloseTo(1, 4);
    expect(r.groups.map((g) => [g.value, g.count, Math.round(g.area)])).toEqual(expect.arrayContaining([['W2', 2, 5000], ['G', 1, 5000]]));
  });
  it('summarizes numbers', () => {
    expect(report(zones, 'floors').numbers).toMatchObject({ kind: 'rate', count: 3, missing: 0, sum: null, min: 2, max: 4 });
  });
  it('writes a table that a spreadsheet cannot run', () => {
    const text = reportCsv(10_000, 400, [{ layer: { name: '=1+1', provenance: { kind: 'own' } }, field: 'zone', report: report(zones, 'zone') }]);
    const lines = text.trim().split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[2]).toMatch(/^'=1\+1,/);
    expect(new Set(lines.map((l) => l.split(',').length))).toEqual(new Set([15]));
  });
});

describe('on the map', () => {
  beforeEach(() => {
    useMap.setState({ drawn: [] });
    useLayers.setState({ layers: [], selectedId: null });
    usePerimeter.setState({ only: true, rule: 'cut' });
  });
  const draw = () => useMap.setState({ drawn: [{ ...perimeter, id: 'p', properties: { mode: 'perimeter' } } as DrawnFeature] });
  it('ignores ordinary drawings', () => {
    useMap.setState({ drawn: [{ ...perimeter, properties: { mode: 'polygon' } } as DrawnFeature] });
    expect(currentPerimeter()).toBeNull();
  });
  it('shows only what is inside, without changing the layer, and gives everything back', async () => {
    const layer = addVector(fc(box(10, 10, 20, 20), box(90, 0, 20, 10), box(300, 0, 10, 10)), { name: 'Zonen', origin: 'service', provenance: { kind: 'official' } });
    draw();
    await vi.waitFor(() => expect(selectionOf(layer)).not.toBeNull());
    const shown = layerInPerimeter(layer);
    expect(shown.kind === 'vector' && shown.data.features).toHaveLength(2);
    expect(useLayers.getState().layers[0]).toBe(layer);
    usePerimeter.setState({ only: false });
    expect(layerInPerimeter(layer)).toBe(layer);
    usePerimeter.setState({ only: true });
    useMap.setState({ drawn: [] });
    expect(layerInPerimeter(layer)).toBe(layer);
  });
  it('labels kept layers by whether shapes were cut', async () => {
    const layer = addVector(fc(box(10, 10, 20, 20), box(90, 0, 20, 10)), { name: 'Zonen', origin: 'service', provenance: { kind: 'official' } });
    draw();
    await vi.waitFor(() => expect(selectionOf(layer)).not.toBeNull());
    keepSelections();
    expect(useLayers.getState().layers.map((l) => [l.name, l.visible, l.provenance.kind])).toEqual([['Zonen (Perimeter)', true, 'processed'], ['Zonen', false, 'official']]);
    usePerimeter.setState({ rule: 'touch' });
    useLayers.setState({ layers: [layer] });
    await vi.waitFor(() => expect(selectionOf(layer)).not.toBeNull());
    keepSelections();
    expect(useLayers.getState().layers[0]!.provenance).toEqual({ kind: 'official', partial: true });
  });
});
