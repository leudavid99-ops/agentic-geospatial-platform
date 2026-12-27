import { describe, expect, it, test } from 'vitest';
import { parseCommand } from '../../src/agent/commands.ts';
import { distance, fit } from '../../src/geoservices/catalog.ts';
import { detailsOf, likeness, pickRecord, type CatalogRecord } from '../../src/geoservices/geocat.ts';
import { publishedMetadata, metadataOf } from '../../src/geoservices/metadata.ts';
import { hexOf, parseHex, parseRgb } from '../../src/geo/color.ts';
import { badgeOf, beginRun, derivedFrom, endRun, markAi, selectedFrom, usualProvenance } from '../../src/geo/provenance.ts';
import { symbologyOf } from '../../src/geo/symbology.ts';
import type { Layer, Provenance, VectorLayer } from '../../src/types.ts';

const plan = (text: string) => {
  const r = parseCommand(text);
  return 'calls' in r ? r.calls.map(({ name, args }) => [name, args]) : r.unclear;
};

describe('a named place is the area, not the map view', () => {
  it.each([
    'Lade und zeige alle Gebäude im Kanton Basel-Stadt', 'Lade alle Gebäude im Kanton Basel-Stadt in die Karte',
    'Zeige alle Gebäude im Kanton Basel-Stadt auf der Karte an', 'Lade alle Gebäude vom Kanton Basel-Stadt und zeige sie an',
    'Alle Gebäude Kanton Basel-Stadt', 'Lade alle Gebäude des Kantons Basel-Stadt', 'Gebäude Basel-Stadt laden',
    'Lade Gebäude innerhalb des Kantons Basel-Stadt', 'Lade alle Gebäude aus dem Kanton Basel-Stadt', 'Lade die Basler Gebäude',
    'Lade hier alle Gebäude vom Kanton Basel-Stadt', 'Könntest du mir bitte alle Gebäude im Kanton Basel-Stadt laden?',
    'Show all buildings in the canton of Basel-Stadt on the map',
  ])('%s', (text) => expect(plan(text)).toEqual([['load_osm', { kind: 'buildings', area: 'Kanton Basel-Stadt' }]]));
  it('tells the city from the canton, and finds smaller places', () => {
    expect(plan('Lade Gebäude Zürich')).toEqual([['load_osm', { kind: 'buildings', area: 'Zürich' }]]);
    expect(plan('Lade alle Gebäude im ganzen Kanton Zürich')).toEqual([['load_osm', { kind: 'buildings', area: 'Kanton Zürich' }]]);
    expect(plan('Lade alle Gebäude in Riehen im Kanton Basel-Stadt')).toEqual([['load_osm', { kind: 'buildings', area: 'Riehen, Basel-Stadt' }]]);
    expect(plan('Restaurants Olten')).toEqual([['load_osm', { kind: 'restaurants', area: 'Olten' }]]);
    expect(plan('Lade Gebäude in München')).toEqual([['load_osm', { kind: 'buildings', area: 'München' }]]);
    expect(plan('Lade Gebäude im aktuellen Kartenausschnitt')).toEqual([['load_osm', { kind: 'buildings', area: 'view' }]]);
  });
});

describe('official datasets', () => {
  it.each([
    ['Lade die Fruchtfolgeflächen in die Karte.', { query: 'Fruchtfolgeflächen', as: 'data' }],
    ['Lade alle FFF vom Kanton Basel-Stadt.', { query: 'FFF', canton: 'Basel-Stadt', as: 'data' }],
    ['FFF BS', { query: 'FFF', canton: 'Basel-Stadt', as: 'data' }],
    ['Ich möchte die Fruchtfolgeflächen im Kanton Zug sehen', { query: 'Fruchtfolgeflächen', canton: 'Zug', as: 'layer' }],
    ['Lade Zonen für öffentliche Bauten im Kanton Bern', { query: 'Zonen für öffentliche Bauten', canton: 'Bern', as: 'data' }],
    ['Lade die Gemeindegrenzen vom Kanton Bern', { query: 'Gemeindegrenzen', canton: 'Bern', as: 'data' }],
    ['Lade "Lärmbelastung Strasse, Tag" vom Kanton Bern', { query: 'Lärmbelastung Strasse, Tag', canton: 'Bern', as: 'data' }],
    ['Lade alle FFF in Winterthur im Kanton Zürich', { query: 'FFF', canton: 'Zürich', area: 'Winterthur, Zürich', as: 'data' }],
    ['Lade Parzellen in Muttenz', { query: 'Parzellen', area: 'Muttenz', phrase: 'Parzellen in Muttenz', as: 'data' }],
  ])('%s', (text, args) => expect(plan(text)).toEqual([['add_geoservice', args]]));
  it('does not pass off all buildings as the protected ones', () => {
    expect(plan('Lade denkmalgeschützte Gebäude im Kanton Basel-Stadt')).toMatchObject([['add_geoservice', { query: 'denkmalgeschützte Gebäude', osm: 'buildings' }]]);
  });
  it('reads lists of both kinds', () => {
    expect(plan('Lade Gebäude, Fruchtfolgeflächen und Wald in Basel-Stadt')).toMatchObject([['load_osm', { kind: 'buildings' }], ['add_geoservice', { query: 'Fruchtfolgeflächen', canton: 'Basel-Stadt' }], ['load_osm', { kind: 'forests' }]]);
  });
  it('matches whole words, not letters inside them', () => {
    expect(fit('schifffahrt', 'fff')).toBe(0);
    expect(fit('fruchtfolgeflachen', 'fruchtfolgeflache')).toBe(1);
    expect(distance('fruchtfolgeflachn', 'fruchtfolgeflachen')).toBe(1);
  });
});

test('metadata links', () => {
  expect(publishedMetadata('http://www.geocat.ch/geonetwork/srv/ger/csw?service=CSW&request=GetRecordById&id=3d30-6b')?.url).toBe('https://www.geocat.ch/datahub/dataset/3d30-6b');
  expect(publishedMetadata('https://wfs.geodienste.ch/x', '', 'https://geodienste.ch/db/gefahrenkarten_v1_3_0/deu')?.url).toBe('https://www.geodienste.ch/services/gefahrenkarten/info');
  expect(publishedMetadata('https://wmts.geo.admin.ch/EPSG/3857/1.0.0/WMTSCapabilities.xml')).toBeNull();
  expect(publishedMetadata('https://metadata.geoportal.ch')).toBeNull();
  const layer = { service: 'WMS', url: 'https://x.ch', name: 'a', title: 'Wald & Weide', owner: 'KT_BS', bbox: null, legend: null } as const;
  expect(metadataOf(layer)).toMatchObject({ kind: 'search', url: expect.stringContaining('any=Wald%20%26%20Weide') as string });
  expect(metadataOf({ ...layer, owner: 'example.org' })).toBeNull();
});

describe('the entry of a dataset in the national catalogue', () => {
  const layer = (owner: string, title: string, name: string, url = 'https://x.ch') => ({ service: 'WMS', url, name, title, owner, bbox: null, legend: null }) as const;
  const entry = (uuid: string, title: string, more: Partial<CatalogRecord> = {}, url = '', name = ''): CatalogRecord =>
    ({ uuid, resourceTitleObject: { default: title }, link: [{ urlObject: { default: url }, nameObject: { default: name } }], ...more });
  // As geocat.ch lists them.
  const forest = 'https://api.geo.bs.ch/stac/v1/download/STWG/latest/shp';
  const whole = entry('49a6d4ed-5c37-4ac7-98f8-ee498eec197b', 'Statische Waldgrenzen', { groupOwner: '24' }, forest);
  const part = { groupOwner: '24', parentUuid: whole.uuid };
  const records = [entry('changing', 'Statische Waldgrenze: laufende Änderung', part, forest), whole, entry('760f928a-e394-4397-aa59-ba71dcce9b49', 'Statische Waldgrenze', part, forest)];
  it('finds the layer and the detailed page of its canton', () => {
    const found = pickRecord(layer('KT_BS', 'Statische Waldgrenzen - Statische Waldgrenze', 'ch.bs.statische_waldgrenzen_stwg.statische_waldgrenze'), records)!;
    expect(found.uuid).toBe('760f928a-e394-4397-aa59-ba71dcce9b49');
    expect(detailsOf(found)).toBe('https://api.geo.bs.ch/geometa/v1/metadata_details/dataset/published/html/49a6d4ed-5c37-4ac7-98f8-ee498eec197b');
    expect(detailsOf(whole)).toBe(detailsOf(found));
  });
  it('takes the whole dataset for a layer without an entry of its own', () => {
    expect(pickRecord(layer('KT_BS', 'Beschriftung', 'ch.bs.statische_waldgrenzen_stwg.beschriftung'), records)).toBe(whole);
  });
  it('trusts layer names over titles, and guesses nothing', () => {
    const vaud = entry('a', 'Forêts protectrices', {}, 'https://viageo.ch/catalogue/donnee/9952#orderAction', 'vd.foret_avalanche');
    expect(pickRecord(layer('KT_VD', 'vd.foret_avalanche', 'vd.foret_avalanche'), [entry('b', 'Avalanche'), vaud])).toBe(vaud);
    expect(detailsOf(vaud)).toBe('https://viageo.ch/catalogue/donnee/9952');
    expect(pickRecord(layer('KT_BL', 'Wald', 'wald'), [entry('c', 'Waldstrassen')])).toBeNull();
    expect(detailsOf(entry('d', 'Wald'))).toContain('geocat.ch/geonetwork/srv/ger/catalog.search#/metadata/d');
  });
  it('tells years apart', () => {
    expect(likeness('Orthofoto 2022', 'Orthofoto 2023')).toBe(0);
    expect(likeness('Waldgebiete Kt SG', 'Waldgebiete')).toBe(1);
    expect(likeness('Fruchtfolgeflächen (2.2)', 'Fruchtfolgeflächen')).toBe(1);
  });
});

test('colors by hex code and by RGB', () => {
  expect([parseHex('#ABC'), parseHex('e2679a'), parseHex('#12'), parseRgb('rgb(200, 30, 30)'), parseRgb('rgb(300,0,0)')]).toEqual(['#aabbcc', '#e2679a', null, '#c81e1e', null]);
  expect(hexOf('#FFF')).toBe('#ffffff');
  expect(plan('Färbe die Gebäude in rgb(200, 30, 30)')).toEqual([['style_layer', { layer: 'Gebäude', color: '#c81e1e' }]]);
  expect(plan('Färbe die Gebäude #12ab34')).toEqual([['style_layer', { layer: 'Gebäude', color: '#12ab34' }]]);
  const layer = { data: { features: ['a', 'a', 'b'].map((k) => ({ properties: { k } })) }, style: { colorBy: 'k', color: '#000000', ramp: 'viridis', colors: { b: '#010203' } } } as unknown as VectorLayer;
  expect(symbologyOf(layer)).toMatchObject({ entries: [{ label: 'a' }, { label: 'b', color: '#010203' }] });
});

describe('origin of a layer', () => {
  const layer = (name: string, provenance: Provenance) => ({ name, table: name.toLowerCase(), provenance }) as Layer;
  const official = layer('Zonen', { kind: 'official', publisher: 'Kanton Uri' });
  it('stays official only while the objects are unchanged', () => {
    expect(badgeOf(selectedFrom(official))).toBe('Official, unchanged, selection');
    expect(derivedFrom([official])).toEqual({ kind: 'processed', from: [{ name: 'Zonen', kind: 'official' }] });
  });
  it('remembers AI in everything made from it', () => {
    beginRun('python', 'import geoai_map\nload_layer("Zonen")', false, [official]);
    expect(usualProvenance('python')).toEqual({ kind: 'processed', code: 'python', from: [{ name: 'Zonen', kind: 'official' }] });
    markAi();
    const found = usualProvenance('python');
    expect(found).toMatchObject({ kind: 'ai', ai: 'model' });
    endRun();
    expect(derivedFrom([official, layer('Dächer', found)])).toMatchObject({ kind: 'ai', ai: 'input' });
    beginRun('python', 'from sklearn.cluster import DBSCAN', false, []);
    expect(usualProvenance('python').ai).toBe('model');
    beginRun('sql', 'SELECT * FROM zonen', true, [official]);
    expect(usualProvenance('sql')).toMatchObject({ ai: 'code', from: [{ name: 'Zonen' }] });
    endRun();
    expect(usualProvenance('file').kind).toBe('own');
  });
});
