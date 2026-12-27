import { ownerIn, ownerName, withoutOwner } from '../geoservices/owners.ts';
import { COLOR_WORDS } from './actions.ts';
import { fold, kindsIn } from './osmKinds.ts';

/** One action to run, with its arguments. */
export interface Call { name: string; args: Record<string, unknown> }

/**
 * Understands common requests in German and English without any AI model. It covers the plain
 * cases only; free-form requests need a model.
 */
const SPLIT = /\s*(?:[;\n]+|\.\s+|,?\s*\b(?:und\s+)?(?:dann|danach|anschliessend|anschließend)\b|,?\s*\b(?:and\s+)?then\b|,)\s*/i;
const LOAD = 'lad|lade|zeig|zeige|hol|hole|suche|finde|load|show|add|get|find|fetch';
const WORK = 'puffer|puffere|buffer|verschneid|verschneide|schneide|ziehe|farb|farbe|färbe|faerbe|losch|losche|lösche|loesche|entfern|entferne|zahl|zahle|zähle|zaehle|zoom|zoome|blende|berechne|miss|intersect|clip|color|colour|remove|delete|count|hide|measure|calculate|subtract|merge|dissolve';
const VERB = new RegExp(`^(?:${LOAD}|${WORK})(?=\\s)`, 'i');
const AND_VERB = new RegExp(`\\s+(?:und|and)\\s+(?=(?:${LOAD}|${WORK})\\s)`, 'i');

const AREA_HERE = /\b(hier|here|(im|in the|aktuellen?|current) (karten)?(ausschnitt|ansicht|(map )?view)|kartenausschnitt|this (view|area))\b/;
const AREA_DRAWN = /\b(gezeichnete[nrms]?|zeichnung|drawn|my (polygon|box|shape)|mein(em|er|e)? (polygon|rechteck|box|flache))\b/;
const PLACE = /(?:^|\s)(?:in|im|fur|für|fuer|von|vom|um|bei|nach|zu|zur|zum|auf|near|around|of|for|to|at|over|uber|über)\s+(?:(?:der|die|das|dem|den|the|stadt|gemeinde|kanton|city of|town of|region|rund um)\s+)*([^,;.]+?)\s*(?:\b(?:laden|anzeigen|zeigen|holen|bitte|please|hinzufugen|hinzufügen|an|ein|auf (?:der|die) karte|on the map)\b.*)?[.!?]*$/i;

/** The place named in a clause, in its original spelling, or null. */
export function placeIn(clause: string): string | null {
  const key = fold(clause);
  if (AREA_DRAWN.test(key)) return 'drawn';
  if (AREA_HERE.test(key)) return 'view';
  const m = PLACE.exec(clause);
  const place = m?.[1]?.trim();
  if (!place || /^(karte|map|meter|metern|km|m|\d)/i.test(place)) return null;
  return place;
}

function distanceIn(clause: string): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*(kilometern?|kilometers?|kilometres?|km|metern?|meters?|metres?|m)\b/i.exec(clause);
  if (!m) return null;
  return Number(m[1]!.replace(',', '.')) * (/^k/i.test(m[2]!) ? 1000 : 1);
}

const strip = (text: string) => text
  .replace(/\d+(?:[.,]\d+)?\s*(?:kilometern?|kilometers?|kilometres?|km|metern?|meters?|metres?|m)\b/gi, ' ')
  .replace(/^[\s,:]+|[\s,.!?:]+$/g, '')
  .replace(/^(?:(?:alle[nrs]?|all|die|der|das|den|dem|the|diese[nrsm]?|these|this|layer|ebene|mir|me|mal|bitte|please)\s+)+/i, '')
  .replace(/\s+(?:um|mit|by|with|von|auf|aus|zu|layer|ebene|ein|ab|zusammen|bitte|please|together)$/i, '')
  .trim();
/** Turns "sie", "it", "the result" into "", which means the newest layer. */
const ref = (text: string | undefined) => {
  const s = strip(text ?? '');
  return /^(sie|es|ihn|das|diese|dies|ergebnis|resultat|it|them|that|result|these|this|layer|ebene|letzte.*|last.*)?$/i.test(s) ? '' : AREA_DRAWN.test(fold(s)) ? 'drawn' : s;
};
/** The two layers of "A mit B" or "A with B". */
function pair(rest: string, words: string): [string, string] | null {
  const m = new RegExp(`^(.*?)\\s+(?:${words})\\s+(.+)$`, 'i').exec(rest);
  return m ? [ref(m[1]), ref(m[2])] : null;
}

function clause(raw: string, previous: Call[]): Call[] | null {
  const text = raw.trim();
  const key = fold(text);
  if (!key) return [];

  const url = /https?:\/\/\S+/i.exec(text)?.[0]?.replace(/[),.;]+$/, '');
  if (url && /wmts|wms|wfs|getcapabilities/i.test(url)) {
    const query = subject(text.replace(url, ' '));
    return [{ name: 'add_geoservice', args: { url, query, as: /wfs/i.test(url) ? 'data' : BACKDROP.test(key) ? 'background' : 'layer' } }];
  }
  if (url) return [{ name: 'load_url', args: { url } }];

  // Removing, hiding, showing
  const remove = /^(?:losche|loesche|losch|entferne|entfern|remove|delete|clear)\b/.exec(key);
  if (remove) {
    const what = ref(text.slice(remove[0].length));
    return [{ name: 'remove_layer', args: { layer: /^(alle?s?|all layers|alle (layer|ebenen)|everything|(die )?karte)$/i.test(what) || /\b(alle|all) (layer|ebenen|layers)\b/.test(key) || /^\S+ (alles?|all|everything)$/.test(key) ? 'all' : what } }];
  }
  const hide = /^(?:blende|hide|verstecke)\b(.*?)(?:\s+(aus|ein))?$/.exec(key);
  if (hide) return [{ name: 'style_layer', args: { layer: ref(text.slice(text.search(/\s/)).replace(/\s+(aus|ein)[.!]?$/i, '')), visible: hide[2] === 'ein' } }];

  // Colors
  if (/^(farbe|farb|faerbe|color|colour|mach|make|style)\b/.test(key)) {
    const by = /\b(?:nach|by)\s+(\S+)\s*(?:ein|please|bitte)?[.!]?$/i.exec(text);
    const body = text.slice(text.search(/\s/));
    if (by) return [{ name: 'style_layer', args: { layer: ref(body.slice(0, body.lastIndexOf(by[0])).replace(/\s+(nach|by)\s*$/i, '')), color_by: by[1] } }];
    const color = COLOR_WORDS.find((c) => new RegExp(`\\b${c}\\b`).test(key)) ?? /#[0-9a-f]{6}/.exec(key)?.[0];
    if (color) {
      const at = [...body.matchAll(/\S+/g)].find((w) => fold(w[0]).includes(color))!.index;
      return [{ name: 'style_layer', args: { layer: ref(body.slice(0, at).replace(/\s+(in|auf|to)\s*$/i, '')), color } }];
    }
    return null;
  }
  if (/\bheat ?map\b/.test(key) && !kindsWithPlace(text)) {
    return [{ name: 'style_layer', args: { layer: ref(text.replace(/\b(zeige?|show|als|as|eine?|a|heat ?map|make|mach|von|of|dar)\b/gi, ' ').replace(/\s+/g, ' ')), renderer: 'heatmap' } }];
  }

  // Buffer: "puffere die Straßen um 50 m", "50 m Puffer um die Schulen", "buffer it by 1 km"
  if (/^(puffere?|buffer)\b/.test(key) || (/\b(puffer|puffern|buffer)\b/.test(key) && distanceIn(text))) {
    const distance = distanceIn(text);
    if (!distance) return null;
    const around = /\b(?:puffer|buffer)\s+(?:von\s+\S+\s*\S*\s+)?(?:um|around|for|fur|für)\s+(.+)$/i.exec(text.replace(/\bvon\s+\d+(?:[.,]\d+)?\s*\w+/i, ''));
    const direct = /^(?:puffere?|buffer)\s+(.+?)(?:\s+(?:um|mit|by|with|to))?\s*\d/i.exec(text);
    return [{ name: 'buffer', args: { layer: ref(direct?.[1] ?? around?.[1]), distance_m: distance } }];
  }

  // Counting: "zähle die Schulen pro Quartier", "wie viele Gebäude", "wie lang sind die Straßen"
  const count = /^(?:zahle?|zaehle|count|miss|measure|berechne die (?:flache|lange) (?:von|der)|wie ?viele?|how many|wie (?:gross|lang) (?:ist|sind)|how (?:big|long|large) (?:is|are)|calculate the (?:area|length) of)\b/.exec(key);
  if (count) {
    // fold() keeps the length of these phrases except for the umlaut spelling, so cut by words.
    const rest = text.split(/\s+/).slice(count[0].split(' ').length).join(' ').replace(/\s*\b(gibt es|sind es|are there|there are|do we have|haben wir)\b.*$/i, '');
    const per = pair(rest, 'pro|je|in jedem|in jeder|per|in each');
    if (per) return [{ name: 'count_in_polygons', args: { layer: per[1], other: per[0] } }];
    const load = placeIn(text) ? loadCalls(text, previous) : null;
    return load?.length === 1 ? load : [{ name: 'summarize', args: { layer: ref(rest) } }];
  }

  // Overlay
  const body = (words: RegExp) => text.replace(words, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(verschneide?n?|verschnitt|intersect|overlay|uberlagere?)\b/.test(key)) {
    const p = pair(body(/\b(verschneide?n?|verschnitt|intersect|overlay|überlagere?)\b/i), 'mit(?:einander)?|und|with|and');
    return p && [{ name: 'intersect', args: { layer: p[0], other: p[1] } }];
  }
  if (/\b(clip|zuschneiden|schneide|cut)\b/.test(key)) {
    const p = pair(body(/\b(clip|zuschneiden|schneide|cut|zu)\b/gi), 'auf|mit|to|with|by|an');
    return p && [{ name: 'clip', args: { layer: p[0], other: p[1] } }];
  }
  if (/\b(ziehe|subtract|subtrahiere)\b/.test(key)) {
    const p = pair(body(/\b(ziehe|subtract|subtrahiere|ab)\b/gi), 'von|from');
    return p && [{ name: 'difference', args: { layer: p[1], other: p[0] } }];
  }
  if (/\b(dissolve|merge|verschmelze|vereinige)\b/.test(key)) {
    return [{ name: 'dissolve', args: { layer: ref(body(/\b(dissolve|merge|verschmelze|vereinige)\b/gi)) } }];
  }

  // "Gebäude im Umkreis von 200 m um Bahnhöfe", "buildings within 200 m of stations"
  const distance = distanceIn(text);
  if (distance && /\b(umkreis|naher als|weniger als|innerhalb|within|closer than|near|nahe)\b/.test(key)) {
    const m = /^(.*?)\s*\b(?:im umkreis|innerhalb|näher als|naher als|weniger als|within|closer than|near|nahe)\b.*?\d+(?:[.,]\d+)?\s*\w+\s+(?:um|von|an|bei|zu|zum|zur|of|to|from|around|the)\s+(.+)$/i.exec(text);
    if (!m) return null;
    const first = ref(m[1]!.replace(/^(?:zeige?|finde|suche|show|find|select|wähle)\s+(?:mir\s+)?/i, ''));
    return [{ name: 'select_near', args: { layer: first, other: ref(m[2]), distance_m: distance } }];
  }

  const service = serviceCall(text, key);
  if (service) return [service];

  // Imagery
  const imagery = /\b(sentinel|satellit\w*|satellite|landsat|ndvi|ndwi|luftbild\w*|imagery|vegetation(sindex)?)\b/.test(key);
  if (imagery) {
    return [{ name: 'load_satellite', args: {
      area: placeIn(text) ?? 'view',
      image: /\b(ndvi|vegetation\w*)\b/.test(key) ? 'ndvi' : /\b(ndwi|wasserindex)\b/.test(key) ? 'ndwi' : /\b(falschfarben\w*|false.colou?r|infrarot\w*|infrared)\b/.test(key) ? 'false-color' : 'true-color',
      ...(/landsat/.test(key) ? { satellite: 'landsat' } : {}),
    } }];
  }
  if (/\b(grenzen?|umriss|gemeindegrenzen?|stadtgrenzen?|landesgrenzen?|boundar(y|ies)|outline|border)\b/.test(key)) {
    const place = placeIn(text);
    return place && place !== 'view' && place !== 'drawn' ? [{ name: 'load_boundary', args: { place } }] : null;
  }

  const load = loadCalls(text, previous);
  if (load) return load;

  // Anything else from a canton: "Zeige die Gefahrenkarte vom Kanton Uri", "Lade die Nutzungsplanung im Kanton Schwyz"
  if (/\b(kantons?|kt\.?|canton)\s/.test(key) && subject(text)) return [serviceArgs(text, key)];

  const go = /^(?:zoome?|gehe?|flieg|fliege|springe?|zeige?|go|fly|zoom|show|jump)(?:\s+(?:mir|me|auf|nach|zu|zur|zum|in|to|into|on))*\s+(.+)$/i.exec(text);
  if (go) return [{ name: 'zoom_to', args: { target: go[1]!.replace(/[.!?]+$/, '').replace(/^(?:die|der|das|den|the)\s+/i, '') } }];
  return null;
}

const BACKDROP = /\b(hintergrund\w*|background|basemap|grundkarte|basiskarte)\b/;
const PICTURE = /\b(orthofotos?|orthophotos?|luftbild\w*|luftaufnahmen?|aerial (photos?|images?)|swissimage)\b/;
const PLAN = /\b(basisplan|ortsplan|stadtplan|landeskarten?|ubersichtsplan)\b/;

/** What a request for a geoservice is about, without the verb, the canton and the way to show it. */
const subject = (text: string) => strip(withoutOwner(text)
  .replace(new RegExp(`^(?:${LOAD}|nimm|nutze|verwende|setze|use|set)(?:\\s+|$)`, 'i'), '')
  .replace(/\b(?:als|as)\s+(?:(?:eine?n?|an?|the|neue)\s+)?(?:hintergrund\S*|background(?: map)?|basemap|layer|ebene|daten|vektor\S*|data|vectors?|wfs|wms|wmts|geojson)(?=$|[\s.!?])/gi, ' ')
  .replace(/\b(?:wfs|wmts?|wms|geodienste?|geoservices?|hinzu(?:fügen)?|kantonale[nrs]?|cantonal|hier|here|(?:im|aktuellen|in the) (?:karten)?(?:ausschnitt|map view|view))\b/gi, ' ')
  .replace(/\s+/g, ' ').trim()).replace(/(?:^|\s+)(?:im|in|vom|von|des|der|für|of|for|from|a|an|eine?n?|the|der|die|das)$/i, '').trim();

function serviceArgs(text: string, key: string): Call {
  const owner = ownerIn(text);
  const picture = PICTURE.test(key) || PLAN.test(key) || BACKDROP.test(key);
  const data = /\b(wfs|als (daten|vektor\w*|geojson)|as (data|vectors?|geojson))\b/.test(key) || (!picture && !/\b(wmts?|wms|als (layer|bild|ebene|karte)|as an? (layer|image|map))\b/.test(key) && /^(lad|lade|hol|hole|load|get|fetch)\b/.test(key));
  const as = data ? 'data' : BACKDROP.test(key) || (picture && !/\b(als|as an?) (layer|ebene)\b/.test(key)) ? 'background' : 'layer';
  // "Orthofoto von Zürich" means the city, "vom Kanton Zürich" the canton.
  const place = /\b(kanton|kt\.?|canton)/.test(key) && !AREA_HERE.test(key) && !AREA_DRAWN.test(key) ? null : placeIn(text);
  const area = place && !/swisstopo|schweiz|switzerland|hintergrund|background/i.test(place) ? place : null;
  return { name: 'add_geoservice', args: { query: subject(text) || (picture ? 'Hintergrundkarte' : ''), ...(owner ? { canton: ownerName(owner) } : {}), as, ...(area ? { area } : {}) } };
}
/** Maps that only a geoservice has. A plain "Luftbild" without a place in Switzerland stays a satellite image. */
function serviceCall(text: string, key: string): Call | null {
  if (/\bals (daten|vektor\w*)|as (data|vectors?)\b/.test(key) && ownerIn(text)) return serviceArgs(text, key);
  const luftbild = /\bluftbild|\baerial/.test(key);
  if (/\b(wfs|wmts?|wms|geodienste?|geoservices?|kantonale[nrs]?|cantonal)\b/.test(key) || PLAN.test(key) || (PICTURE.test(key) && (!luftbild || ownerIn(text)))) return serviceArgs(text, key);
  return BACKDROP.test(key) && ownerIn(text) ? serviceArgs(text, key) : null;
}

const kindsWithPlace = (text: string) => kindsIn(text).length > 0 && placeIn(text) !== null;

/** One call per kind of OpenStreetMap data named in the clause. */
function loadCalls(text: string, previous: Call[]): Call[] | null {
  const place = placeIn(text);
  // Words inside the place name are not kinds: "Schulen in Bad Wald".
  const end = place && place !== 'view' && place !== 'drawn' ? text.lastIndexOf(place) : text.length;
  const kinds = kindsIn(text.slice(0, end));
  if (!kinds.length) return null;
  const before = previous.findLast((c) => c.name === 'load_osm' || c.name === 'load_satellite')?.args.area;
  return kinds.map(({ kind }) => ({ name: 'load_osm', args: { kind: kind.id, area: place ?? before ?? 'view' } }));
}

/** Splits a request into actions. Returns null, and the clause it could not follow, when unsure. */
export function parseCommand(text: string): { calls: Call[] } | { unclear: string } {
  // Commas and full stops inside URLs, numbers and "St. Gallen" must survive the split.
  const keep: string[] = [];
  const safe = text.trim().replace(/https?:\/\/\S+|\d+[.,]\d+|\b(?:St|Kt)\.\s+(?=\p{L})/gu, (m) => `\u0001${keep.push(m) - 1}\u0002`);
  const back = (s: string) => s.replace(/\u0001(\d+)\u0002/g, (_, i: string) => keep[Number(i)]!);
  const pieces = safe.split(SPLIT).flatMap((x) => x.split(AND_VERB)).map((x) => back(x).trim()).filter(Boolean);
  // "Gebäude, Straßen und Wald in Bern" is one request with a list in it, so rejoin such pieces.
  const clauses: string[] = [];
  for (const piece of pieces) {
    const last = clauses.at(-1);
    const list = last !== undefined && !VERB.test(piece) && kindsIn(piece).length > 0 && kindsIn(last).length > 0 && !placeIn(last);
    if (list) clauses[clauses.length - 1] = `${last}, ${piece}`;
    else clauses.push(piece);
  }
  const calls: Call[] = [];
  for (const c of clauses) {
    const found = clause(c, calls);
    if (!found) return { unclear: c };
    calls.push(...found);
  }
  return calls.length ? { calls } : { unclear: text };
}
