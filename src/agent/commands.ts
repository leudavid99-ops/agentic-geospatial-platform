import { adjectiveIn, ownerIn, ownerName, ownerWordIn, withoutOwner } from '../geoservices/owners.ts';
import { parseHex, parseRgb } from '../geo/color.ts';
import { COLOR_WORDS } from './actions.ts';
import { fold, kindsIn } from './osmKinds.ts';

/** One action to run, with its arguments. */
export interface Call { name: string; args: Record<string, unknown> }

/**
 * Understands common requests in German and English without any AI model. It covers the plain
 * cases only; free-form requests need a model.
 */
const SPLIT = /\s*(?:[;\n]+|\.\s+|,?\s*\b(?:und\s+)?(?:dann|danach|anschliessend|anschließend)\b|,?\s*\b(?:and\s+)?then\b|,)\s*/i;
const FETCH = 'lad|lade|hol|hole|fuge|füge|importiere|importier|offne|öffne|bring|bringe|load|add|get|fetch|import|open';
const LOAD = `${FETCH}|zeig|zeige|stell|stelle|suche|finde|show|display|find`;
const WORK = 'puffer|puffere|buffer|verschneid|verschneide|schneide|ziehe|farb|farbe|färbe|faerbe|losch|losche|lösche|loesche|entfern|entferne|zahl|zahle|zähle|zaehle|zoom|zoome|blende|berechne|miss|intersect|clip|color|colour|remove|delete|count|hide|measure|calculate|subtract|merge|dissolve|exportiere|exportier|export|speichere|speicher|sichere|save|download';
const VERB = new RegExp(`^(?:${LOAD}|${WORK})(?=\\s)`, 'i');
const AND_VERB = new RegExp(`\\s+(?:und|and)\\s+(?=(?:${LOAD}|${WORK})\\s)`, 'i');

const AREA_HERE = /\b(hier|here|(im|in the|aktuellen?|current) (karten)?(ausschnitt|ansicht|(map )?view)|kartenausschnitt|this (view|area))\b/;
const AREA_DRAWN = /\b(gezeichnete[nrms]?|zeichnung|drawn|my (polygon|box|shape)|mein(em|er|e)? (polygon|rechteck|box|flache))\b/;
const AREA_PERIMETER = /\b(projekt|project )?perimeters?\b/;
/** Areas that are not names of places. */
const UNNAMED = new Set(['view', 'drawn', 'perimeter']);
const PLACE = /(?:^|\s)(?:in|im|innerhalb|aus|fur|für|fuer|von|vom|um|bei|beim|nach|zu|zur|zum|auf|near|around|of|for|from|to|at|over|within|uber|über)\s+(?:(?:der|die|das|des|dem|den|von|the|stadt|gemeinde|kanton|city of|town of|region|rund um)\s+)*([^,;.]+?)\s*(?:\b(?:laden|anzeigen|zeigen|holen|bitte|please|hinzufugen|hinzufügen|an|ein|auf (?:der|die) karte|on the map)\b.*)?[.!?]*$/i;

/** These canton names are also cities. "Zürich" alone means the city, "Kanton Zürich" the canton. */
const ALSO_CITY = new Set(['KT_BE', 'KT_FR', 'KT_GE', 'KT_GL', 'KT_LU', 'KT_NE', 'KT_SG', 'KT_SH', 'KT_SO', 'KT_SZ', 'KT_ZG', 'KT_ZH']);
const CANTON_WORD = /\b(kantons?|kt\.?|cantons?)(?=\s|$)/;
const HERE_WORDS = /(?:\b(?:im|in|for|of|von|vom|für)\s+)?(?:\b(?:the|den|dem|der)\s+)?\b(?:(?:aktuellen?|current|sichtbaren?)\s+)?(?:hier|here|(?:karten)?ausschnitt|kartenansicht|ansicht|(?:map )?view|this area)\b/gi;

/** A canton or city from the list of publishers, as the place search should look it up. */
function knownPlace(text: string): string | null {
  const id = ownerIn(text) ?? adjectiveIn(text);
  if (!id || id === 'Geodienste') return null;
  const word = ownerWordIn(text);
  if (id === 'Bund') return /schweiz|switzerland/i.test(text) ? 'Schweiz' : null;
  if (id.startsWith('CITY_') || id === 'FL_LI') return (word ?? ownerName(id)).replace(/^Stadt /, '');
  if (!CANTON_WORD.test(fold(text)) && (ALSO_CITY.has(id) || word === 'Basel')) return word ?? ownerName(id);
  return `Kanton ${ownerName(id)}`;
}

/** "im Kanton Zürich" in "Zonen in Winterthur im Kanton Zürich", and the text without it. */
function cantonPhrase(text: string): { id: string; rest: string } | null {
  const at = CANTON_WORD.exec(text.toLowerCase())?.index;
  if (at === undefined) return null;
  const id = ownerIn(text.slice(at));
  return id?.startsWith('KT_') ? { id, rest: `${text.slice(0, at).replace(CANTON_BEFORE, '')} ${withoutOwner(text.slice(at))}`.replace(/\s+/g, ' ').trim() } : null;
}
const CANTON_BEFORE = /(?:(?:^|\s)(?:im|in|innerhalb|aus|vom|von|des|dem|der|den|ganzen?|gesamten?|für|of|the|for|from|du))+\s*$/i;
const cantonOr = (named: string) => ((known) => (known?.startsWith('Kanton ') ? known : named))(knownPlace(named));

/**
 * The area a request is about, and the request without it. A named place always wins over what
 * the map shows, which only counts when nothing is named.
 */
function locate(clause: string): { place: string | null; rest: string } {
  const text = clause.replace(HERE_WORDS, ' ').replace(/\s+/g, ' ').trim();
  const key = fold(clause);
  if (AREA_PERIMETER.test(key)) return { place: 'perimeter', rest: text.replace(/\s+(?:im|in|in the|innerhalb|within|inside|für|for)\s+(?:\S+\s+){0,2}?\S*perimeter.*$/i, '') };
  if (AREA_DRAWN.test(key)) return { place: 'drawn', rest: text.replace(/\s+(?:im|in|in the|innerhalb)\s.*$/i, '') };
  const canton = cantonPhrase(text);
  if (canton) {
    // "Gebäude in Riehen im Kanton Basel-Stadt" is about Riehen.
    const { rest } = canton;
    const inner = namedPlace(rest);
    const name = ownerName(canton.id);
    return inner ? { place: `${inner}, ${name}`, rest: rest.slice(0, rest.lastIndexOf(inner)).replace(PREPOSITION, '') } : { place: `Kanton ${name}`, rest };
  }
  const named = namedPlace(text);
  if (named) {
    const rest = text.slice(0, text.lastIndexOf(named)).replace(PREPOSITION, '');
    return { place: fold(ownerWordIn(named) ?? '') === fold(named) ? cantonOr(named) : named, rest };
  }
  const known = knownPlace(text);
  if (known) return { place: known, rest: withoutOwner(text) };
  return { place: AREA_HERE.test(key) ? 'view' : null, rest: text };
}
const PREPOSITION = /\s*\b(?:in|im|innerhalb|aus|fur|für|fuer|von|vom|um|bei|beim|nach|zu|zur|zum|auf|near|around|of|for|from|to|at|over|within|uber|über)(?:\s+(?:der|die|das|des|dem|den|the|stadt|gemeinde|kanton|city of|town of|region|rund um|von))*\s*$/i;

function namedPlace(clause: string): string | null {
  const place = placeAfterPreposition(clause);
  if (!place) return null;
  const inner = /^.+\s(?:in|im)\s+(?:(?:der|den|dem|the|stadt|gemeinde)\s+)*(\S.*)$/i.exec(place)?.[1];
  // "Zonen für öffentliche Bauten" names no place.
  const known = inner ?? place;
  return /^\p{Ll}\S*\s/u.test(known) && /\s\p{Lu}/u.test(clause) && !/^(?:am|im|an)\s/.test(known) ? null : known;
}

/** The place named in a clause, in its original spelling, or null. */
export const placeIn = (clause: string) => locate(clause).place;

function placeAfterPreposition(clause: string): string | null {
  const m = PLACE.exec(clause);
  const place = m?.[1]?.trim();
  if (!place || /^(?:(?:karte|map|meter|metern|km|m)(?!\p{L})|\d)/iu.test(place)) return null;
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
  return /^(sie|es|ihn|das|diese|dies|ergebnis|resultat|it|them|that|result|these|this|layer|ebene|letzte.*|last.*)?$/i.test(s) ? '' : AREA_PERIMETER.test(fold(s)) ? 'perimeter' : AREA_DRAWN.test(fold(s)) ? 'drawn' : s;
};
/** The two layers of "A mit B" or "A with B". */
function pair(rest: string, words: string): [string, string] | null {
  const m = new RegExp(`^(.*?)\\s+(?:${words})\\s+(.+)$`, 'i').exec(rest);
  return m ? [ref(m[1]), ref(m[2])] : null;
}

const ENDINGS: [RegExp, string][] = [
  [/\s+(?:herunter|rein|hinein)?(?:laden|holen|importieren|öffnen|hinzufügen|haben|load)$/i, 'Lade'],
  [/\s+(?:anzeigen|zeigen|einblenden|darstellen|sehen|anschauen|ansehen|finden)$/i, 'Zeige'],
  [/\s+(?:löschen|entfernen)$/i, 'Lösche'],
];
const POLITE = /^(?:(?:hallo|hi|hey|danke|merci|thanks|ok|okay|also|bitte|please|jetzt|nun|now)[\s,]+)+/i;
const WISH = /^(?:(?:ich|wir)\s+(?:möchte|möchten|will|wollen|brauche|brauchen|benötige|hätte|hätten|würde|würden)(?:\s+(?:gerne?|bitte|mir|uns))*|(?:kannst|könntest|würdest)\s+du(?:\s+(?:mir|uns|bitte|gerne?))*|(?:können|könnten|würden)\s+sie(?:\s+(?:mir|uns|bitte))*|(?:gib|gebe)\s+mir|(?:i|we)(?:\s+would|'d)?\s+(?:want|need|like)(?:\s+to)?(?:\s+(?:see|have))?|(?:can|could|would)\s+you(?:\s+please)?|give\s+me)\s+/i;

/** Brings the many polite ways to ask into one form: "Könntest du mir X laden?" becomes "Lade X". */
function plain(raw: string): string {
  let text = `${raw.trim()} `.replace(POLITE, '').replace(/[\s.!?]+$/, '');
  if (new RegExp(`^(?:${WORK})\\s`, 'i').test(text) && !(/^blende\s.*\sein$/i.test(text) && ownerIn(text))) return text;
  text = text.replace(/^blende\s(.*)\sein$/i, 'Zeige $1');
  const wish = WISH.test(text);
  text = text.replace(WISH, '').replace(POLITE, '')
    .replace(/[\s,]+(?:bitte|please)$/i, '')
    .replace(/\s+(?:in|auf|zu|zur|onto|on|to|into)\s+(?:(?:der|die|meiner?|the|my)\s+)?(?:karte|map)(?=\s|$)(?!\s+(?:view|extent))/i, ' ').replace(/\s+/g, ' ').trim();
  for (const [ending, verb] of ENDINGS) {
    if (!ending.test(text)) continue;
    text = text.replace(ending, '').replace(/\s+zu$/, '');
    return VERB.test(`${text} `) ? text : `${verb} ${text}`;
  }
  if (VERB.test(text)) return text.replace(/\s+(?:an|dar|hinzu|ein|rein|hinein|herunter)$/i, '');
  return wish ? `Lade ${text}` : text;
}

const FILE_FORMATS: [RegExp, string][] = [
  [/\b(?:geo ?packages?|gpkg)\b/i, 'gpkg'], [/\b(?:file ?gdb|gdb|(?:esri )?(?:file )?geodatabases?|geodatenbank)\b/i, 'gdb'],
  [/\b(?:flat ?geobuf|fgb)\b/i, 'fgb'], [/\b(?:geo ?)?parquet\b/i, 'parquet'], [/\bgeo ?json\b/i, 'geojson'], [/\b(?:shape ?files?|shapes?|shp)\b/i, 'shp'], [/\b(?:csv|excel)\b/i, 'csv'],
];
const SAVE = /^(?:exportiere?|export|speichere?|sichere|save|download)\b|\b(?:exportieren|speichern|herunterladen|download(?:en)?|herunter|export)$/i;

/** "Exportiere die Gebäude als GeoPackage in LV95", "Lade den Wald in Bern als Shapefile herunter" */
function exportCall(raw: string, previous: Call[]): Call[] | null {
  const text = raw.trim().replace(POLITE, '').replace(/[\s.!?]+$/, '').replace(WISH, '').replace(/[\s,]+(?:bitte|please)$/i, '').trim();
  const format = FILE_FORMATS.find(([word]) => word.test(text));
  if (!SAVE.test(text) || /https?:\/\//.test(text) || (!format && !/^\S*export|exportieren$/i.test(text))) return null;
  const degrees = /\b(?:wgs ?84|epsg:?4326|4326)\b/i;
  const swiss = /\b(?:lv ?95|epsg:?2056|2056|ch1903\+?)(?=\W|$)/i;
  const crs = degrees.test(text) ? 'EPSG:4326' : swiss.test(text) ? 'EPSG:2056' : null;
  let rest = text;
  for (const word of [degrees, swiss, ...(format ? [format[0]] : [])]) rest = rest.replace(new RegExp(`\\s*(?:\\b(?:als|as|in|im|ins|to|nach|mit|with)\\s+(?:(?:eine?n?|an?|dem|das|the)\\s+)?)?${word.source}(?:[- ]?(?:datei|file|format))?`, 'i'), ' ');
  rest = rest.replace(/\s*\b(?:auf|on|to) (?:(?:meine[nm]?|den|dem|my|the) )?(?:computer|rechner|mac|pc)\b/i, ' ').trim();
  // Something that is not on the map yet is loaded first.
  const fetched = /^(?:lade?|hole?)\s/i.test(rest) && placeIn(rest.replace(SAVE, '')) ? clause(rest.replace(SAVE, '').trim(), previous) : null;
  const layer = ref(rest.replace(SAVE, '').replace(/^\s*(?:lade?|hole?)\s+/i, '').replace(SAVE, ''));
  return [...(fetched ?? []), { name: 'export_layer', args: { layer: fetched ? '' : layer, format: format?.[1] ?? 'gpkg', ...(crs ? { crs } : {}) } }];
}

const SERVICE_ADDRESS = /wmts|wms|wfs|getcapabilities|ogcapi|\/ogc\/|\/collections(?=\/|\?|$)/i;

function clause(raw: string, previous: Call[]): Call[] | null {
  const saved = exportCall(raw, previous);
  if (saved) return saved;
  const text = plain(raw);
  const key = fold(text);
  if (!key) return [];

  const url = /https?:\/\/\S+/i.exec(text)?.[0]?.replace(/[),.;]+$/, '');
  if (url && SERVICE_ADDRESS.test(url)) {
    const query = subject(text.replace(url, ' '));
    return [{ name: 'add_geoservice', args: { url, query, as: /wfs|ogc|\/collections/i.test(url) && !/wmts?|wms/i.test(url) ? 'data' : BACKDROP.test(key) ? 'background' : 'layer' } }];
  }
  if (url) return [{ name: 'load_url', args: { url } }];

  // A title in quotes is taken as it is.
  const quoted = /["„“”«»]([^"„“”«»]{3,})["„“”«»]/.exec(text);
  if (quoted && !new RegExp(`^(?:${WORK})\\s`, 'i').test(text)) {
    const around = text.replace(quoted[0], ' ');
    return [{ name: 'add_geoservice', args: { ...serviceArgs(around, fold(around)).args, query: quoted[1]!.trim() } }];
  }
  // "… und zeige sie an" asks for what was just loaded.
  const shown = new RegExp(`^(?:${LOAD})\\s+(.+)$`, 'i').exec(text)?.[1];
  if (shown && /^(?:sie|es|ihn|diese|dies|das|it|them|this|these|(?:das|the) (?:ergebnis|resultat|result))$/i.test(shown)) {
    return previous.length ? [] : [{ name: 'style_layer', args: { layer: '', visible: true } }];
  }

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
    const code = /rgba?\([^)]*\)|#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(body);
    const exact = code && (parseHex(code[0]) ?? parseRgb(code[0]));
    if (exact) return [{ name: 'style_layer', args: { layer: ref(body.slice(0, code.index).replace(/\s+(in|auf|to|mit|with)\s*$/i, '')), color: exact } }];
    const color = COLOR_WORDS.find((c) => new RegExp(`\\b${c}\\b`).test(key));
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
  const { place, rest } = locate(text);
  const fetches = new RegExp(`^(?:${FETCH})\\s`, 'i').test(text);
  // "Gemeindegrenzen vom Kanton Bern" are many boundaries, "Gemeindegrenze von Köniz" is one.
  const borders = /\b(gemeinde|bezirks|kreis|quartier|kantons|landes)grenzen\b/.test(key);
  if (!borders && /\b(grenzen?|umriss|(gemeinde|stadt|kantons|landes)grenzen?|boundar(y|ies)|outline|border)\b/.test(key)) {
    return place && !UNNAMED.has(place) ? [{ name: 'load_boundary', args: { place } }] : null;
  }

  const load = loadCalls(text, previous, true);
  if (load) return load;

  const topic = subject(rest);
  const verb = VERB.test(text);
  // Everything else is looked up in the catalogue of official geodata: "Lade die Fruchtfolgeflächen"
  if (topic && (fetches || /^(?:suche|finde|find)\s/i.test(text) || (place && (verb || ownerIn(text)) && !/^(?:zoome?|gehe?|go|fly)\s/i.test(text)))) {
    const { args } = serviceArgs(text, key);
    const list = String(args.query).split(/\s*,\s*/);
    if (list.length === 1) return [{ name: 'add_geoservice', args }];
    delete args.phrase;
    return list.flatMap((x) => x.split(/\s+(?:und|and)\s+/i)).filter(Boolean).map((query) => ({ name: 'add_geoservice', args: { ...args, query: subject(query) } }));
  }

  const go = /^(zoome?|gehe?|flieg|fliege|springe?|zeige?|stelle?|go|fly|zoom|show|display|jump)(?:\s+(?:mir|me|auf|nach|zu|zur|zum|in|to|into|on))*\s+(.+)$/i.exec(text);
  if (go) {
    const target = go[2]!.replace(/[.!?]+$/, '');
    const bare = target.replace(/^(?:die|der|das|den|the|alle)\s+/i, '');
    const mayBeData = /^(?:zeig|stell|show|display)/i.test(go[1]!) && topic;
    return [{ name: 'zoom_to', args: { target: bare, ...(mayBeData ? { or_data: true, article: bare !== target } : {}) } }];
  }
  // One to three words without a verb: "Fruchtfolgeflächen", "Olten"
  if (topic && !verb && /^\p{Lu}[\p{L}-]{2,}(?:\s+(?:[\p{Lu}\d]\S*|der|des|von|für|am|im|of|the|de|la|du)){0,3}$/u.test(text) && !/^(?:hallo|hello|danke|thanks|guten|wer|was|wie|wo|warum|wann|who|what|how|why|where|when|help|hilfe|ja|nein|yes|test)\b/.test(key) && !IMPERATIVE.test(text)) {
    return [{ name: 'zoom_to', args: { target: topic, or_data: true, article: false } }];
  }
  return null;
}
/** "Erkläre mir …" is a request of another kind. */
const IMPERATIVE = /^\S+e\s+(?:mir|uns|die|der|das|den|einen?)\s/i;

const BACKDROP = /\b(hintergrund\w*|background|basemap|grundkarte|basiskarte)\b/;
const PICTURE = /\b(orthofotos?|orthophotos?|luftbild\w*|luftaufnahmen?|aerial (photos?|images?)|swissimage)\b/;
const PLAN = /\b(basisplan|ortsplan|stadtplan|landeskarten?|ubersichtsplan)\b/;

/** What a request for a geoservice is about, without the verb, the canton and the way to show it. */
const subject = (text: string) => strip(withoutOwner(text)
  .replace(new RegExp(`^(?:${LOAD}|nimm|nutze|verwende|setze|use|set)(?:\\s+|$)`, 'i'), '')
  .replace(/\b(?:als|as)\s+(?:(?:eine?n?|an?|the|neue)\s+)?(?:hintergrund\S*|background(?: map)?|basemap|layer|ebene|daten|vektor\S*|data|vectors?|wfs|wms|wmts|geojson)(?=$|[\s.!?])/gi, ' ')
  .replace(/(?:^|\s)(?:den |das |der )?(?:daten(?:satz|sätze)?|dataset|layer|ebene)\s+(?=["„“\p{Lu}])/giu, ' ')
  .replace(/\b(?:wfs|wmts?|wms|geodienste?|geoservices?|hinzu(?:fügen)?|kantonale[nrs]?|cantonal|hier|here|(?:im|aktuellen|in the) (?:karten)?(?:ausschnitt|map view|view))\b/gi, ' ')
  .replace(/\s+/g, ' ').trim()).replace(/(?:^|\s+)(?:im|in|vom|von|des|der|für|of|for|from|a|an|eine?n?|the|der|die|das)$/i, '').trim();

function serviceArgs(text: string, key: string): Call {
  const owner = cantonPhrase(text)?.id ?? ownerIn(text) ?? adjectiveIn(text);
  const picture = PICTURE.test(key) || PLAN.test(key) || BACKDROP.test(key);
  const data = /\b(wfs|als (daten|vektor\w*|geojson)|as (data|vectors?|geojson))\b/.test(key) || (!picture && !/\b(wmts?|wms|als (layer|bild|ebene|karte)|as an? (layer|image|map))\b/.test(key) && (new RegExp(`^(?:${FETCH})\\s`, 'i').test(text) || !VERB.test(text)));
  const as = data ? 'data' : BACKDROP.test(key) || (picture && !/\b(als|as an?) (layer|ebene)\b/.test(key)) ? 'background' : 'layer';
  // "Orthofoto von Zürich" means the city, "vom Kanton Zürich" the canton.
  const { place, rest } = locate(text);
  const area = place && !place.startsWith('Kanton ') && place !== 'Schweiz' && !/swisstopo|hintergrund|background/i.test(place) ? place : null;
  const named = area && !UNNAMED.has(area);
  return { name: 'add_geoservice', args: {
    query: subject(rest) || (picture ? 'Hintergrundkarte' : ''), ...(owner ? { canton: ownerName(owner) } : {}), as, ...(area ? { area } : {}),
    // "Inventar von Denkmälern" names no place, which only shows when the place search finds none.
    ...(named && !owner ? { phrase: subject(text) } : {}),
  } };
}
/** Maps that only a geoservice has. A plain "Luftbild" without a place in Switzerland stays a satellite image. */
function serviceCall(text: string, key: string): Call | null {
  if (/\bals (daten|vektor\w*)|as (data|vectors?)\b/.test(key) && ownerIn(text)) return serviceArgs(text, key);
  const luftbild = /\bluftbild|\baerial/.test(key);
  if (/\b(wfs|wmts?|wms|geodienste?|geoservices?|kantonale[nrs]?|cantonal)\b/.test(key) || PLAN.test(key) || (PICTURE.test(key) && (!luftbild || ownerIn(text)))) return serviceArgs(text, key);
  return BACKDROP.test(key) && ownerIn(text) ? serviceArgs(text, key) : null;
}

const kindsWithPlace = (text: string) => kindsIn(text).length > 0 && placeIn(text) !== null;

/** Words around a kind that do not narrow it down. */
const FILLER = /^(?:alle[nrsm]?|samtliche[nrs]?|gesamte[nrs]?|ganze[nrs]?|vorhandene[nrs]?|bestehende[nrs]?|verfugbare[nrs]?|einzelne[nrs]?|jede[nrs]?|die|der|das|den|dem|des|und|sowie|auch|noch|mir|uns|mal|bitte|von|vom|in|im|aus|zu|openstreetmap|osm|daten|data|layer|ebene|karte|map|all|every|the|and|of|any|me|also|existing|available|please|from|as|als|eine?n?|an?|umrisse?|standorte?|lage)$/;

/** One call per kind of OpenStreetMap data named in the clause, and one per official dataset next to it. */
function loadCalls(text: string, previous: Call[], strict = false): Call[] | null {
  const { rest, ...found } = locate(text);
  let { place } = found;
  if (!kindsIn(rest).length) return null;
  const before = previous.findLast((c) => c.name === 'load_osm' || c.name === 'load_satellite')?.args.area;
  const own = rest.replace(VERB, '').trim();
  const parts = strict ? own.split(/\s*,\s*|\s+(?:und|sowie|and|&)\s+/i).filter((p) => subject(p)) : [own];
  const read = parts.map((part) => {
    const kinds = kindsIn(part);
    const last = Math.max(0, ...kinds.map((k) => k.end));
    const left = [...part.matchAll(/[\p{L}\d-]+/gu)].filter((w) => !kinds.some((k) => w.index >= k.start && w.index < k.end) && !FILLER.test(fold(w[0])));
    return { part, kinds, left, last };
  });
  // "Restaurants Olten": a name right behind the kind is a place.
  const end = read.at(-1)!;
  if (strict && !place && end.kinds.length && end.left.length && end.left.length <= 2 && end.left.every((w) => w.index >= end.last && /^\p{Lu}/u.test(w[0]))) {
    place = end.left.map((w) => w[0]).join(' ');
    end.left = [];
  }
  const area = place ?? before ?? 'view';
  const osm = (kinds: ReturnType<typeof kindsIn>): Call[] => kinds.map(({ kind }) => ({ name: 'load_osm', args: { kind: kind.id, area, ...(place || before ? {} : { implied: true }) } }));
  if (!strict || read.every((r) => r.kinds.length && !r.left.length)) return osm(kindsIn(rest));
  // "Denkmalgeschützte Gebäude" are not all buildings, so the official datasets are searched. The plain kind is offered if that fails.
  const official = (part: string, kinds: ReturnType<typeof kindsIn>): Call => {
    const { args } = serviceArgs(`${VERB.exec(text)?.[0] ?? 'Lade'} ${part}`, fold(text));
    const owner = cantonPhrase(text)?.id ?? ownerIn(text);
    return { name: 'add_geoservice', args: {
      ...args, ...(owner ? { canton: ownerName(owner) } : {}), ...(place && !place.startsWith('Kanton ') ? { area: place } : {}),
      ...(kinds.length ? { osm: kinds[0]!.kind.id, osm_area: area } : {}),
    } };
  };
  if (!read.some((r) => r.kinds.length && !r.left.length)) return [official(own, kindsIn(own))];
  return read.flatMap((r) => (r.kinds.length && !r.left.length ? osm(r.kinds) : [official(r.part, r.kinds)]));
}

const LISTS = new RegExp(`^(?:${LOAD})\\s`, 'i');

/** Splits a request into actions. Returns null, and the clause it could not follow, when unsure. */
export function parseCommand(text: string): { calls: Call[] } | { unclear: string } {
  // Commas and full stops inside URLs, numbers and "St. Gallen" must survive the split.
  const keep: string[] = [];
  const once = text.trim()
    .replace(new RegExp(`(^|\\s)(?:${LOAD})\\s+(?:und|and)\\s+(?=(?:${LOAD})\\s)`, 'gi'), '$1')
    .replace(/\s+(?:laden|holen|importieren)\s+und\s+(?=(?:anzeigen|darstellen|zeigen|einblenden)\b)/gi, ' ');
  const safe = once.replace(/["„“”«»][^"„“”«»]{3,}["„“”«»]|rgba?\([^)]*\)|https?:\/\/\S+|\d+[.,]\d+|\b(?:St|Kt)\.\s+(?=\p{L})/gu, (m) => `\u0001${keep.push(m) - 1}\u0002`);
  const back = (s: string) => s.replace(/\u0001(\d+)\u0002/g, (_, i: string) => keep[Number(i)]!);
  const pieces = safe.split(SPLIT).flatMap((x) => x.split(AND_VERB)).map((x) => back(x).trim()).filter(Boolean);
  // "Gebäude, Straßen und Wald in Bern" is one request with a list in it, so rejoin such pieces.
  const clauses: string[] = [];
  for (const piece of pieces) {
    const last = clauses.at(-1);
    const open = last !== undefined && !VERB.test(piece) && !placeIn(last);
    const both = open && kindsIn(piece).length > 0 && kindsIn(last).length > 0;
    // The place at the end of "Lade Baulinien, Gebäude und Wald in Uri" counts for the whole list.
    const list = open && LISTS.test(last) && /^(?:(?:die|den|das|der|the)\s+)?\p{Lu}/u.test(piece) && plain(piece) !== '';
    if ((both || list) && !new RegExp(`^(?:${WORK})\\s`, 'i').test(last)) clauses[clauses.length - 1] = `${last}, ${piece}`;
    else clauses.push(piece);
  }
  const calls: Call[] = [];
  // "Wald in Riehen und Gebäude in Basel" are two requests, "Wald in Riehen und Basel" is one.
  const single = clauses.flatMap((c) => {
    const [, a, b] = /^(.+?)\s+(?:und|and)\s+(.+)$/i.exec(c) ?? [];
    return a && b && LISTS.test(a) && namedPlace(a) && namedPlace(b) && subject(locate(b).rest) ? [a, `${LISTS.exec(a)![0]}${b.replace(LISTS, '')}`] : [c];
  });
  for (const c of single) {
    const found = clause(c, calls);
    if (!found) return { unclear: c };
    calls.push(...found);
  }
  return calls.length ? { calls } : { unclear: text };
}
