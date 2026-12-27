import type { Feature, Polygon } from 'geojson';
import { beforeEach, expect, test } from 'vitest';
import { layerByText, totals } from '../../src/agent/actions.ts';
import { parseCommand } from '../../src/agent/commands.ts';
import { clipToTile, Stitcher, tilesFor } from '../../src/agent/osm.ts';
import { callFromText } from '../../src/ai/client.ts';
import { runTool } from '../../src/geo/tools.ts';
import { addVector, useLayers } from '../../src/store/layers.ts';

const plan = (text: string) => {
  const r = parseCommand(text);
  if ('unclear' in r) return `unclear: ${r.unclear}`;
  return r.calls.map((c) => `${c.name}(${Object.entries(c.args).map(([k, v]) => `${k}=${String(v)}`).join(' ')})`);
};

test.each([
  ['Lade alle Gebäude in Bern', ['load_osm(kind=buildings area=Bern)']],
  ['lade mir bitte die Straßen und Gewässer in der Stadt Zürich', ['load_osm(kind=roads area=Zürich)', 'load_osm(kind=water area=Zürich)']],
  ['Gebäude, Straßen und Wald in Bad Ragaz', ['load_osm(kind=buildings area=Bad Ragaz)', 'load_osm(kind=roads area=Bad Ragaz)', 'load_osm(kind=forests area=Bad Ragaz)']],
  ['Lade alle Gebäude im Kartenausschnitt', ['load_osm(kind=buildings area=view)']],
  ['Lade Schulen im gezeichneten Polygon', ['load_osm(kind=schools area=drawn)']],
  ['Lade alle Gebäude im Perimeter', ['load_osm(kind=buildings area=perimeter)']],
  ['Load all buildings in the perimeter', ['load_osm(kind=buildings area=perimeter)']],
  ['Lade Straßen innerhalb des Perimeters', ['load_osm(kind=roads area=perimeter)']],
  ['Lade Schulen und Parks in Zürich', ['load_osm(kind=schools area=Zürich)', 'load_osm(kind=parks area=Zürich)']],
  ['Zeige die Grenze von Bern', ['load_boundary(place=Bern)']],
  ['Lade Flüsse und Gebäude hier, puffere die Flüsse um 100 m und verschneide die Gebäude mit dem Puffer', [
    'load_osm(kind=rivers area=view)', 'load_osm(kind=buildings area=view)', 'buffer(layer=Flüsse distance_m=100)', 'intersect(layer=Gebäude other=Puffer)']],
  ['Lade Restaurants und Bahnhöfe hier, dann zeige Restaurants im Umkreis von 300 m um Bahnhöfe', [
    'load_osm(kind=stations area=view)', 'load_osm(kind=restaurants area=view)', 'select_near(layer=Restaurants other=Bahnhöfe distance_m=300)'].toSorted()],
  ['Lade Gebäude in Köln, dann puffere sie um 1,5 km', ['load_osm(kind=buildings area=Köln)', 'buffer(layer= distance_m=1500)']],
  ['50 m Puffer um die Schulen', ['buffer(layer=Schulen distance_m=50)']],
  ['Wie viele Schulen gibt es hier?', ['load_osm(kind=schools area=view)']],
  ['Wie viele Gebäude gibt es?', ['summarize(layer=Gebäude)']],
  ['Zähle die Schulen pro Quartiere', ['count_in_polygons(layer=Quartiere other=Schulen)']],
  ['Zeige den NDVI für den Kartenausschnitt', ['load_satellite(area=view image=ndvi)']],
  ['Zeige ein Satellitenbild von Hamburg', ['load_satellite(area=Hamburg image=true-color)']],
  ['Färbe die Gebäude nach height_m', ['style_layer(layer=Gebäude color_by=height_m)']],
  ['Färbe die Straßen rot', ['style_layer(layer=Straßen color=rot)']],
  ['Blende die Flüsse aus', ['style_layer(layer=Flüsse visible=false)']],
  ['Lösche alle Layer', ['remove_layer(layer=all)']],
  ['Exportiere die Gebäude als GeoPackage', ['export_layer(layer=Gebäude format=gpkg)']],
  ['Speichere sie als Shapefile in WGS84', ['export_layer(layer= format=shp crs=EPSG:4326)']],
  ['Kannst du mir die Flüsse bitte als FileGDB exportieren?', ['export_layer(layer=Flüsse format=gdb)']],
  ['Lade die Gebäude als CSV herunter', ['export_layer(layer=Gebäude format=csv)']],
  ['Save the buildings as FlatGeobuf in LV95', ['export_layer(layer=buildings format=fgb crs=EPSG:2056)']],
  ['Lade Gebäude in Riehen, puffere sie um 10 m und exportiere das Ergebnis als GeoParquet', ['load_osm(kind=buildings area=Riehen)', 'buffer(layer= distance_m=10)', 'export_layer(layer= format=parquet)']],
  ['Lade alle Gebäude in Riehen als GeoPackage herunter', ['load_osm(kind=buildings area=Riehen)', 'export_layer(layer= format=gpkg)']],
  ['Lösche die Gebäude', ['remove_layer(layer=Gebäude)']],
  ['Schneide die Straßen auf Parks zu', ['clip(layer=Straßen other=Parks)']],
  ['Zoome auf Wien', ['zoom_to(target=Wien)']],
  ['Lade https://example.org/a,b.geojson', ['load_url(url=https://example.org/a,b.geojson)']],
  ['Load all buildings in the map view', ['load_osm(kind=buildings area=view)']],
  ['Load schools and parks in Zurich', ['load_osm(kind=schools area=Zurich)', 'load_osm(kind=parks area=Zurich)']],
  ['Show the boundary of Bern', ['load_boundary(place=Bern)']],
  ['Load rivers and buildings here, buffer the rivers by 100 m and intersect the buildings with the buffer', [
    'load_osm(kind=rivers area=view)', 'load_osm(kind=buildings area=view)', 'buffer(layer=rivers distance_m=100)', 'intersect(layer=buildings other=buffer)']],
  ['How many schools are there here?', ['load_osm(kind=schools area=view)']],
  ['Show NDVI for the map view', ['load_satellite(area=view image=ndvi)']],
  ['Color the buildings by height_m', ['style_layer(layer=buildings color_by=height_m)']],
  ['Hide the rivers', ['style_layer(layer=rivers visible=false)']],
])('understands: %s', (text, expected) => {
  const got = plan(text);
  expect(text.includes('Umkreis') && Array.isArray(got) ? got.toSorted() : got).toEqual(expected);
});

test('says which part it does not understand', () => {
  expect(plan('Erkläre mir die Welt')).toMatch(/^unclear/);
  expect(plan('Lade Gebäude in Bern, dann backe einen Kuchen')).toBe('unclear: backe einen Kuchen');
});

const square = (x: number, y: number, s = 1, properties = {}): Feature<Polygon> => ({
  type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]] },
});
const fc = (...features: Feature[]) => ({ type: 'FeatureCollection' as const, features });

beforeEach(() => useLayers.setState({ layers: [], selectedId: null }));
test('finds the layer a request means', () => {
  addVector(fc(square(0, 0)), { name: 'Gebäude, Bern', origin: 'osm' });
  addVector(fc(square(0, 0)), { name: 'Straßen, Bern, Puffer 50 m', origin: 'tool' });
  expect(layerByText('Gebäuden')?.name).toBe('Gebäude, Bern');
  expect(layerByText('buildings')?.name).toBe('Gebäude, Bern');
  expect(layerByText('Puffer')?.name).toBe('Straßen, Bern, Puffer 50 m');
  expect(layerByText('')?.name).toBe('Straßen, Bern, Puffer 50 m');
  expect(layerByText('Schulen')).toBeUndefined();
});

test('subtract, nearby and count', () => {
  const rest = runTool('difference', fc(square(0, 0, 2)), { other: fc(square(1, 0, 3)) });
  expect(totals(rest).area_m2 / totals(fc(square(0, 0, 1, {}), square(0, 1))).area_m2).toBeCloseTo(1, 3);
  const point = (x: number, y: number): Feature => ({ type: 'Feature', properties: { x }, geometry: { type: 'Point', coordinates: [x, y] } });
  // 0.001 degrees of longitude is about 111 m at the equator.
  const near = runTool('near', fc(point(1.001, 0.5), point(1.002, 0.5), point(0.5, 0.5)), { other: fc(square(0, 0)), distance: 150 });
  expect(near.features.map((f) => f.properties!['x'])).toEqual([1.001, 0.5]);
  const counted = runTool('count', fc(square(0, 0), square(2, 0)), { other: fc(point(0.5, 0.5), point(0.6, 0.5)) });
  expect(counted.features.map((f) => f.properties!['count'])).toEqual([2, 0]);
  const merged = runTool('buffer', fc(point(0, 0), point(0.001, 0), point(1, 1)), { distance: 100, merge: true });
  expect(merged.features).toHaveLength(2);
});

test('clip keeps a hole in the mask', () => {
  const ring = square(0, 0, 10);
  ring.geometry.coordinates.push([[4, 4], [4, 6], [6, 6], [6, 4], [4, 4]]);
  expect(runTool('clip', fc(square(4.5, 4.5, 0.5), square(1, 1)), { other: fc(ring) }).features).toHaveLength(1);
});

test('lines are cut at the tile edge', () => {
  expect(clipToTile([{ x: -10, y: 5 }, { x: 5, y: 5 }, { x: 20, y: 5 }, { x: 20, y: 9 }, { x: 5, y: 9 }], 10)).toEqual([
    [{ x: 0, y: 5 }, { x: 5, y: 5 }, { x: 10, y: 5 }], [{ x: 10, y: 9 }, { x: 5, y: 9 }],
  ]);
  expect(clipToTile([{ x: -5, y: -5 }, { x: -1, y: 20 }], 10)).toEqual([]);
});

test('polygons cut by tiles are joined, touching neighbours are not', () => {
  const s = new Stitcher();
  const box = (w: number, e: number, y: number): Feature<Polygon> => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[w, y], [e, y], [e, y + 0.01], [w, y + 0.01], [w, y]]] } });
  s.add({ z: 14, x: 1, y: 1 }, [box(0, 0.011, 0), box(0.005, 0.011, 0.01)]);
  s.add({ z: 14, x: 2, y: 1 }, [box(0.009, 0.02, 0)]);
  expect(s.features()).toHaveLength(2);
});

test('tiles start in the middle', () => {
  const tiles = tilesFor([8.4, 47.3, 8.6, 47.45], 12);
  expect(tiles.length).toBeGreaterThan(5);
  expect(new Set(tiles.map((x) => `${x.x}/${x.y}`)).size).toBe(tiles.length);
});

test('tool calls written as text are understood', () => {
  expect(callFromText('```json\n{"name":"buffer","arguments":{"layer":"a","distance_m":5}}\n```', ['buffer'])?.function).toEqual({ name: 'buffer', arguments: '{"layer":"a","distance_m":5}' });
  expect(callFromText('{"name":"other"}', ['buffer'])).toBeNull();
});
