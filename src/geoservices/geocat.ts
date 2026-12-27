import type { Metadata } from '../types.ts';
import type { ServiceLayer } from './types.ts';

const SEARCH = 'https://www.geocat.ch/geonetwork/srv/api/search/records/_search';

/** Which entries of the national catalogue each publisher keeps. Without this, a canton's layer could be matched with its neighbor's. */
const GROUPS: Record<string, string[]> = {
  KT_AG: ['34965961'], KT_AI: ['34923929'], KT_AR: ['34923929'], KT_BE: ['34946859'], KT_BL: ['13572546'], KT_BS: ['24'], KT_FR: ['3'], KT_GE: ['50000134'],
  KT_GL: ['34839862'], KT_JU: ['29404416'], KT_LU: ['50000008'], KT_NE: ['7'], KT_NW: ['36339858'], KT_OW: ['36339859'], KT_SG: ['16', '34923929'],
  KT_SH: ['50000004'], KT_SO: ['50000148'], KT_SZ: ['68'], KT_TG: ['19'], KT_UR: ['70'], KT_VD: ['50000115'], KT_VS: ['20'], KT_ZG: ['5'], KT_ZH: ['50000005'],
  CITY_Bern: ['49'], CITY_Emmen: ['41625764'], CITY_Geneve: ['50000135'], CITY_Koeniz: ['34838580'], CITY_Lausanne: ['50000121', '50000132'],
  CITY_Luzern: ['35783993'], CITY_Pully: ['50000104', '50000057'], CITY_Winterthur: ['50000012'], CITY_Zuerich: ['50000006'],
  FL_LI: ['13'], Geodienste: ['34799060'],
};

type Text = Record<string, string | undefined>;
export interface CatalogRecord {
  uuid: string;
  parentUuid?: string;
  groupOwner?: string;
  resourceTitleObject?: Text;
  link?: { nameObject?: Text; urlObject?: Text }[];
}

export const datasetPage = (uuid: string) => `https://www.geocat.ch/datahub/dataset/${uuid}`;
/** The same entry with every field, for publishers that have no page of their own. */
export const fullRecord = (uuid: string) => `https://www.geocat.ch/geonetwork/srv/ger/catalog.search#/metadata/${uuid}`;
export const recordId = (url: string) => /geocat\.ch\/.*(?:[?&]id=|\/(?:metadata|full_view|records|dataset)\/)([\w-]{6,})/i.exec(url)?.[1] ?? null;

const texts = (o?: Text) => Object.values(o ?? {}).filter((v): v is string => !!v);
const urls = (r: CatalogRecord) => (r.link ?? []).flatMap((l) => texts(l.urlObject));

/** Pages where publishers describe one dataset in full, the most detailed kind first. */
const DETAILS = [
  /^https:\/\/metadata\.geo\.sg\.ch\/produkte\/\d+/, /^https:\/\/daten\.geo\.lu\.ch\/produkt\/meta\/./, /^https:\/\/www\.agi\.dij\.be\.ch\/.*detail\.html\?.*code=/,
  /^https:\/\/www\.ag\.ch\/.*geodatenliste.*details/, /^https:\/\/(?:www\.)?viageo\.ch\/(?:md|catalogue\/donnee)\/[\w-]+/, /^https:\/\/geo\.jura\.ch\/geodonnees\/fiches\/./,
  /^https:\/\/data\.tg\.ch\/explore\/dataset\/./, /^https:\/\/(?:www\.)?geobasisdaten\.ch\/detail\/\?identifier=./, /^https:\/\/(?:www\.)?geodienste\.ch\/services\/\w+/,
  /^https:\/\/data\.geo\.admin\.ch\/browser\/.*collections\/./, /^https:\/\/www\.swisstopo\.admin\.ch\/\w+\/./,
];

export function detailsOf(r: CatalogRecord): string {
  // Basel-Stadt publishes one detailed page for a dataset, and geocat.ch lists the dataset as the parent of its layers.
  if (r.groupOwner === '24') return `https://api.geo.bs.ch/geometa/v1/metadata_details/dataset/published/html/${r.parentUuid ?? r.uuid}`;
  const all = urls(r).map((u) => u.replace(/^http:/, 'https:').replace(/#(?:order|download)Action$/, ''));
  for (const page of DETAILS) {
    const hit = all.find((u) => page.test(u));
    if (hit) return hit;
  }
  return fullRecord(r.uuid);
}

// Numbers of an official list and abbreviations at the end, such as (2.2), (CH132) or (FFF), are not part of the title.
const plain = (s: string) => s.replace(/\s*\((?:\d+\.\d+|[A-Z]{2,4}[\d.]*)\)$/, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\b(?:kanton|canton|kt)\b.*$/, (m, at: number) => (at ? '' : m))
  .replace(/[^\p{L}\d]+/gu, ' ').trim();
const digits = (s: string) => (s.match(/\d+/g) ?? []).join(' ');

/** How alike two titles are, from 0 to 1. Titles with different numbers are different datasets, such as two years of a survey. */
export function likeness(a: string, b: string): number {
  const [x, y] = [plain(a), plain(b)];
  if (!x || !y || digits(x) !== digits(y)) return 0;
  if (x === y) return 1;
  const pairs = (s: string) => Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
  const [p, q] = [pairs(x), pairs(y)];
  const total = p.length + q.length;
  // Each pair counts as often as it occurs, or a title that repeats itself would look like the short one.
  const shared = p.filter((v) => q.includes(v) && q.splice(q.indexOf(v), 1)).length;
  return total ? (2 * shared) / total : 0;
}

const bare = (name: string) => name.replace(/^[\w-]+:/, '');

/** The parts of a layer's name and address that its publisher also writes into the links of the entry. */
export function codesOf(l: ServiceLayer): string[] {
  const name = bare(l.name);
  if (l.owner === 'KT_BS') return /^ch\.bs\.[^.]*_([a-z\d]{4})(?:\.|$)/.exec(name)?.slice(1).map((c) => `/download/${c.toUpperCase()}/`) ?? [];
  if (l.owner === 'KT_GE') return /^[A-Z\d]+(?:_[A-Z\d]+)+$/.test(l.title) ? [`/${l.title}/`] : [];
  if (l.owner === 'KT_SG') return /SG\d{5}/.exec(`${l.name} ${l.url}`)?.slice(0, 1).map((c) => `/${c}_`) ?? [];
  if (l.owner === 'Geodienste') return /\/db\/([a-z\d_]+?)(?:_v?\d[\d_]*)?\//.exec(l.url)?.slice(1, 2).map((c) => `/db/${c}`) ?? [];
  if (l.owner === 'KT_SO') return /^ch\.so\.[^.]+\.[^.]+/.exec(name)?.slice(0, 1) ?? [];
  return /[._]/.test(name) && name.length > 8 ? [name] : [];
}

/** The part of the address that tells a publisher's services apart, if it has several. Collections of everything say nothing about one layer. */
export function serviceOf(url: string): string | null {
  const path = /^https?:\/\/[^/]+(\/[^?]{3,})/.exec(url)?.[1]?.replace(/\/+$/, '') ?? '';
  return /^\/(?:ows|wfs|wms|geofy_access_proxy|arcgis\/services)\/[^/]{3,}|^\/(?!OGD)\w+ZHW[MF]S$/.test(path) && !/\/(?:ows|wms|wfs|service|mapserv_proxy)$/i.test(path) ? path : null;
}

/** The entry that describes a layer, or null if none does so clearly. A wrong page would be worse than a search. */
export function pickRecord(l: ServiceLayer, found: CatalogRecord[]): CatalogRecord | null {
  const name = bare(l.name);
  const codes = codesOf(l);
  const service = serviceOf(l.url);
  const titles = [l.title, l.title.split(' - ').at(-1)!, name];
  const alike = (r: CatalogRecord) => Math.max(...texts(r.resourceTitleObject).flatMap((a) => titles.map((b) => likeness(a, b))));
  const best = (rs: CatalogRecord[]) => rs.map((r) => ({ r, score: alike(r) })).sort((a, b) => b.score - a.score);

  const named = best(found.filter((r) => r.link?.some((k) => texts(k.nameObject).some((n) => bare(n) === name && /[._]/.test(name)))));
  if (named.length === 1 || (named[0] && named[0].score > 0.9)) return named[0]!.r;
  const coded = best(found.filter((r) => codes.some((c) => urls(r).some((u) => u.includes(c)))));
  if (coded.length === 1 || (coded[0] && coded[0].score > 0.9)) return coded[0]!.r;
  // Several layers of one dataset: the entry of the dataset itself.
  const whole = coded.filter(({ r }) => coded.some((o) => o.r.parentUuid === r.uuid));
  if (whole.length === 1) return whole[0]!.r;
  const titled = best(found);
  if (titled[0] && titled[0].score > 0.9 && GROUPS[l.owner]) return titled[0].r;
  if (!service) return null;
  const served = found.filter((r) => urls(r).some((u) => u.includes(service)));
  // Some services number their layers, so the number counts only together with the service.
  const numbered = served.filter((r) => r.link?.some((k) => texts(k.nameObject).includes(l.name) && texts(k.urlObject).some((u) => u.includes(service))));
  if (numbered.length === 1) return numbered[0]!;
  return served.length === 1 && !/^\/arcgis/.test(service) ? served[0]! : null;
}

const FIELDS = ['uuid', 'parentUuid', 'groupOwner', 'resourceTitleObject', 'link.nameObject', 'link.urlObject'];

async function search(query: object, size: number, signal?: AbortSignal): Promise<CatalogRecord[]> {
  const limit = AbortSignal.timeout(15_000);
  const r = await fetch(SEARCH, {
    // Without a language it knows, the catalogue refuses the request.
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Accept-Language': 'de' }, credentials: 'omit',
    body: JSON.stringify({ size, _source: FIELDS, query }), signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });
  if (!r.ok) throw new Error(`geocat.ch answered ${r.status}`);
  const { hits } = (await r.json()) as { hits: { hits: { _source: CatalogRecord }[] } };
  return hits.hits.map((h) => h._source);
}

/** Looks a layer up in the national catalogue: the page of its dataset, and the publisher's detailed description. */
export async function lookUp(l: ServiceLayer, signal?: AbortSignal): Promise<Metadata | null> {
  const known = l.metadata && recordId(l.metadata.url);
  let record: CatalogRecord | null = null;
  if (known) record = (await search({ term: { uuid: known } }, 1, signal))[0] ?? null;
  else {
    const groups = GROUPS[l.owner];
    if (!groups && l.owner !== 'Bund') return null;
    const name = bare(l.name);
    const service = serviceOf(l.url);
    const nested = (n: string) => ({ nested: { path: 'link', query: { match_phrase: { 'link.nameObject.default': n } } } });
    const should: object[] = [
      { multi_match: { query: l.title.split(' - ').at(-1), fields: ['resourceTitleObject.*'] } },
      { multi_match: { query: name.replace(/[._]/g, ' '), fields: ['resourceTitleObject.*'] } },
      ...(/[._]/.test(name) ? [{ constant_score: { filter: { bool: { should: [nested(name), nested(l.name)] } }, boost: 200 } }] : []),
      ...codesOf(l).map((c) => ({ constant_score: { filter: { wildcard: { linkUrl: `*${c}*` } }, boost: 100 } })),
      ...(service ? [{ constant_score: { filter: { wildcard: { linkUrl: `*${service}*` } }, boost: 20 } }, { constant_score: { filter: nested(l.name), boost: 10 } }] : []),
    ];
    const filter = [{ term: { isTemplate: 'n' } }, ...(groups ? [{ terms: { groupOwner: groups } }] : [])];
    record = pickRecord(l, await search({ bool: { filter, should, minimum_should_match: 1 } }, 60, signal));
  }
  if (!record) return null;
  // A page that the publisher links from the layer itself describes it best.
  const own = l.metadata && !known && l.metadata.kind === 'page' && !/request=getmetadata/i.test(l.metadata.url) ? l.metadata.url : null;
  return { url: datasetPage(record.uuid), kind: 'page', details: own ?? detailsOf(record) };
}
