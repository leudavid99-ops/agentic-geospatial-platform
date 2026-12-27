import type { Geometry, Position } from 'geojson';
import { parquetWriteBuffer } from 'hyparquet-writer';
import lv95 from './epsg2056.json';
import { hasZ, rename, type Table } from './table.ts';

const at = (p: Position) => p.join(' ');
const ring = (r: Position[]) => `(${r.map(at).join(', ')})`;
/** Well-known text, which every GIS and database reads. */
export function wkt(g: Geometry): string {
  if (g.type === 'GeometryCollection') return g.geometries.length ? `GEOMETRYCOLLECTION (${g.geometries.map(wkt).join(', ')})` : 'GEOMETRYCOLLECTION EMPTY';
  const name = `${g.type.toUpperCase()}${hasZ(g) ? ' Z' : ''}`;
  if (!g.coordinates.length) return `${g.type.toUpperCase()} EMPTY`;
  switch (g.type) {
    case 'Point': return `${name} (${at(g.coordinates)})`;
    case 'MultiPoint': return `${name} (${g.coordinates.map((p) => `(${at(p)})`).join(', ')})`;
    case 'LineString': return `${name} ${ring(g.coordinates)}`;
    case 'Polygon': case 'MultiLineString': return `${name} (${g.coordinates.map(ring).join(', ')})`;
    case 'MultiPolygon': return `${name} (${g.coordinates.map((p) => `(${p.map(ring).join(', ')})`).join(', ')})`;
  }
}

const CODE = { Point: 1, LineString: 2, Polygon: 3, MultiPoint: 4, MultiLineString: 5, MultiPolygon: 6, GeometryCollection: 7 } as const;
/** Little-endian ISO well-known binary. A third coordinate is kept, and missing ones count as 0 if others have it. */
export function wkb(geometry: Geometry): Uint8Array {
  const z = hasZ(geometry);
  let [buffer, n] = [new DataView(new ArrayBuffer(256)), 0];
  const room = (bytes: number) => {
    if (n + bytes <= buffer.byteLength) return;
    const next = new Uint8Array(Math.max(buffer.byteLength * 2, n + bytes));
    next.set(new Uint8Array(buffer.buffer, 0, n));
    buffer = new DataView(next.buffer);
  };
  const int = (v: number) => { room(4); buffer.setUint32(n, v, true); n += 4; };
  const real = (v: number) => { room(8); buffer.setFloat64(n, v, true); n += 8; };
  const position = (p: Position) => { real(p[0]!); real(p[1]!); if (z) real(p[2] ?? 0); };
  const line = (l: Position[]) => { int(l.length); l.forEach(position); };
  const write = (g: Geometry) => {
    room(1);
    buffer.setUint8(n++, 1);
    int(CODE[g.type] + (z ? 1000 : 0));
    switch (g.type) {
      case 'Point': return g.coordinates.length ? position(g.coordinates) : position([NaN, NaN, NaN]);
      case 'LineString': return line(g.coordinates);
      case 'Polygon': int(g.coordinates.length); return g.coordinates.forEach(line);
      case 'GeometryCollection': int(g.geometries.length); return g.geometries.forEach(write);
      default: {
        const type = g.type.slice(5) as 'Point';
        int(g.coordinates.length);
        (g.coordinates as Position[]).forEach((coordinates) => write({ type, coordinates }));
      }
    }
  };
  write(geometry);
  return new Uint8Array(buffer.buffer.slice(0, n) as ArrayBuffer);
}

const COLUMN = { text: 'STRING', int32: 'INT32', int64: 'INT64', real: 'DOUBLE', bool: 'BOOLEAN' } as const;

/** GeoParquet 1.1. */
export function toGeoParquet(table: Table): ArrayBuffer {
  const columns = rename(table.columns, 'plain');
  let geometry = 'geometry';
  while (columns.some((c) => c.name === geometry)) geometry += '_';
  const shapes = table.geometries.map((g) => g && wkb(g));
  const types = new Set(table.geometries.flatMap((g) => (g ? [`${g.type}${hasZ(g) ? ' Z' : ''}`] : [])));
  let box = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c: unknown[]): void => {
    if (typeof c[0] === 'number') {
      const [x, y] = c as [number, number];
      box = [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y)];
    } else for (const v of c) walk(v as unknown[]);
  };
  const visit = (g: Geometry): void => (g.type === 'GeometryCollection' ? g.geometries.forEach(visit) : walk(g.coordinates));
  for (const g of table.geometries) if (g) visit(g);
  const geo = {
    version: '1.1.0', primary_column: geometry,
    // Without a coordinate system the format means longitude and latitude.
    columns: { [geometry]: { encoding: 'WKB', geometry_types: [...types], ...(table.crs === 2056 ? { crs: lv95 } : {}), ...(Number.isFinite(box[0]) ? { bbox: box } : {}) } },
  };
  return parquetWriteBuffer({
    schema: [
      { name: 'root', num_children: columns.length + 1 },
      ...columns.map(({ name, type }) => ({
        name, repetition_type: 'OPTIONAL' as const,
        ...(type === 'text' ? { type: 'BYTE_ARRAY' as const, converted_type: 'UTF8' as const }
          : type === 'date' ? { type: 'INT32' as const, converted_type: 'DATE' as const } : { type: COLUMN[type] as 'INT32' }),
      })),
      { name: geometry, type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL' },
    ],
    columnData: [
      ...columns.map(({ name, type, values }) => ({
        name, data: type === 'date' ? values.map((v) => v && new Date(`${v as string}T00:00:00Z`)) : type === 'int64' ? values.map((v) => (v === null ? null : BigInt(v as number))) : values,
      })),
      { name: geometry, data: shapes, statistics: false },
    ],
    kvMetadata: [{ key: 'geo', value: JSON.stringify(geo) }],
    createdBy: 'GeoAI Workbench',
  });
}

/** Points get two or three columns with coordinates, other shapes one with well-known text. An empty field is no value, "" is an empty text. */
export function toCsv(table: Table, separator: ',' | ';'): string {
  const points = table.geometries.every((g) => !g || g.type === 'Point');
  const z = points && table.geometries.some(hasZ);
  const place = points ? [...(table.crs === 2056 ? ['E_LV95', 'N_LV95'] : ['longitude', 'latitude']), ...(z ? ['height'] : [])] : [table.crs === 2056 ? 'WKT_LV95' : 'WKT'];
  const columns = rename(table.columns, 'plain', place);
  const text = (v: string) => (v === '' || /["\r\n,;\t]|^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const lines = [[...columns.map((c) => text(c.name)), ...place].join(separator)];
  table.geometries.forEach((g, i) => {
    const row = columns.map(({ values }) => { const v = values[i]!; return v === null ? '' : typeof v === 'string' ? text(v) : String(v); });
    if (points) place.forEach((_, k) => row.push(g?.type === 'Point' && g.coordinates[k] !== undefined ? String(g.coordinates[k]) : ''));
    else row.push(g ? text(wkt(g)) : '');
    lines.push(row.join(separator));
  });
  // The mark at the start makes Excel read umlauts.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
