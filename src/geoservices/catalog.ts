import { fold } from '../agent/osmKinds.ts';
import { GEOSERVICES_URL } from '../config.ts';
import { t } from '../i18n.ts';
import type { BBox, Metadata } from '../types.ts';
import { BACKGROUNDS } from './backgrounds.ts';
import { publishedMetadata } from './metadata.ts';
import { listCollections, LIVE } from './ogcapi.ts';
import type { ServiceLayer, ServiceType } from './types.ts';

interface Entry extends ServiceLayer {
  title_: string;
  name_: string;
  /** Keywords, group and description. */
  text: string;
}
let loading: Promise<Entry[]> | null = null;

interface Asked { at: number; state: 'open' | 'here' | 'failed'; done: Promise<unknown> }
const asked = new Map<string, Asked>();

function askLive(entries: Entry[]): Asked[] {
  return LIVE.map(({ root }) => {
    const before = asked.get(root);
    // A service that did not answer is asked again after a while.
    if (before && (before.state !== 'failed' || Date.now() - before.at < 120_000)) return before;
    const now: Asked = { at: Date.now(), state: 'open', done: Promise.resolve() };
    now.done = listCollections(root).then((layers) => {
      entries.push(...layers.map((l) => ({ ...l, title_: words(l.title), name_: words(l.name), text: '' })));
      vocabulary = null;
      now.state = 'here';
    }).catch(() => { now.state = 'failed'; });
    asked.set(root, now);
    return now;
  });
}
/** Says so when a publisher's own service did not answer, because its datasets are then missing from the search. */
export function missingService(owner: string | null | undefined): string {
  const live = LIVE.find((l) => l.owner === owner);
  return live && asked.get(live.root)?.state !== 'here' ? t('{host} did not answer, so datasets that are only there are missing.', { host: new URL(live.root).host }) : '';
}

/** Every layer of the public Swiss geoservices, from a list that is harvested every week. About 3 MB, loaded once. */
export async function loadCatalog(owner?: string | null): Promise<Entry[]> {
  loading ??= read().catch((e: unknown) => {
    loading = null;
    throw new Error(t('The list of geoservices could not be loaded. Check your connection, or enter the address of a service.'), { cause: e });
  });
  const entries = await loading;
  const live = askLive(entries);
  // Whoever searches in one canton waits for its service, others only a moment. The list of Basel-Stadt takes about 20 seconds.
  const wait = LIVE.some((l) => l.owner === owner) ? 45_000 : owner ? 0 : 2500;
  await Promise.race([Promise.all(live.map((l) => l.done)), new Promise((done) => setTimeout(done, wait))]);
  return entries;
}

async function read(): Promise<Entry[]> {
  const [{ parquetReadObjects }, { compressors }, response] = await Promise.all([
    import('hyparquet'), import('hyparquet-compressors'), fetch(GEOSERVICES_URL),
  ]);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const rows = (await parquetReadObjects({
    file: await response.arrayBuffer(), compressors,
    columns: ['OWNER', 'TITLE', 'NAME', 'TREE', 'KEYWORDS', 'ABSTRACT', 'LEGEND', 'SERVICELINK', 'SERVICETYPE', 'BBOX', 'METADATA'],
  })) as Record<string, string | null>[];
  const entries = rows.filter((r) => r.NAME && r.SERVICELINK && /^(WMS|WMTS|WFS)$/.test(r.SERVICETYPE ?? '')).map((r) => {
    const given = (r.TITLE || r.NAME!).trim();
    // ArcGIS servers put underscores where the title had spaces.
    const title = given.includes(' ') ? given : given.replace(/_+/g, ' ').trim();
    return {
      service: r.SERVICETYPE as ServiceType, url: r.SERVICELINK!.replace(/^http:/, 'https:'), name: r.NAME!, title, owner: r.OWNER ?? '',
      bbox: boxFrom(r.BBOX), legend: r.LEGEND?.startsWith('http') ? r.LEGEND.replace(/^http:/, 'https:') : null,
      metadata: publishedMetadata(r.METADATA, r.ABSTRACT ?? '', r.SERVICELINK!),
      title_: words(title), name_: words(r.NAME!), text: words(`${r.TREE ?? ''} ${r.KEYWORDS ?? ''} ${r.ABSTRACT ?? ''}`),
    };
  });
  // Many layers are published as WMS, WMTS and WFS, and only one of them links the description.
  const described = new Map<string, Metadata>();
  const keys = (e: Entry) => [`${e.owner} ${e.name.replace(/^ms:/, '')}`, `${e.owner} ${e.title}`];
  for (const e of entries) if (e.metadata) for (const k of keys(e)) if (!described.has(k) || e.metadata.url.includes('geocat.ch/')) described.set(k, e.metadata);
  for (const e of entries) if (!e.metadata?.url.includes('geocat.ch/')) e.metadata = keys(e).map((k) => described.get(k)).find(Boolean) ?? e.metadata;
  return entries;
}

function boxFrom(text: string | null | undefined): BBox | null {
  const b = (text ?? '').split(/\s+/).map(Number);
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v))) return null;
  const [w, s, e, n] = b as BBox;
  return w < e && s < n && w >= -180 && e <= 180 && s >= -90 && n <= 90 ? [w, s, e, n] : null;
}

/** Lower case without accents, and "ae" like "ä", because service names spell umlauts out. */
const words = (s: string) => fold(s).replace(/([aou])e/g, '$1').replace(/[^a-z0-9]+/g, ' ').trim();

/** Words that mean the same across the cantons, which publish in German, French and Italian, and their abbreviations. */
const SAME = [
  ['orthofoto', 'orthophoto', 'ortofoto', 'luftbild', 'swissimage', 'ortho', 'photo aerienne'],
  ['zonenplan', 'nutzungsplanung', 'nutzungsplan', 'grundnutzung', 'bauzone', 'nutzungszone', 'plan d affectation', 'affectation', 'piano regolatore', 'zone d affectation'],
  ['fruchtfolgeflache', 'fff', 'fffl', 'fruchtfolge', 'surface d assolement', 'surfaces d assolement', 'assolement', 'avvicendamento', 'sac', 'crop rotation'],
  ['gemeindegrenze', 'gemeinde', 'commune', 'comune', 'comuni', 'limites communales', 'municipality', 'municipalities'],
  ['wald', 'foret', 'bosco', 'forest'], ['naturgefahren', 'gefahrenkarte', 'gefahrengebiet', 'danger', 'dangers', 'pericoli', 'hazard'],
  ['gewasser', 'fliessgewasser', 'gewassernetz', 'eaux', 'acque', 'cours d eau', 'corsi d acqua', 'water'],
  ['grundstuck', 'parzelle', 'liegenschaft', 'parcelle', 'bien fonds', 'biens fonds', 'fondi', 'parcel'],
  ['amtliche vermessung', 'av', 'mensuration officielle', 'misurazione ufficiale', 'cadastral survey'],
  ['strasse', 'route', 'strada', 'strade', 'road'], ['gebaude', 'batiment', 'edificio', 'edifici', 'building'],
  ['larm', 'strassenlarm', 'bruit', 'rumore', 'noise'], ['grundwasser', 'eaux souterraines', 'acque sotterranee', 'groundwater'],
  ['gewasserschutz', 'gewasserschutzkarte', 'gewasserschutzbereich', 'grundwasserschutzzone', 'schutzzone', 'protection des eaux', 'protezione delle acque'],
  ['schule', 'schulhaus', 'ecole', 'scuola', 'school'], ['haltestelle', 'arret', 'arrets', 'fermata', 'fermate'], ['veloweg', 'velonetz', 'velorouten', 'radweg', 'cyclable', 'ciclabile', 'piste cyclable'],
  ['belastete standorte', 'altlasten', 'altlast', 'kbs', 'sites pollues', 'siti inquinati', 'contaminated'], ['naturschutz', 'naturschutzgebiet', 'reserve naturelle', 'riserva naturale', 'nature reserve'],
  ['wanderweg', 'wanderwege', 'sentier', 'sentieri', 'chemin pedestre', 'hiking'], ['landwirtschaft', 'landwirtschaftlich', 'agriculture', 'agricole', 'agricoltura'],
  ['gebaude und wohnungsregister', 'gwr', 'regbl'], ['hohenmodell', 'gelandemodell', 'dtm', 'dhm', 'dom', 'dgm', 'mnt', 'terrain model'], ['hangneigung', 'pente', 'pendenza', 'slope'],
  ['oereb', 'oreb', 'orb', 'rdppf'], ['denkmal', 'denkmalschutz', 'denkmalpflege', 'bauinventar', 'kulturguter', 'monument', 'beni culturali'], ['archaologie', 'archaologisch', 'archeologie', 'archeologia'],
  ['bodenkarte', 'boden', 'sol', 'suolo', 'soil'], ['baum', 'baumkataster', 'arbre', 'albero', 'alberi', 'tree'], ['parkplatz', 'parkfeld', 'parking', 'stationnement', 'parcheggio'],
  ['quartier', 'stadtquartier', 'quartiere'], ['hochwasser', 'uberschwemmung', 'uberflutung', 'crue', 'crues', 'inondation', 'flood'], ['solar', 'solarpotenzial', 'solarkataster', 'solaire', 'solare'],
].map((g) => g.map(words));
const NOISE = new Set(words('der die das den dem des ein eine einen und oder von vom zu zum zur im in am an auf aus bei fur mit nach uber the and of for to a les le la l d de des du et il lo gli e di del della '
  + 'alle alles aller all als karte karten layer ebene ebenen daten datensatz datensatze geodaten thema themen dataset data map aktuelle aktuellen aktuell neueste neuesten kantonale kantonalen bitte please gibt es').split(' '));

/** German plural and case endings, so "Flächen" and "Fläche" are one word. */
const stem = (w: string) => (w.length > 3 ? w.replace(/(ern|en|er|es|em|e|n|(?<!s)s)$/, '') : w);

/** One thing the person named: its own word, and other words for it. */
interface Term {
  own: string[];
  same: string[];
}
/** Splits a request into terms. Known phrases such as "belastete Standorte" stay together. */
function termsOf(query: string): Term[] {
  let rest = ` ${words(query)} `;
  const terms: Term[] = [];
  const phrases = SAME.flatMap((group) => group.filter((p) => p.includes(' ')).map((p) => ({ p, group }))).sort((a, b) => b.p.length - a.p.length);
  for (const { p, group } of phrases) {
    if (!rest.includes(` ${p} `)) continue;
    rest = rest.replace(` ${p} `, ' ');
    terms.push({ own: [p], same: group.filter((x) => x !== p) });
  }
  const single = rest.trim().split(' ').filter((w) => w && !NOISE.has(w));
  for (const w of single) {
    const group = SAME.find((g) => g.some((x) => x === w || (w.length > 3 && stem(x) === stem(w))));
    terms.push({ own: [w], same: group?.filter((x) => x !== w) ?? [] });
  }
  return terms;
}

/** How well a word of a layer fits a searched word, from 0 to 1. Short words must fit exactly, or "FFF" is found in "Schifffahrt". */
export function fit(word: string, wanted: string, typing = false): number {
  if (word === wanted) return 1;
  const s = stem(wanted);
  if (s.length > 2 && stem(word) === s && wanted.length > 3) return 1;
  if (typing && wanted.length > 1 && word.startsWith(wanted)) return 0.7;
  if (s.length < 4) return 0;
  if (word.startsWith(s)) return 0.65;
  // "Schutzwald" is a kind of "Wald".
  if (stem(word).endsWith(s)) return 0.5;
  return s.length > 6 && word.includes(s) ? 0.4 : 0;
}

export interface Search {
  query: string;
  owner?: string | null;
  services?: ServiceType[];
  /** Prefer layers that cover this point. */
  near?: [number, number];
  limit?: number;
  /** The last word may be unfinished. */
  typing?: boolean;
}
export interface Found {
  hits: ServiceLayer[];
  total: number;
  /** False when the hits are only guesses that a person should confirm. */
  sure: boolean;
}

export async function searchCatalog(search: Search): Promise<Found> {
  const all = await loadCatalog(search.owner);
  const terms = termsOf(search.query);
  const strict = rank(all, terms, search, 'title');
  if (strict.length || !terms.length) return result(strict, search, true);
  const spelled = correct(all, terms);
  if (spelled) {
    const fixed = rank(all, spelled.terms, search, 'title');
    if (fixed.length) return result(fixed, search, spelled.sure);
  }
  for (const how of ['text', 'some'] as const) {
    const weak = rank(all, spelled?.terms ?? terms, search, how);
    if (weak.length) return result(weak, search, false);
  }
  return { hits: [], total: 0, sure: false };
}
const result = (scored: { e: Entry; score: number }[], { limit = 60 }: Search, sure: boolean): Found => ({
  hits: scored.slice(0, limit).map(({ e: { title_: _, name_: __, text: ___, ...layer } }) => layer), total: scored.length, sure,
});

/**
 * Orders the layers that fit. 'title' needs every term in the title or name, 'text' also takes keywords and
 * the description, 'some' takes layers that share the start of a long word or only some of the terms.
 */
function rank(all: Entry[], terms: Term[], { owner, services, near, typing }: Search, how: 'title' | 'text' | 'some') {
  const known = terms.map(() => new Map<string, number>());
  const level = (i: number, word: string): number => {
    let v = known[i]!.get(word);
    if (v === undefined) {
      const { own, same } = terms[i]!;
      v = Math.max(...own.map((w) => fit(word, w, typing)), ...same.map((w) => (w.includes(' ') ? 0 : 0.8 * (w.length < 6 && !typing ? Number(fit(word, w) === 1) : fit(word, w)))));
      if (how === 'some') for (const w of own) if (v < 0.3 && shared(word, w) >= 7) v = 0.3;
      known[i]!.set(word, v);
    }
    return v;
  };
  const best = (i: number, text: string, list: string[]) => {
    let v = 0;
    for (const w of list) v = Math.max(v, level(i, w));
    for (const p of terms[i]!.own) if (p.includes(' ') && ` ${text} `.includes(` ${p} `)) v = 1;
    for (const p of terms[i]!.same) if (v < 0.8 && p.includes(' ') && ` ${text} `.includes(` ${p} `)) v = 0.8;
    return v;
  };
  const scored: { e: Entry; score: number }[] = [];
  for (const e of all) {
    if (owner && e.owner !== owner) continue;
    if (services && !services.includes(e.service)) continue;
    const title = e.title_.split(' ');
    const name = e.name_.split(' ');
    let score = 0;
    let missing = 0;
    for (let i = 0; i < terms.length; i++) {
      let v = Math.max(10 * best(i, e.title_, title), 7 * best(i, e.name_, name));
      if (!v && how !== 'title') v = 3 * Number(best(i, e.text, e.text.split(' ')) >= 0.8);
      if (v) score += v;
      else if (how === 'some') missing++;
      else {
        missing = Infinity;
        break;
      }
    }
    if (missing >= Math.max(1, terms.length) || (terms.length === 0 && typing === undefined && !owner)) continue;
    score -= missing * 6;
    // The more of the title was asked for, the better.
    if (terms.length) score += (4 * title.filter((w) => terms.some((_, i) => level(i, w) > 0.5)).length) / title.length;
    if (e.service === 'WMTS') score += 0.5;
    // Datasets that moved to the new service are gone from the old one.
    if (e.api) score += 1;
    // Labels, planned states and single municipalities are rarely what a general request means.
    if (/\b(beschriftung|verfugbarkeit|projektiert|geplant|laufende anderung|perimeter|historisch|archiv)/.test(e.title_) && !terms.some((x) => /beschriftung|projektiert|geplant|histor|perimeter/.test(x.own[0]!))) score -= 3;
    if (owner && /\b(gemeinde|commune|comune)\b/.test(e.title_) && !terms.some((x) => /^(gemeinde|commune|comune)/.test(x.own[0]!))) score -= 3;
    if (near && e.bbox) {
      const [w, s, x, n] = e.bbox;
      score += near[0] >= w && near[0] <= x && near[1] >= s && near[1] <= n ? 1.5 : -4;
    }
    scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.title.localeCompare(b.e.title));
}
const shared = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

let vocabulary: Map<string, number> | null = null;
/** Repairs typing mistakes: a word that no layer uses becomes the closest one that layers do use. Null if there is nothing to repair. */
function correct(all: Entry[], terms: Term[]): { terms: Term[]; sure: boolean } | null {
  if (!vocabulary) {
    vocabulary = new Map();
    for (const e of all) for (const w of e.title_.split(' ')) if (w.length > 4) vocabulary.set(w, (vocabulary.get(w) ?? 0) + 1);
    for (const w of SAME.flat()) if (!w.includes(' ')) vocabulary.set(w, (vocabulary.get(w) ?? 0) + 50);
  }
  let changed = false;
  let sure = true;
  const out = terms.flatMap((term) => {
    const w = term.own[0]!;
    if (w.length < 6 || w.includes(' ') || [...vocabulary!.keys()].some((v) => fit(v, w) >= 0.5)) return [term];
    let [found, least] = ['', w.length > 9 ? 2.9 : 1.9];
    for (const [v, count] of vocabulary!) {
      if (Math.abs(v.length - w.length) > 2) continue;
      const d = Math.min(distance(v, w), distance(stem(v), stem(w))) - Math.min(0.5, count / 200);
      if (d < least) [found, least] = [v, d];
    }
    if (!found) return [term];
    changed = true;
    // Two wrong letters in a short word may well be another word: "Einhörner" is not "Einwohner".
    if (least > 1 && w.length < 13) sure = false;
    return termsOf(found);
  });
  return changed ? { terms: out, sure } : null;
}
/** Edits between two words, where swapped neighbours count once. */
export function distance(a: string, b: string): number {
  let [before, last] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, before[j - 2]! + 1);
    }
    [before, last] = [last, row];
  }
  return last[b.length]!;
}

const PHOTO = /ortho|luftbild|luftaufnahme|aerial|swissimage|aerienne/;
const PLAN = /hintergrund|basemap|background|grundkarte|basiskarte|basisplan|ortsplan|stadtplan|landeskarte|pixelkarte|^(karte|plan)?$|topo/;
/** The ready-made background map for a request, if one fits. */
export function backgroundFor(query: string, owner: string | null): ServiceLayer | null {
  const key = fold(query).trim();
  const [photo, plan] = [PHOTO.test(key), PLAN.test(key)];
  // "Orthofoto 1995" asks for one particular year.
  if ((!photo && !plan) || /\b(1[89]|20)\d\d\b/.test(key)) return null;
  const mine = BACKGROUNDS.filter((b) => b.owner === (owner ?? 'Bund') && b.photo === photo);
  const gray = /\b(grau|graue|gray|grey|schwarz|sw)\b/.test(key);
  return mine.find((b) => /grau|schwarz|gris/i.test(b.title) === gray) ?? mine[0] ?? null;
}
