import { describe, expect, it, vi } from 'vitest';
import { parseCommand } from '../../src/agent/commands.ts';
import { BACKGROUNDS } from '../../src/geoservices/backgrounds.ts';
import { backgroundFor } from '../../src/geoservices/catalog.ts';
import { serviceTypeOf, serviceUrl, epsgOf } from '../../src/geoservices/ows.ts';
import { apiRoot, collectionIn, listCollections, loadItems } from '../../src/geoservices/ogcapi.ts';
import { CANTONS, ownerIn, withoutOwner } from '../../src/geoservices/owners.ts';
import { getMapUrl, mercatorBox } from '../../src/geoservices/tiles.ts';
import { reader } from '../../src/geoservices/wfs.ts';

const call = (text: string) => {
  const r = parseCommand(text);
  return 'calls' in r ? r.calls : r.unclear;
};

describe('requests for geoservices', () => {
  it.each([
    ['Zeige das Orthofoto vom Kanton Zürich', { query: 'Orthofoto', canton: 'Zürich', as: 'background' }],
    ['Hintergrundkarte Kanton Bern', { query: 'Hintergrundkarte', canton: 'Bern', as: 'background' }],
    ['Lade die Nutzungsplanung vom Kanton Schwyz', { query: 'Nutzungsplanung', canton: 'Schwyz', as: 'data' }],
    ['Lade die Haltestellen vom Kanton Zürich als Daten', { query: 'Haltestellen', canton: 'Zürich', as: 'data' }],
    ['Zeige die Gefahrenkarte Kanton Uri', { query: 'Gefahrenkarte', canton: 'Uri', as: 'layer' }],
    ['Lade den Zonenplan vom Kanton St. Gallen', { query: 'Zonenplan', canton: 'St. Gallen', as: 'data' }],
    ['Use the basemap of the canton of Ticino as background', { query: 'basemap', canton: 'Tessin', as: 'background' }],
    ['https://wms.zh.ch/upwms als Hintergrund', { url: 'https://wms.zh.ch/upwms', query: '', as: 'background' }],
  ])('%s', (text, args) => expect(call(text)).toEqual([{ name: 'add_geoservice', args }]));

  it('leaves other requests about cantons alone', () => {
    expect(call('Gebäude im Kanton Zug')).toEqual([{ name: 'load_osm', args: { kind: 'buildings', area: 'Kanton Zug' } }]);
    expect(call('Zeige die Grenze vom Kanton Zürich')).toEqual([{ name: 'load_boundary', args: { place: 'Kanton Zürich' } }]);
    expect(call('Zeige ein Luftbild hier')).toMatchObject([{ name: 'load_satellite' }]);
    expect(call('Zeige Kanton Zürich')).toMatchObject([{ name: 'zoom_to' }]);
  });
});

describe('cantons', () => {
  it('knows 26 of them, by name in several languages and by code', () => {
    expect(CANTONS).toHaveLength(26);
    expect(ownerIn('canton de Vaud')).toBe('KT_VD');
    expect(ownerIn('Kt. ZH')).toBe('KT_ZH');
    expect(ownerIn('Basel-Stadt')).toBe('KT_BS');
    expect(ownerIn('Stadt Zürich')).toBe('CITY_Zuerich');
    expect(withoutOwner('Wald vom Kanton Graubünden')).toBe('Wald');
  });
  it('picks the ready-made background', () => {
    expect(backgroundFor('Orthofoto', 'KT_ZH')?.name).toBe('ortho');
    expect(backgroundFor('Hintergrundkarte grau', 'KT_ZG')?.name).toBe('zg.basisplan-grau');
    expect(backgroundFor('Orthofoto 1995', 'KT_ZH')).toBeNull();
    expect(backgroundFor('Orthofoto', 'KT_BE')).toBeNull();
    for (const b of BACKGROUNDS) expect(b.url).toMatch(/^https:/);
  });
});

describe('service addresses', () => {
  it('keeps parameters of the service and drops those of another request', () => {
    expect(serviceUrl('https://x.ch/ows?ogcserver=a&REQUEST=GetCapabilities&service=WMS', { SERVICE: 'WFS' })).toBe('https://x.ch/ows?ogcserver=a&SERVICE=WFS');
    expect(serviceTypeOf('https://x.ch/ows?SERVICE=WFS&map=wms')).toBe('WFS');
    expect(epsgOf('urn:ogc:def:crs:EPSG::2056')).toBe(2056);
    expect(epsgOf('urn:ogc:def:crs:OGC:1.3:CRS84')).toBe(4326);
  });
  it('asks a WMS for the box of a map tile', () => {
    const [w, s, e, n] = mercatorBox(1, 0, 0);
    expect([w, s, e, n].map(Math.round)).toEqual([-20037508, 0, 0, 20037508]);
    expect(getMapUrl({ type: 'wms', url: 'https://x.ch/wms', layer: 'a', crs: 'EPSG:3857' }, [0, 1, 2, 3], 512, 512)).toContain('BBOX=0%2C1%2C2%2C3');
  });
});

describe('coordinates of a WFS', () => {
  const near = (p: [number, number]) => {
    expect(p[0]).toBeCloseTo(7.4386, 3);
    expect(p[1]).toBeCloseTo(46.9511, 3);
  };
  it('reads LV95, LV03 and degrees in either order', () => {
    const read = reader(2056, true, null);
    near(read(2600000, 1200000));
    near(read(1200000, 2600000));
    near(read(600000, 200000));
    near(read(7.4386, 46.9511));
    near(read(46.9511, 7.4386));
  });
});

describe('OGC API Features', () => {
  it('finds the service in any address below it', () => {
    const root = 'https://api.geo.bs.ch/ogc/v1/wfs3';
    for (const tail of ['', '/', '/collections', '/collections.json', '/collections/ab%20c/items?limit=1']) expect(apiRoot(root + tail)).toBe(root);
    expect(apiRoot('https://x.org/features/collections/a')).toBe('https://x.org/features');
    for (const other of ['https://wfs.geo.bs.ch/', 'https://x.ch/ogc/wms', 'https://x.ch/ows?SERVICE=WFS&ogc=1', 'https://x.ch/wfs/index.html']) expect(apiRoot(other)).toBeNull();
    expect(collectionIn(`${root}/collections/ab%20c/items?limit=1`)).toBe('ab c');
    expect(call(`Lade ${root}/`)).toMatchObject([{ name: 'add_geoservice', args: { as: 'data' } }]);
  });

  it('reads all pages and says what is rounded', async () => {
    const root = 'https://api.example.org/ogc/v1/wfs3';
    const asked: string[] = [];
    const about = { id: 'a b', title: 'Wald', crs: ['http://www.opengis.net/def/crs/OGC/1.3/CRS84'], extent: { spatial: { bbox: [[7.5, 47.5, 7.7, 47.6]] } } };
    const feature = (i: number) => ({ type: 'Feature', bbox: [2611000, 1267000, 2611001, 1267001], id: String(i), properties: { nr: `00${i}`, liste: [1, 2] }, geometry: i === 2 ? null : { type: 'Point', coordinates: [7.5 + i / 1e6, 47.500001] } });
    vi.stubGlobal('fetch', (address: string, init?: RequestInit) => {
      const u = new URL(address);
      // Basel-Stadt answers with an error when GeoJSON is asked for in its lists.
      if (!u.pathname.endsWith('/items')) expect(JSON.stringify(init?.headers ?? {})).not.toContain('geo+json');
      asked.push(u.pathname + u.search);
      const json = (body: object, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
      if (u.pathname.endsWith('/collections')) return json({ collections: [about] });
      if (u.pathname.endsWith('/collections/a%20b')) return json(about);
      if (Number(u.searchParams.get('limit')) > 1000) return json({}, 400);
      const start = Number(u.searchParams.get('offset') ?? 0);
      const more = start + 2 < 5;
      // The server names itself as it is known behind its proxy.
      return json({ features: [0, 1].map((k) => feature(start + k)).slice(0, 5 - start), numberMatched: 5, links: more ? [{ rel: 'next', href: `http://inner:80/wfs3/collections/a b/items?limit=1000&offset=${start + 2}` }] : [] });
    });
    try {
      const [layer] = await listCollections(root);
      expect(layer).toMatchObject({ name: 'a b', title: 'Wald', api: true, bbox: [7.5, 47.5, 7.7, 47.6] });
      const { features, note } = await loadItems(layer!, null, { signal: new AbortController().signal, onPart: () => {} });
      expect(features.map((f) => f.id)).toEqual(['0', '1', '3', '4']);
      expect(features.some((f) => f.bbox)).toBe(false);
      expect(features[1]!.properties).toEqual({ nr: '001', liste: '[1,2]' });
      expect(note).toBe('1 objects without a shape are left out. The service rounds the coordinates to about 10 cm.');
      expect(asked.at(-1)).toBe('/ogc/v1/wfs3/collections/a%20b/items?limit=1000&offset=4');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
