import { fold } from '../agent/osmKinds.ts';
import { t } from '../i18n.ts';
import type { BBox } from '../types.ts';

/** Publishers in the catalogue. The first name is shown; all of them are understood in the chat. */
const OWNERS: [id: string, ...names: string[]][] = [
  ['KT_AG', 'Aargau'], ['KT_AI', 'Appenzell Innerrhoden'], ['KT_AR', 'Appenzell Ausserrhoden'],
  ['KT_BE', 'Bern', 'Berne'], ['KT_BL', 'Basel-Landschaft', 'Baselland', 'Basel Landschaft'], ['KT_BS', 'Basel-Stadt', 'Basel Stadt', 'Basel'],
  ['KT_FR', 'Freiburg', 'Fribourg'], ['KT_GE', 'Genf', 'Genève', 'Geneva'], ['KT_GL', 'Glarus'],
  ['KT_GR', 'Graubünden', 'Grisons', 'Grigioni'], ['KT_JU', 'Jura'], ['KT_LU', 'Luzern', 'Lucerne'],
  ['KT_NE', 'Neuenburg', 'Neuchâtel'], ['KT_NW', 'Nidwalden'], ['KT_OW', 'Obwalden'], ['KT_SG', 'St. Gallen', 'Sankt Gallen', 'St Gallen'],
  ['KT_SH', 'Schaffhausen'], ['KT_SO', 'Solothurn'], ['KT_SZ', 'Schwyz'], ['KT_TG', 'Thurgau'], ['KT_TI', 'Tessin', 'Ticino'],
  ['KT_UR', 'Uri'], ['KT_VD', 'Waadt', 'Vaud'], ['KT_VS', 'Wallis', 'Valais'], ['KT_ZG', 'Zug'], ['KT_ZH', 'Zürich', 'Zurich', 'Zuerich'],
  ['Geodienste', 'geodienste.ch', 'alle Kantone', 'all cantons'], ['Bund', 'Bund', 'swisstopo', 'Schweiz', 'Switzerland'], ['FL_LI', 'Liechtenstein'],
  ['CITY_Bern', 'Stadt Bern'], ['CITY_Emmen', 'Emmen'], ['CITY_Geneve', 'Stadt Genf'], ['CITY_Koeniz', 'Köniz'], ['CITY_Lausanne', 'Lausanne'],
  ['CITY_Luzern', 'Stadt Luzern'], ['CITY_Pully', 'Pully'], ['CITY_Winterthur', 'Winterthur'], ['CITY_Zuerich', 'Stadt Zürich', 'Stadt Zurich'], ['CITY_Zug', 'Stadt Zug'],
];

export const OWNER_IDS = OWNERS.map(([id]) => id);
export const CANTONS = OWNER_IDS.filter((id) => id.startsWith('KT_'));
export const ownerName = (id: string) => OWNERS.find(([x]) => x === id)?.[1] ?? id;

const CITY_CANTON: Record<string, string> = { Bern: 'BE', Emmen: 'LU', Geneve: 'GE', Koeniz: 'BE', Lausanne: 'VD', Luzern: 'LU', Pully: 'VD', Winterthur: 'ZH', Zuerich: 'ZH', Zug: 'ZG' };
/** The canton a city that publishes its own data lies in. */
export const cantonOfCity = (id: string) => (id.startsWith('CITY_') ? `KT_${CITY_CANTON[id.slice(5)]}` : null);

/** Boxes around the cantons, to move the map there. */
const BOXES: Record<string, BBox> = {
  AG: [7.71, 47.14, 8.46, 47.62], AI: [9.31, 47.23, 9.62, 47.44], AR: [9.19, 47.25, 9.63, 47.47], BE: [6.86, 46.33, 8.46, 47.35],
  BL: [7.33, 47.34, 7.96, 47.56], BS: [7.55, 47.52, 7.69, 47.6], FR: [6.74, 46.44, 7.38, 47.01], GE: [5.96, 46.13, 6.31, 46.36],
  GL: [8.87, 46.8, 9.25, 47.17], GR: [8.65, 46.17, 10.49, 47.07], JU: [6.84, 47.15, 7.56, 47.5], LU: [7.84, 46.77, 8.51, 47.29],
  NE: [6.43, 46.85, 7.09, 47.17], NW: [8.22, 46.77, 8.57, 47.02], OW: [8.04, 46.75, 8.51, 46.98], SG: [8.8, 46.87, 9.67, 47.55],
  SH: [8.4, 47.55, 8.88, 47.81], SO: [7.34, 47.07, 8.03, 47.5], SZ: [8.39, 46.89, 9.0, 47.22], TG: [8.67, 47.38, 9.51, 47.7],
  TI: [8.38, 45.82, 9.16, 46.63], UR: [8.4, 46.53, 8.96, 46.99], VD: [6.06, 46.19, 7.25, 46.99], VS: [6.77, 45.86, 8.48, 46.65],
  ZG: [8.39, 47.08, 8.7, 47.25], ZH: [8.36, 47.16, 8.98, 47.69],
};
export const SWITZERLAND: BBox = [5.95, 45.81, 10.5, 47.81];
export const ownerBox = (id: string): BBox => BOXES[id.slice(3)] ?? SWITZERLAND;
/** Who to name on the map. */
export const creditOf = (l: { owner: string; url: string; name: string }) =>
  l.name.startsWith('ch.swisstopo.') ? 'swisstopo' : l.owner.startsWith('KT_') ? `${t('Canton of')} ${ownerName(l.owner)}` : l.owner ? ownerName(l.owner) : new URL(l.url).host;

const NAMES = OWNERS.flatMap(([id, ...names]) => names.map((name) => ({ id, key: fold(name) }))).sort((a, b) => b.key.length - a.key.length);
/** "Zürcher Gemeinden" means the canton of Zurich. */
const ADJECTIVES: Record<string, string> = {
  zurcher: 'KT_ZH', zuercher: 'KT_ZH', berner: 'KT_BE', luzerner: 'KT_LU', urner: 'KT_UR', schwyzer: 'KT_SZ', obwaldner: 'KT_OW', nidwaldner: 'KT_NW', glarner: 'KT_GL', zuger: 'KT_ZG',
  freiburger: 'KT_FR', solothurner: 'KT_SO', basler: 'KT_BS', baselbieter: 'KT_BL', schaffhauser: 'KT_SH', galler: 'KT_SG', bundner: 'KT_GR', aargauer: 'KT_AG', thurgauer: 'KT_TG',
  tessiner: 'KT_TI', waadtlander: 'KT_VD', walliser: 'KT_VS', neuenburger: 'KT_NE', genfer: 'KT_GE',
};
export function adjectiveIn(text: string): string | null {
  for (const w of fold(text).split(/[^a-z]+/)) if (ADJECTIVES[w]) return ADJECTIVES[w];
  return null;
}
/** The publisher's name as it stands in the text. */
export function ownerWordIn(text: string): string | null {
  const id = ownerIn(text);
  const names = OWNERS.find(([x]) => x === id)?.slice(1).toSorted((a, b) => b.length - a.length) ?? [];
  return names.find((n) => fold(text).includes(fold(n))) ?? null;
}
/** The canton's name in the official language of OpenStreetMap, for the place search. */
const LOCAL: Record<string, string> = { KT_FR: 'Fribourg', KT_GE: 'Genève', KT_NE: 'Neuchâtel', KT_TI: 'Ticino', KT_VD: 'Vaud', KT_VS: 'Valais' };
export const localName = (id: string) => LOCAL[id] ?? ownerName(id);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CODE = /(?:\S\s+|\b(?:im|in|vom|von|for|of)\s+)([A-Z]{2})[\s.!?]*$/;

/** Finds "Kanton Zürich", "Stadt Bern", "ZH" or "canton of Vaud" in a text. */
export function ownerIn(text: string): string | null {
  const key = fold(text);
  for (const { id, key: name } of NAMES) if (new RegExp(`(^|[^a-z])${escape(name)}($|[^a-z])`).test(key)) return id;
  // "FFF BS", "Nutzungsplanung im BL"
  const short = CODE.exec(text)?.[1];
  if (short && OWNER_IDS.includes(`KT_${short}`)) return `KT_${short}`;
  const code = /\b(?:Kanton|Kt\.?|canton)\s+([A-Z]{2})\b/.exec(text)?.[1] ?? /^\s*(?:KT_)?([A-Z]{2})\s*$/.exec(text)?.[1];
  return code && OWNER_IDS.includes(`KT_${code}`) ? `KT_${code}` : null;
}
/** The same text without the publisher's name, which leaves the subject. */
export function withoutOwner(text: string): string {
  const short = CODE.exec(text)?.[1];
  let rest = short && OWNER_IDS.includes(`KT_${short}`) ? text.slice(0, text.lastIndexOf(short)) : text;
  for (const [, ...names] of OWNERS) for (const n of names) rest = rest.replace(new RegExp(`(^|[^\\p{L}])${escape(n)}(?=$|[^\\p{L}])`, 'giu'), '$1');
  rest = rest.replace(/[\p{L}]+/gu, (w) => (ADJECTIVES[fold(w)] ? ' ' : w));
  return rest
    .replace(/(?:(?<![\p{L}])(?:im|in|innerhalb|aus|vom|von|des|dem|der|den|ganzen?|gesamten?|fur|für|of|the|for|from|du)\s+)*\b(kantons?|kt\.?|cantons?|stadt|city)\b\s*([A-Z]{2}\b)?/giu, ' ')
    .replace(/\s+/g, ' ').trim();
}
