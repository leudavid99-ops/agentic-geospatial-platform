import { describe, expect, it } from 'vitest';
import { parseCommand } from '../../src/agent/commands.ts';
import { BACKGROUNDS } from '../../src/geoservices/backgrounds.ts';
import { backgroundFor } from '../../src/geoservices/catalog.ts';
import { serviceTypeOf, serviceUrl, epsgOf } from '../../src/geoservices/ows.ts';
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
