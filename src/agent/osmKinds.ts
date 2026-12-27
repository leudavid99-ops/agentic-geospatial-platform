/** The OpenStreetMap data the assistant can load, and the words people use for it. */
export interface OsmKind {
  id: string;
  en: string;
  de: string;
  /** Matches the kind in text that went through fold(). */
  words: RegExp;
  /** Layer in the OpenMapTiles vector tiles. */
  source: string;
  shape: 'point' | 'line' | 'area';
  keep?: (p: Record<string, unknown>) => boolean;
  /** Below this zoom the tiles leave out too much of it. */
  minZoom: number;
  color: string;
}

const oneOf = (key: 'class' | 'subclass', ...values: string[]) => {
  const set = new Set(values);
  return (p: Record<string, unknown>) => set.has(String(p[key]));
};
const poi = (id: string, en: string, de: string, words: RegExp, color: string, keep: OsmKind['keep']): OsmKind =>
  ({ id, en, de, words, color, keep, source: 'poi', shape: 'point', minZoom: 14 });

const ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'busway'];

/** Order matters: the first match wins, so narrow kinds come before broad ones. */
export const OSM_KINDS: OsmKind[] = [
  { id: 'motorways', en: 'Main roads', de: 'Hauptstraßen', words: /\b(autobahn(en)?|hauptstrassen?|motorways?|highways?|main roads?|major roads?)\b/, source: 'transportation', shape: 'line', keep: oneOf('class', 'motorway', 'trunk', 'primary'), minZoom: 9, color: '#f2a65a' },
  { id: 'cycleways', en: 'Cycleways', de: 'Radwege', words: /\b(velowegen?|velorouten?|radwegen?|radweg|fahrradwegen?|cycle ?ways?|cycle paths?|bike (paths?|lanes?))\b/, source: 'transportation', shape: 'line', keep: oneOf('subclass', 'cycleway'), minZoom: 14, color: '#93c98a' },
  { id: 'paths', en: 'Paths', de: 'Wege', words: /\b(fusswegen?|wanderwegen?|wegen?|foot ?paths?|paths?|trails?)\b/, source: 'transportation', shape: 'line', keep: oneOf('class', 'path', 'track'), minZoom: 14, color: '#c9b27c' },
  { id: 'roads', en: 'Roads', de: 'Straßen', words: /\b(strassen?|strassennetz(es)?|roads?|streets?|road network)\b/, source: 'transportation', shape: 'line', keep: oneOf('class', ...ROADS), minZoom: 13, color: '#e6c477' },
  poi('stations', 'Train stations', 'Bahnhöfe', /\b(bahnhof(e|en|s)?|train stations?|railway stations?|stations?)\b/, '#f28b7d', oneOf('subclass', 'station', 'halt')),
  poi('stops', 'Bus and tram stops', 'Haltestellen', /\b(haltestellen?|bushaltestellen?|tramhaltestellen?|(bus|tram|transit) stops?|stops)\b/, '#f2a65a', oneOf('subclass', 'bus_stop', 'tram_stop', 'bus_station')),
  { id: 'railways', en: 'Railways', de: 'Bahnlinien', words: /\b(bahn(en|linien?|strecken?|gleisen?)?|gleisen?|schienen|eisenbahn(en|linien)?|tramlinien?|railways?|rail(road)?s?|train (lines?|tracks?)|tracks)\b/, source: 'transportation', shape: 'line', keep: oneOf('class', 'rail', 'transit'), minZoom: 11, color: '#f28b7d' },
  { id: 'buildings', en: 'Buildings', de: 'Gebäude', words: /\b(gebaude[ns]?|gebaeude[ns]?|hausern?|haeusern?|buildings?|houses|footprints?)\b/, source: 'building', shape: 'area', minZoom: 14, color: '#d8a48f' },
  { id: 'rivers', en: 'Rivers', de: 'Flüsse', words: /\b(flussen?|fluss|bachen?|bach|gewassernetz(es)?|kanalen?|rivers?|streams?|canals?|waterways?)\b/, source: 'waterway', shape: 'line', minZoom: 11, color: '#6fb7c9' },
  { id: 'water', en: 'Water', de: 'Gewässer', words: /\b(gewassern?|gewaessern?|wasserflachen?|wasser|seen|water( bodies)?|lakes?|ponds?)\b/, source: 'water', shape: 'area', minZoom: 9, color: '#4f9fc4' },
  { id: 'forests', en: 'Forest', de: 'Wald', words: /\b(wald(er|ern|es|flachen?)?|waelder[n]?|forests?|woods?|woodlands?)\b/, source: 'landcover', shape: 'area', keep: oneOf('class', 'wood'), minZoom: 9, color: '#6fa468' },
  { id: 'reserves', en: 'Protected areas', de: 'Schutzgebiete', words: /\b(schutzgebieten?|naturschutzgebieten?|nationalparks?|nature reserves?|protected areas?|national parks?)\b/, source: 'park', shape: 'area', minZoom: 9, color: '#5f9f7f' },
  { id: 'parking', en: 'Parking', de: 'Parkplätze', words: /\b(parkplatzen?|parkplatz|parkhausern?|parking( lots?)?|car parks?)\b/, source: 'poi', shape: 'point', keep: oneOf('subclass', 'parking', 'parking_garage'), minZoom: 14, color: '#8fa9d6' },
  { id: 'parks', en: 'Parks', de: 'Parks', words: /\b(parks?|parkanlagen?|grunanlagen?|gruenanlagen?|green spaces?)\b/, source: 'landcover', shape: 'area', keep: oneOf('subclass', 'park', 'garden', 'recreation_ground', 'village_green'), minZoom: 13, color: '#93c98a' },
  { id: 'farmland', en: 'Farmland', de: 'Landwirtschaft', words: /\b(landwirtschaft(sflachen?|lich)?|acker(land|flachen?)?|felder[n]?|farmland|fields|agricultur(e|al))\b/, source: 'landcover', shape: 'area', keep: oneOf('class', 'farmland'), minZoom: 10, color: '#d6c98b' },
  { id: 'industrial', en: 'Industrial and commercial areas', de: 'Industrie und Gewerbe', words: /\b(industrie(gebieten?|zonen?|flachen?)?|gewerbe(gebieten?|zonen?|flachen?)?|industrial( areas?)?|commercial areas?)\b/, source: 'landuse', shape: 'area', keep: oneOf('class', 'industrial', 'commercial'), minZoom: 11, color: '#b99ac9' },
  { id: 'residential', en: 'Residential areas', de: 'Wohngebiete', words: /\b(wohn(gebieten?|zonen?|flachen?)|residential( areas?)?)\b/, source: 'landuse', shape: 'area', keep: oneOf('class', 'residential'), minZoom: 11, color: '#c9a9a0' },
  poi('schools', 'Schools', 'Schulen', /\b(schulen?|schulhausern?|schools?)\b/, '#e79ab9', oneOf('subclass', 'school')),
  poi('kindergartens', 'Kindergartens', 'Kindergärten', /\b(kindergarten|kitas?|krippen?|kindergartens?|nurser(y|ies))\b/, '#f0b7cc', oneOf('subclass', 'kindergarten', 'childcare')),
  poi('hospitals', 'Hospitals', 'Krankenhäuser', /\b(spital(s|er|ern)?|krankenhausern?|krankenhaus|kliniken?|hospitals?|clinics?)\b/, '#f28b7d', oneOf('subclass', 'hospital', 'clinic')),
  poi('pharmacies', 'Pharmacies', 'Apotheken', /\b(apotheken?|pharmac(y|ies))\b/, '#93c98a', oneOf('subclass', 'pharmacy')),
  poi('restaurants', 'Restaurants', 'Restaurants', /\b(restaurants?|gaststatten?|beizen?)\b/, '#f2a65a', oneOf('subclass', 'restaurant', 'fast_food')),
  poi('cafes', 'Cafés', 'Cafés', /\b(cafes?|coffee shops?)\b/, '#c9a27c', oneOf('subclass', 'cafe')),
  poi('bars', 'Bars', 'Bars', /\b(bars?|pubs?|kneipen?)\b/, '#e6c477', oneOf('subclass', 'bar', 'pub', 'biergarten')),
  poi('supermarkets', 'Supermarkets', 'Supermärkte', /\b(supermarkten?|supermarkt|supermaerkten?|supermarkets?|grocer(y|ies))\b/, '#7fc4a8', oneOf('subclass', 'supermarket', 'convenience')),
  poi('hotels', 'Hotels', 'Hotels', /\b(hotels?|unterkunften?|hostels?)\b/, '#8fa9d6', oneOf('class', 'lodging')),
  poi('museums', 'Museums', 'Museen', /\b(museen|museums?)\b/, '#b99ac9', oneOf('subclass', 'museum', 'gallery')),
  poi('playgrounds', 'Playgrounds', 'Spielplätze', /\b(spielplatzen?|spielplatz|spielplaetzen?|playgrounds?)\b/, '#f0d28c', oneOf('subclass', 'playground')),
  poi('charging', 'Charging stations', 'Ladestationen', /\b(ladestationen|ladestation|ladesaulen?|charging (stations?|points?))\b/, '#7fd6c2', oneOf('subclass', 'charging_station')),
  poi('toilets', 'Toilets', 'Toiletten', /\b(toiletten?|wcs?|toilets?)\b/, '#a3b8be', oneOf('subclass', 'toilets')),
  poi('drinking_water', 'Drinking water', 'Trinkbrunnen', /\b(trinkbrunnen|brunnen|trinkwasser|drinking (water|fountains?))\b/, '#6fb7c9', oneOf('subclass', 'drinking_water')),
  { id: 'peaks', en: 'Peaks', de: 'Gipfel', words: /\b(gipfeln?|bergen?|bergspitzen?|peaks?|mountains?|summits?)\b/, source: 'mountain_peak', shape: 'point', keep: oneOf('class', 'peak', 'volcano'), minZoom: 11, color: '#e3ecec' },
  { id: 'places', en: 'Place names', de: 'Orte', words: /\b(ortschaften|ortschaft|orte|ortsnamen|dorfern?|doerfern?|quartieren?|stadtteilen?|villages?|towns?|place names?|settlements|neighbou?rhoods?)\b/, source: 'place', shape: 'point', minZoom: 11, color: '#e6c477' },
];
export const kindById = (id: string) => OSM_KINDS.find((k) => k.id === id);

/** Lower case without accents, so "Gebäude", "GEBAUDE" and "Straßen" compare equal to the word lists. */
export const fold = (text: string) =>
  text.toLowerCase().replaceAll('ß', 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** Every kind named in a text, in the order they appear, with the position of the word. */
export function kindsIn(text: string): { kind: OsmKind; start: number; end: number }[] {
  let rest = fold(text);
  const found: { kind: OsmKind; start: number; end: number }[] = [];
  for (const kind of OSM_KINDS) {
    const m = kind.words.exec(rest);
    if (!m) continue;
    found.push({ kind, start: m.index, end: m.index + m[0].length });
    rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
  }
  return found.sort((a, b) => a.start - b.start);
}
