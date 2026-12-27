import type { Feature, Geometry, Position } from 'geojson';
import type { VectorLayer } from '../../types.ts';
import { t } from '../../i18n.ts';
import { transformer } from '../projection.ts';

export type ColumnType = 'text' | 'int32' | 'int64' | 'real' | 'bool' | 'date';
export type Cell = string | number | boolean | null;
export interface Column {
  /** Name in the file. */
  name: string;
  /** Name in the layer. */
  source: string;
  type: ColumnType;
  values: Cell[];
}
export type Crs = 4326 | 2056;
export type Family = 'points' | 'lines' | 'areas';
export interface Table {
  columns: Column[];
  geometries: (Geometry | null)[];
  crs: Crs;
  notes: string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: string) => DATE.test(s) && !s.startsWith('0000') && new Date(`${s}T00:00:00Z`).toJSON()?.startsWith(s) === true;

/** The narrowest type that holds every value of a column exactly. Looks at all of them, not at a sample. */
export function typeOfColumn(values: unknown[]): ColumnType {
  const set = values.filter((v) => v !== null && v !== undefined);
  if (!set.length) return 'text';
  if (set.every((v) => typeof v === 'boolean')) return 'bool';
  if (set.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    if (!set.every((v) => Number.isSafeInteger(v) && !Object.is(v, -0))) return 'real';
    return set.every((v) => Math.abs(v as number) < 2 ** 31) ? 'int32' : 'int64';
  }
  return set.every((v) => typeof v === 'string' && isDate(v)) ? 'date' : 'text';
}
const cell = (v: unknown, type: ColumnType): Cell => {
  if (v === null || v === undefined) return null;
  if (type !== 'text') return v as Cell;
  return typeof v === 'string' ? v : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
};

const SWISS = [5.8, 45.7, 10.6, 47.9] as const;
export const inSwitzerland = ({ bbox }: Pick<VectorLayer, 'bbox'>) => !!bbox && bbox[0] >= SWISS[0] && bbox[1] >= SWISS[1] && bbox[2] <= SWISS[2] && bbox[3] <= SWISS[3];

type Nested = Position | Nested[];
export function mapPositions(g: Geometry, f: (p: Position) => Position): Geometry {
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => mapPositions(x, f)) };
  const walk = (c: Nested): Nested => (typeof c[0] === 'number' ? f(c as Position) : (c as Nested[]).map(walk));
  return { type: g.type, coordinates: walk(g.coordinates as Nested) } as Geometry;
}
/** A tenth of a millimeter. The calculation from degrees back to meters leaves noise far below that. */
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** Everything a layer holds, with one type per column. Nothing is dropped without a note. */
export function tableOf(layer: Pick<VectorLayer, 'data'>, crs: Crs): Table {
  const features = layer.data.features as Feature<Geometry | null>[];
  const notes: string[] = [];
  const names = new Map<string, unknown[]>();
  features.forEach((f, i) => {
    for (const [k, v] of Object.entries(f.properties ?? {})) {
      let column = names.get(k);
      if (!column) names.set(k, (column = new Array<unknown>(features.length).fill(null)));
      column[i] = v;
    }
  });
  // Identifiers of the publisher stand outside the attributes in GeoJSON.
  const ids = features.map((f) => f.id ?? null);
  if (ids.some((v) => v !== null) && ![...names.values()].some((c) => c.every((v, i) => v === ids[i]))) {
    let name = 'feature_id';
    while (names.has(name)) name += '_';
    names.set(name, ids);
  }
  const mixed: string[] = [];
  const columns = [...names].map(([source, raw]): Column => {
    const type = typeOfColumn(raw);
    if (type === 'text' && raw.some((v) => v !== null && v !== undefined && typeof v !== 'string')) mixed.push(source);
    return { name: source, source, type, values: raw.map((v) => cell(v, type)) };
  });
  if (mixed.length) notes.push(t('Stored as text, because the values are lists or of different types: {fields}.', { fields: mixed.join(', ') }));

  const { forward } = transformer(`EPSG:${crs}`);
  let measured = false;
  const geometries = features.map((f) => f.geometry && mapPositions(f.geometry, (p) => {
    if (p.length > 3) measured = true;
    const [x, y] = crs === 4326 ? [p[0]!, p[1]!] : forward(p[0]!, p[1]!).map(round) as [number, number];
    return p.length > 2 && Number.isFinite(p[2]) ? [x, y, p[2]!] : [x, y];
  }));
  if (measured) notes.push(t('Values beyond the height of a vertex are left out.'));
  return { columns, geometries, crs, notes };
}

export const familyOf = (type: string): Family => (type.endsWith('Point') ? 'points' : type.endsWith('LineString') ? 'lines' : 'areas');
const FAMILIES: Family[] = ['points', 'lines', 'areas'];
const SINGLE = { points: 'Point', lines: 'LineString', areas: 'Polygon' } as const;
export interface Part { family: Family; /** Row of the table for each geometry. */ rows: number[]; geometries: (Geometry | null)[]; multi: boolean; z: boolean }

const leaves = (g: Geometry): Exclude<Geometry, { type: 'GeometryCollection' }>[] => (g.type === 'GeometryCollection' ? g.geometries.flatMap(leaves) : [g]);
export const hasZ = (g: Geometry | null): boolean => {
  if (!g) return false;
  if (g.type === 'GeometryCollection') return g.geometries.some(hasZ);
  let c: unknown = g.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) && c.length > 2;
};

/** One part for each kind of geometry, for formats that hold one kind per layer. */
export function split(table: Table): Part[] {
  const parts = new Map<Family, Part>();
  const missing: number[] = [];
  table.geometries.forEach((g, row) => {
    const all = g ? leaves(g) : [];
    if (!all.length) return void missing.push(row);
    for (const family of FAMILIES) {
      const own = all.filter((x) => familyOf(x.type) === family);
      if (!own.length) continue;
      const part = parts.get(family) ?? { family, rows: [], geometries: [], multi: false, z: false };
      parts.set(family, part);
      const one = own.length === 1 ? own[0]! : {
        type: `Multi${SINGLE[family]}`, coordinates: own.flatMap((x) => (x.type.startsWith('Multi') ? x.coordinates : [x.coordinates])),
      } as Geometry;
      part.rows.push(row);
      part.geometries.push(one);
      part.multi ||= one.type.startsWith('Multi');
      part.z ||= hasZ(one);
    }
  });
  const out = FAMILIES.flatMap((f) => parts.get(f) ?? []);
  // A layer with some multipart shapes stores all as such, because GeoPackage allows one type.
  for (const p of out) if (p.multi) p.geometries = p.geometries.map((g) => (g && !g.type.startsWith('Multi') ? { type: `Multi${g.type}`, coordinates: [(g as { coordinates: unknown }).coordinates] } as Geometry : g));
  // Objects without a shape keep their attributes.
  if (missing.length) {
    if (!out.length) out.push({ family: 'points', rows: [], geometries: [], multi: false, z: false });
    out[0]!.rows.push(...missing);
    out[0]!.geometries.push(...missing.map(() => null));
  }
  return out;
}
/** The type that every geometry of a part is stored as, in the words of GDAL. */
export const wkbName = (p: Part) => `wkb${p.multi ? 'Multi' : ''}${SINGLE[p.family]}${p.z ? '25D' : ''}`;

export const ascii = (s: string) => s.replace(/[äöüÄÖÜ]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' })[c]!).replace(/ß/g, 'ss')
  .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\w]+/g, '_').replace(/^_+(?=.)|(?<=.)_+$/g, '') || 'feld';

const WORDS = new Set(('ADD ALTER AND AS ASC BETWEEN BY COLUMN CREATE DATE DELETE DESC DROP EXISTS FID FOR FROM GROUP IN INSERT INTO IS LIKE NOT NULL OBJECTID OR ORDER '
  + 'SELECT SET SHAPE SHAPE_AREA SHAPE_LENGTH TABLE UPDATE VALUES WHERE').split(' '));

/** Gives each column a name that the format allows and that no other column has. Upper and lower case count as the same. */
export function rename(columns: Column[], rule: 'gdb' | 'shp' | 'plain', reserved: string[] = []): Column[] {
  const max = rule === 'shp' ? 10 : 60;
  const taken = new Set(reserved.map((r) => r.toLowerCase()));
  const allowed = (s: string) => {
    if (rule === 'plain') return s;
    let n = rule === 'shp' ? ascii(s) : s.normalize('NFC').replace(/[^\p{L}\p{N}_]+/gu, '_');
    if (!/^\p{L}/u.test(n)) n = `F_${n.replace(/^_+/, '')}`;
    if (rule === 'gdb' && WORDS.has(n.toUpperCase())) n += '_';
    return n.slice(0, max);
  };
  // Names that already fit are given out first, so that they stay as they are.
  const out = new Map<Column, string>();
  const sources = new Set(columns.map((c) => c.source.toLowerCase()));
  const ordered = [...columns].sort((a, b) => Number(allowed(b.source) === b.source) - Number(allowed(a.source) === a.source));
  for (const c of ordered) {
    const base = allowed(c.source);
    let name = base;
    for (let i = 1; taken.has(name.toLowerCase()) || (i > 1 && sources.has(name.toLowerCase())); i++) name = `${rule === 'plain' ? base : base.slice(0, max - `_${i}`.length)}_${i}`;
    taken.add(name.toLowerCase());
    out.set(c, name);
  }
  return columns.map((c) => ({ ...c, name: out.get(c)! }));
}
export const renamed = (columns: Column[]) => columns.filter((c) => c.name !== c.source);

/** The start of a text that fits into so many bytes, without cutting a letter in two. */
export function fitBytes(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  let end = max;
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}
