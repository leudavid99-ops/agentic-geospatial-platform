import { fold } from '../agent/osmKinds.ts';
import { GEOSERVICES_URL } from '../config.ts';
import { t } from '../i18n.ts';
import type { BBox } from '../types.ts';
import { BACKGROUNDS } from './backgrounds.ts';
import type { ServiceLayer, ServiceType } from './types.ts';

interface Entry extends ServiceLayer {
  title_: string;
  text: string;
}
let loading: Promise<Entry[]> | null = null;

/** Every layer of the public Swiss geoservices, from a list that is harvested every week. About 3 MB, loaded once. */
export function loadCatalog(): Promise<Entry[]> {
  loading ??= read().catch((e: unknown) => {
    loading = null;
    throw new Error(t('The list of geoservices could not be loaded. Check your connection, or enter the address of a service.'), { cause: e });
  });
  return loading;
}

async function read(): Promise<Entry[]> {
  const [{ parquetReadObjects }, { compressors }, response] = await Promise.all([
    import('hyparquet'), import('hyparquet-compressors'), fetch(GEOSERVICES_URL),
  ]);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const rows = (await parquetReadObjects({
    file: await response.arrayBuffer(), compressors,
    columns: ['OWNER', 'TITLE', 'NAME', 'TREE', 'KEYWORDS', 'LEGEND', 'SERVICELINK', 'SERVICETYPE', 'BBOX'],
  })) as Record<string, string | null>[];
  return rows.filter((r) => r.NAME && r.SERVICELINK && /^(WMS|WMTS|WFS)$/.test(r.SERVICETYPE ?? '')).map((r) => {
    const given = (r.TITLE || r.NAME!).trim();
    // ArcGIS servers put underscores where the title had spaces.
    const title = given.includes(' ') ? given : given.replace(/_+/g, ' ').trim();
    return {
      service: r.SERVICETYPE as ServiceType, url: r.SERVICELINK!.replace(/^http:/, 'https:'), name: r.NAME!, title, owner: r.OWNER ?? '',
      bbox: boxFrom(r.BBOX), legend: r.LEGEND?.startsWith('http') ? r.LEGEND.replace(/^http:/, 'https:') : null,
      title_: words(title), text: words(`${title} ${r.NAME} ${r.TREE ?? ''} ${r.KEYWORDS ?? ''}`),
    };
  });
}

const words = (s: string) => fold(s).replace(/[^a-z0-9]+/g, ' ');

function boxFrom(text: string | null | undefined): BBox | null {
  const b = (text ?? '').split(/\s+/).map(Number);
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v))) return null;
  const [w, s, e, n] = b as BBox;
  return w < e && s < n && w >= -180 && e <= 180 && s >= -90 && n <= 90 ? [w, s, e, n] : null;
}

/** Words that mean the same across the cantons, which publish in German, French and Italian. */
const SAME = [
  ['orthofoto', 'orthophoto', 'ortofoto', 'luftbild', 'swissimage', 'ortho', 'aerienne'],
  ['zonenplan', 'nutzungsplanung', 'grundnutzung', 'bauzone', 'affectation', 'piano regolatore', 'nutzungszone'],
  ['gemeinde', 'commune', 'comuni'], ['wald', 'foret', 'bosco', 'forest'], ['gefahrenkarte', 'danger', 'gefahren', 'pericoli', 'hazard'],
  ['gewasser', 'eaux', 'acque', 'fliessgewasser', 'cours d eau', 'water'], ['grundstuck', 'parzelle', 'liegenschaft', 'parcelle', 'bien fonds', 'fondi', 'parcel'],
  ['strasse', 'route', 'strade', 'road'], ['gebaude', 'batiment', 'edifici', 'building'], ['larm', 'bruit', 'rumore', 'noise'],
  ['fruchtfolgeflache', 'surface d assolement', 'sda', 'avvicendamento'], ['grundwasser', 'souterraine', 'sotterranee', 'groundwater'],
  ['schule', 'ecole', 'scuola', 'school'], ['haltestelle', 'arret', 'fermate', 'stop'], ['velo', 'cyclable', 'ciclabile', 'radweg', 'bike'],
];
/** German endings, so "Gemeindegrenzen" and "Gemeindegrenze" match each other. */
const stem = (w: string) => (w.length > 5 ? w.replace(/(en|er|es|e|n|s)$/, '') : w);

export interface Search {
  query: string;
  owner?: string | null;
  services?: ServiceType[];
  /** Prefer layers that cover this point. */
  near?: [number, number];
  limit?: number;
}

export async function searchCatalog(search: Search): Promise<{ hits: ServiceLayer[]; total: number }> {
  const exact = await find(search, false);
  return exact.total ? exact : find(search, true);
}

/** `loose` also reads the start of a compound, so "Gewässerschutz" finds waters if nothing else fits. */
async function find({ query, owner, services, near, limit = 60 }: Search, loose: boolean) {
  const all = await loadCatalog();
  const tokens = words(query).split(' ').filter((w) => w.length > 1 && !/^(der|die|das|den|dem|des|und|von|mit|the|and|of|les?|la|du|als|alle|karte|layer)$/.test(w));
  const wanted = tokens.map((w) => {
    const base = stem(w);
    return [base, ...SAME.filter((g) => g.some((x) => x === w || stem(x) === base || (x.length > 5 && w.startsWith(stem(x)) && (loose || w.length <= x.length + 2)))).flat().map(stem)];
  });
  const scored: { e: Entry; score: number }[] = [];
  for (const e of all) {
    if (owner && e.owner !== owner) continue;
    if (services && !services.includes(e.service)) continue;
    let score = 0;
    const found = wanted.every((group) => {
      const exact = e.title_.includes(group[0]!);
      if (exact) score += ` ${e.title_}`.includes(` ${group[0]!}`) ? 7 : 3;
      else if (group.some((w) => ` ${e.title_}`.includes(` ${w}`))) score += 4;
      else if (group.some((w) => e.title_.includes(w))) score += 3;
      else if (group.some((w) => e.text.includes(w))) score += 1;
      else return false;
      return true;
    });
    if (!found) continue;
    if (tokens.length && e.title_.trim() === tokens.join(' ')) score += 5;
    score -= Math.min(3, e.title.length / 40);
    if (e.service === 'WMTS') score += 0.5;
    // Some cantons publish a topic once per municipality. Without a name, the one for the whole canton is meant.
    if (owner && /\b(gemeinde|commune|comune)\b/.test(e.title_) && !tokens.some((w) => /^(gemeinde|commune|comune)/.test(w))) score -= 4;
    if (near && e.bbox) {
      const [w, s, x, n] = e.bbox;
      score += near[0] >= w && near[0] <= x && near[1] >= s && near[1] <= n ? 1.5 : -3;
    }
    scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.e.title.localeCompare(b.e.title));
  return { hits: scored.slice(0, limit).map(({ e: { title_: _, text: __, ...layer } }) => layer), total: scored.length };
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
