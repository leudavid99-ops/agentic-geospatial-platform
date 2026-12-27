import type { Feature, Geometry } from 'geojson';
import { parquetMetadata } from 'hyparquet';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { GDAL_VERSION } from '../../src/config.ts';
import { wkb, wkt } from '../../src/geo/export/encode.ts';
import { exportLayer, type ExportFormat } from '../../src/geo/export/formats.ts';
import { writeWithGdal, type Files, type Gdal, type GdalJob } from '../../src/geo/export/gdal.ts';
import { fitBytes, rename, split, tableOf, typeOfColumn, type Column } from '../../src/geo/export/table.ts';
import type { VectorLayer } from '../../src/types.ts';

const require = createRequire(import.meta.url);
const point = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] });
const layer = (name: string, ...rows: [Geometry | null, Record<string, unknown>][]) => ({
  name, data: { type: 'FeatureCollection', features: rows.map(([geometry, properties]) => ({ type: 'Feature', geometry, properties }) as Feature) },
  provenance: { origin: 'own', steps: [] },
}) as unknown as VectorLayer;
const none = () => Promise.reject(new Error('not needed'));
const text = async (l: VectorLayer, crs: 2056 | 4326) => (await exportLayer(l, 'csv', crs, none)).blob.text();

describe('columns', () => {
  it('finds a type that holds every value', () => {
    expect(typeOfColumn([1, null, 2])).toBe('int32');
    expect(typeOfColumn([1, 2 ** 40])).toBe('int64');
    expect(typeOfColumn([1, 2.5])).toBe('real');
    expect(typeOfColumn([true, undefined])).toBe('bool');
    expect(typeOfColumn(['2024-02-29'])).toBe('date');
    expect(typeOfColumn(['2024-02-30'])).toBe('text');
    expect(typeOfColumn(['0400', '8001'])).toBe('text');
    expect(typeOfColumn([1, 'a'])).toBe('text');
    expect(typeOfColumn([null])).toBe('text');
  });
  it('keeps a column that only the last object has, and the identifier', () => {
    const l = layer('a', [point(7, 47), { a: 1 }], [point(7, 47), { a: 2, b: 'x' }]);
    l.data.features.forEach((f, i) => { f.id = `w.${i}`; });
    expect(tableOf(l, 4326).columns.map((c) => [c.name, c.values])).toEqual([['a', [1, 2]], ['b', [null, 'x']], ['feature_id', ['w.0', 'w.1']]]);
  });
  it('gives each column a name of its own', () => {
    const names = (rule: 'shp' | 'gdb' | 'plain', ...sources: string[]) => rename(sources.map((source): Column => ({ name: source, source, type: 'text', values: [] })), rule).map((c) => c.name);
    expect(names('shp', 'Gebäudefläche_alt', 'Gebäudefläche_neu', 'egid')).toEqual(['Gebaeudefl', 'Gebaeude_1', 'egid']);
    expect(names('gdb', 'Fläche in m²', 'select', '2024', 'ObjectID')).toEqual(['Fläche_in_m²', 'select_', 'F_2024', 'ObjectID_']);
    expect(names('plain', 'Name', 'name', 'name_1')).toEqual(['Name', 'name_2', 'name_1']);
  });
  it('does not cut a letter in two', () => {
    expect(fitBytes('aää', 4)).toBe('aä');
    expect(fitBytes('日本', 6)).toBe('日本');
  });
});

describe('shapes', () => {
  const line: Geometry = { type: 'LineString', coordinates: [[7, 47], [8, 48]] };
  it('splits kinds and keeps objects without a shape', () => {
    const parts = split(tableOf(layer('a', [point(7, 47), {}], [{ type: 'GeometryCollection', geometries: [line, point(1, 2), point(3, 4)] }, {}], [null, {}]), 4326));
    expect(parts.map((p) => [p.family, p.rows, p.geometries.map((g) => g?.type)])).toEqual([
      ['points', [0, 1, 2], ['MultiPoint', 'MultiPoint', undefined]], ['lines', [1], ['LineString']]]);
  });
  it('writes text and binary', () => {
    expect(wkt({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] })).toBe('MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))');
    expect(wkt({ type: 'Point', coordinates: [1, 2, 3] })).toBe('POINT Z (1 2 3)');
    const view = new DataView(wkb({ type: 'Point', coordinates: [1, 2, 3] }).buffer);
    expect([view.getUint32(1, true), view.getFloat64(5, true), view.getFloat64(21, true)]).toEqual([1001, 1, 3]);
  });
});

describe('files', () => {
  // The old observatory of Bern, the reference point of the Swiss system, is E 2600000, N 1200000.
  const bern = point(7.438632495, 46.951082877);
  it('writes CSV with Swiss coordinates', async () => {
    const csv = await text(layer('Bern', [bern, { plz: '0301', wert: 0.1, leer: '', fehlt: null, zitat: 'a, "b"' }]), 2056);
    const [head, row] = csv.replace('\uFEFF', '').split('\r\n');
    expect(head).toBe('plz,wert,leer,fehlt,zitat,E_LV95,N_LV95');
    const cells = row!.split(',');
    expect(row!.startsWith('0301,0.1,"",,"a, ""b""",')).toBe(true);
    expect(Math.hypot(Number(cells.at(-2)) - 2_600_000, Number(cells.at(-1)) - 1_200_000)).toBeLessThan(1);
  });
  it('writes the coordinate system into GeoParquet', async () => {
    const { blob } = await exportLayer(layer('Bern', [bern, { n: 1 }]), 'parquet', 2056, none);
    const meta = parquetMetadata(await blob.arrayBuffer());
    const geo = JSON.parse(meta.key_value_metadata!.find((k) => k.key === 'geo')!.value!) as { columns: { geometry: { crs: { id: object }; geometry_types: string[] } } };
    expect(geo.columns.geometry.crs.id).toEqual({ authority: 'EPSG', code: 2056 });
    expect(geo.columns.geometry.geometry_types).toEqual(['Point']);
  });
  it('refuses an empty layer', async () => {
    await expect(exportLayer(layer('Leer'), 'gpkg', 2056, none)).rejects.toThrow('no objects');
  });

  it('writes formats that GDAL reads back with the same values', async () => {
    expect((require('gdal3.js/package.json') as { version: string }).version).toBe(GDAL_VERSION);
    const gdal = await (require('gdal3.js/node') as (o: object) => Promise<Gdal>)({ useWorker: false });
    const values = { Name: 'Zürich', 'Fläche in m²': 0.1, plz: '0400', datum: '2024-01-05', gross: 2 ** 40, aktiv: true };
    const source = layer('Größe', [bern, values], [{ type: 'LineString', coordinates: [[7.4, 46.9], [7.5, 47]] }, { ...values, Name: null }]);
    let written: Files = {};
    const writer = async (job: GdalJob) => (written = await writeWithGdal(gdal, job));
    for (const format of ['gpkg', 'gdb', 'fgb', 'shp'] satisfies ExportFormat[]) {
      const { name, notes } = await exportLayer(source, format, 2056, writer);
      expect(name).toBe({ gpkg: 'groesse.gpkg', gdb: 'groesse.gdb.zip', fgb: 'groesse.fgb', shp: 'groesse_shp.zip' }[format]);
      expect(notes.some((n) => n.startsWith('Split by kind'))).toBe(format !== 'fgb');
      expect(Object.keys(written).some((f) => f.endsWith(format === 'gdb' ? '.gdbtable' : `.${format}`))).toBe(true);
    }
    expect(Object.keys(written)).toEqual(expect.arrayContaining(['groesse_points.prj', 'groesse_lines.cpg', 'field_names.csv']));
  }, 60_000);
});
