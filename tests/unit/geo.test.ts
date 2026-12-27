import type { FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import { assertLonLat, bboxOf, fieldsOf, tableName, toFeatureCollection, unique } from '../../src/geo/features.ts';
import { latToY, lonToX, resolveCrs, transformer, xToLon, yToLat } from '../../src/geo/projection.ts';
import { colorize, displayRange, openRaster, readRegion, valuesAt } from '../../src/geo/raster.ts';
import { rasterStyle } from '../../src/geo/rasterStyle.ts';
import { measure, runTool } from '../../src/geo/tools.ts';
import { compose, DATASETS, reflectance, type StacItem } from '../../src/stac/stac.ts';

const square = (x: number, y: number, size: number, properties = {}): FeatureCollection['features'][0] => ({
  type: 'Feature', properties,
  geometry: { type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] },
});
const fc = (...features: FeatureCollection['features']): FeatureCollection => ({ type: 'FeatureCollection', features });

describe('features', () => {
  it('accepts any GeoJSON shape', () => {
    expect(toFeatureCollection({ type: 'Point', coordinates: [1, 2] }).features).toHaveLength(1);
    expect(toFeatureCollection([square(0, 0, 1), square(1, 1, 1)]).features).toHaveLength(2);
    expect(() => toFeatureCollection({ a: 1 })).toThrow('not GeoJSON');
  });
  it('finds bounds and rejects projected coordinates', () => {
    expect(bboxOf(fc(square(1, 2, 3)))).toEqual([1, 2, 4, 5]);
    expect(() => assertLonLat([455000, 5240000, 475000, 5255000])).toThrow('EPSG:4326');
  });
  it('infers field types past nulls', () => {
    expect(fieldsOf(fc(square(0, 0, 1, { a: null, b: 1 }), square(0, 0, 1, { a: 'x', b: 'y' })))).toEqual([
      { name: 'a', type: 'string' }, { name: 'b', type: 'mixed' },
    ]);
  });
  it('makes unique SQL names', () => {
    expect(tableName('Zürich – 2024 (final)')).toBe('zurich_2024_final');
    expect(tableName('2024')).toBe('t_2024');
    expect(unique('a', new Set(['a', 'a_2']), '_')).toBe('a_3');
  });
});

describe('projection', () => {
  it('round-trips web mercator and UTM', () => {
    expect(xToLon(lonToX(8.5))).toBeCloseTo(8.5, 9);
    expect(yToLat(latToY(47.3))).toBeCloseTo(47.3, 9);
    const [x, y] = transformer('EPSG:32632').forward(9, 0);
    expect([Math.round(x), Math.round(y)]).toEqual([500000, 0]);
    expect(() => resolveCrs('EPSG:27700')).toThrow('proj4 string');
  });
});

describe('raster', () => {
  const array = {
    width: 4, height: 2, bounds: [0, 0, 4, 2] as [number, number, number, number], crs: 'EPSG:4326',
    bands: [Float32Array.of(0, 1, 2, 3, 4, 5, 6, NaN), Float32Array.of(1, 1, 1, 1, 1, 1, 1, 1)],
  };
  it('reads values with north up', async () => {
    const raster = await openRaster({ type: 'array', array });
    const style = rasterStyle(2, { ramp: 'gray' }, { bands: [1] });
    expect((await valuesAt(raster, style, 2.5, 1.5))[0]?.value).toBe(2);
    expect((await valuesAt(raster, style, 0.5, 0.5))[0]?.value).toBe(4);
    expect(await valuesAt(raster, style, 9, 9)).toEqual([null]);
  });
  it('crops a region and keeps its position', async () => {
    const raster = await openRaster({ type: 'array', array });
    const r = await readRegion(raster, [1], [1, 0, 3, 1], 100);
    expect([...r.bands[0]!]).toEqual([5, 6]);
    expect(r.bounds).toEqual([1, 0, 3, 1]);
    await expect(readRegion(raster, [1], [50, 50, 60, 60], 100)).rejects.toThrow('does not overlap');
    await expect(readRegion(raster, [3], null, 100)).rejects.toThrow('Band 3 does not exist');
  });
  it('colours normalized differences and leaves gaps transparent', async () => {
    const style = rasterStyle(2, { mode: 'normalized-difference', ramp: 'gray' }, { bands: [1, 2] });
    const rgba = colorize([Float32Array.of(3, NaN, 0), Float32Array.of(1, 1, 0)], style, [0, 1]);
    expect([...rgba.slice(0, 4)]).toEqual([128, 128, 128, 255]);
    expect([rgba[7], rgba[11]]).toEqual([0, 0]);
    expect(await displayRange(await openRaster({ type: 'array', array }), { ...style, range: [-1, 1] })).toEqual([-1, 1]);
  });
  it('rejects unusable band choices', () => {
    expect(() => rasterStyle(4, {}, { bands: [1, 2] })).toThrow('one band');
    expect(() => rasterStyle(4, { mode: 'normalized-difference' }, { bands: [1] })).toThrow('exactly two');
  });
});

describe('tools', () => {
  it('dissolves by field', () => {
    const out = runTool('dissolve', fc(square(0, 0, 1, { k: 'a' }), square(1, 0, 1, { k: 'a' }), square(5, 5, 1, { k: 'b' })), { field: 'k' });
    expect(out.features.map((f) => f.properties)).toEqual([{ k: 'a', feature_count: 2 }, { k: 'b', feature_count: 1 }]);
  });
  it('clips lines, points and polygons', () => {
    const line = { type: 'Feature' as const, properties: { id: 1 }, geometry: { type: 'LineString' as const, coordinates: [[-1, 0.5], [2, 0.5]] } };
    const point = { type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: [9, 9] } };
    const out = runTool('clip', fc(line, point, square(0.5, 0.5, 2)), { other: fc(square(0, 0, 1)) });
    expect(out.features).toHaveLength(2);
    const [w, , e] = bboxOf({ ...out, features: [out.features[0]!] })!;
    expect([w, e].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 1]);
  });
  it('joins attributes when intersecting', () => {
    const out = runTool('intersect', fc(square(0, 0, 2, { a: 1 })), { other: fc(square(1, 1, 2, { b: 2 }), square(9, 9, 1)) });
    expect(out.features.map((f) => f.properties)).toEqual([{ a: 1, b: 2 }]);
  });
  it('measures on the globe', () => {
    expect(measure({ type: 'LineString', coordinates: [[0, 0], [1, 0]] })).toBe('111.32 km');
  });
});

describe('stac', () => {
  const item = (collection: string, properties: object, assets: StacItem['assets'] = {}) =>
    ({ id: 'x', collection, bbox: [0, 0, 1, 1], geometry: { type: 'Point', coordinates: [0, 0] }, properties, assets }) as unknown as StacItem;
  it('applies the 2022 Sentinel-2 offset only when it is still in the data', () => {
    expect(reflectance(item('sentinel-2-l2a', { 's2:processing_baseline': '05.11' }), 'red').offset).toBe(-0.1);
    expect(reflectance(item('sentinel-2-l2a', { 's2:processing_baseline': '05.11', 'earthsearch:boa_offset_applied': true }), 'red').offset).toBe(0);
    expect(reflectance(item('sentinel-2-l2a', { 's2:processing_baseline': '03.01' }), 'red').offset).toBe(0);
  });
  it('signs Planetary Computer scenes and uses Landsat scaling', () => {
    const band = { href: 'https://landsateuwest.blob.core.windows.net/a.TIF', 'raster:bands': [{ scale: 2.75e-5, offset: -0.2, nodata: 0 }] };
    const c = compose(item('landsat-c2-l2', {}, { red: band, nir08: band }), DATASETS.find((d) => d.id === 'landsat-pc')!, 'ndvi');
    expect(c.source.sign).toBe('planetary-computer');
    expect(c.style).toMatchObject({ scale: 2.75e-5, offset: -0.2, nodata: 0, mode: 'normalized-difference' });
  });
});
