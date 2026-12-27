import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import type { Feature, Geometry } from 'geojson';
import { DUCKDB_EXTENSIONS_URL, DUCKDB_URL, MAX_MAP_FEATURES, PREVIEW_ROWS } from '../../config.ts';
import { log } from '../../store/console.ts';
import { addVector, findLayer, vectorLayers } from '../../store/layers.ts';
import { useMap } from '../../store/map.ts';
import { errorText, setEngine } from '../../store/workspace.ts';
import type { RampName, VectorLayer, VectorRenderer, VectorStyle } from '../../types.ts';
import { addCog, zoomTo } from '../bridge.ts';
import { literal, parseStatement, quoteName, quoteText, splitStatements, type CallArgs } from './parse.ts';

interface Engine {
  db: AsyncDuckDB;
  conn: AsyncDuckDBConnection;
  worker: Worker;
}
let engine: Promise<Engine> | null = null;
let current: Engine | null = null;
let stopping = false;
/** Layer version held by each table. */
const synced = new Map<string, number>();
/** One statement at a time on the shared connection. */
let queue: Promise<unknown> = Promise.resolve();

export const startDuckDB = () => (engine ??= boot().catch((e: unknown) => {
  engine = null;
  setEngine('sql', 'error', errorText(e));
  throw e;
}));

async function boot(): Promise<Engine> {
  setEngine('sql', 'loading', 'Downloading DuckDB');
  const duckdb = await import('@duckdb/duckdb-wasm');
  const cdn = duckdb.getJsDelivrBundles();
  const own = (file: string) => (DUCKDB_URL ? `${DUCKDB_URL.replace(/\/?$/, '/')}${file}` : null);
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: own('duckdb-mvp.wasm') ?? cdn.mvp.mainModule, mainWorker: mvpWorker },
    eh: { mainModule: own('duckdb-eh.wasm') ?? cdn.eh!.mainModule, mainWorker: ehWorker },
  });
  const worker = new Worker(bundle.mainWorker!, { name: 'duckdb' });
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule);
  await db.open({
    query: { castBigIntToDouble: true, castDecimalToDouble: true, castTimestampToDate: true, castDurationToTime64: true },
  });
  const conn = await db.connect();
  setEngine('sql', 'loading', 'Loading the spatial extension');
  if (DUCKDB_EXTENSIONS_URL) await conn.query(`SET custom_extension_repository = ${quoteText(DUCKDB_EXTENSIONS_URL)}`);
  try {
    await conn.query('INSTALL spatial; LOAD spatial;');
  } catch (e) {
    throw new Error(`DuckDB started, but its spatial extension did not load: ${errorText(e)}`);
  }
  await conn.query(`
    CREATE SCHEMA IF NOT EXISTS geoai_map;
    CREATE OR REPLACE MACRO geoai_map.load_layer(layer) AS TABLE FROM query_table(layer);`);
  current = { db, conn, worker };
  synced.clear();
  setEngine('sql', 'ready', 'DuckDB ready, spatial loaded');
  return current;
}

/* ---------- Arrow → plain values ---------- */

function plain(value: unknown): unknown {
  if (value == null || typeof value !== 'object') return typeof value === 'bigint' ? Number(value) : value;
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace(/\.?0*Z$/, '');
  if (value instanceof Uint8Array) {
    const hex = Array.from(value.subarray(0, 24), (b) => b.toString(16).padStart(2, '0')).join('');
    return `0x${hex}${value.length > 24 ? '…' : ''}`;
  }
  const o = value as { toJSON?: () => unknown } & Iterable<unknown>;
  const json = typeof o.toJSON === 'function' ? o.toJSON() : value;
  if (Array.isArray(json)) return json.map(plain);
  if (json && typeof json === 'object') {
    return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, plain(v)]));
  }
  return json;
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  /** Index of the geometry column, or -1. Its values are GeoJSON text. */
  geometry: number;
}

/** Runs one statement through the cancellable path. */
async function send(sql: string): Promise<{ columns: string[]; types: string[]; rows: unknown[][] }> {
  const { conn } = await startDuckDB();
  if (stopping) throw new Error('Stopped.');
  const reader = await conn.send(sql, true);
  const rows: unknown[][] = [];
  let columns: string[] = [];
  let types: string[] = [];
  for await (const batch of reader) {
    if (stopping) throw new Error('Stopped.');
    columns = batch.schema.fields.map((f) => f.name);
    types = batch.schema.fields.map((f) => String(f.type));
    const vectors = columns.map((_, i) => batch.getChildAt(i)!);
    for (let r = 0; r < batch.numRows; r++) {
      rows.push(vectors.map((v, i) => {
        const value: unknown = v.get(r);
        // Arrow returns DATE and TIMESTAMP as epoch milliseconds.
        if (typeof value === 'number' && /^(Date|Timestamp)/.test(types[i]!)) return plain(new Date(value));
        return plain(value);
      }));
    }
  }
  if (!columns.length && reader.schema) columns = reader.schema.fields.map((f) => f.name);
  return { columns, types, rows };
}

async function select(sql: string): Promise<QueryResult> {
  const described = await send(`DESCRIBE ${sql}`);
  const at = described.columns.indexOf('column_type');
  const names = described.rows.map((r) => String(r[0]));
  const spatial = described.rows.flatMap((r, i) => (/^(GEOMETRY|POINT_2D|LINESTRING_2D|POLYGON_2D|BOX_2D)/.test(String(r[at])) ? [i] : []));
  if (!spatial.length) return { ...(await send(sql)), geometry: -1 };
  // Geometry has no Arrow form, so it travels as GeoJSON text.
  const replace = spatial.map((i) => {
    const q = quoteName(names[i]!);
    return `ST_AsGeoJSON(${q}::GEOMETRY)::VARCHAR AS ${q}`;
  });
  const result = await send(`SELECT * REPLACE (${replace.join(', ')}) FROM (${sql}\n) AS _q`);
  return { ...result, geometry: spatial[0]! };
}

/* ---------- Layers → tables ---------- */

async function copyLayer(layer: VectorLayer): Promise<void> {
  const { db, conn } = await startDuckDB();
  const table = quoteName(layer.table);
  const file = `${layer.id}.ndjson`;
  const lower = new Set<string>(['geom', '__g']);
  // Column names in SQL ignore case, so "Name" and "name" need separating.
  const rename = new Map(layer.fields.map(({ name }) => {
    let n = name || 'column';
    while (lower.has(n.toLowerCase())) n = `${n}_`;
    lower.add(n.toLowerCase());
    return [name, n];
  }));
  const lines = layer.data.features.map((f) => {
    const row: Record<string, unknown> = {};
    for (const [name, column] of rename) row[column] = f.properties?.[name] ?? null;
    row['__g'] = f.geometry ? JSON.stringify(f.geometry) : null;
    return JSON.stringify(row);
  });
  if (!lines.length) {
    await conn.query(`CREATE OR REPLACE TABLE ${table} (geom GEOMETRY)`);
    return;
  }
  await db.registerFileText(file, lines.join('\n'));
  try {
    await conn.query(`
      CREATE OR REPLACE TABLE ${table} AS
      SELECT * EXCLUDE (__g), ST_GeomFromGeoJSON(__g::VARCHAR) AS geom
      FROM read_json(${quoteText(file)}, format = 'newline_delimited', records = true,
                     sample_size = -1, maximum_object_size = 268435456)`);
  } finally {
    await db.dropFile(file);
  }
}

/** Copies the layers a script mentions, and refreshes the map state it can read. */
async function prepare(sql: string): Promise<void> {
  const { conn } = await startDuckDB();
  const text = sql.toLowerCase();
  const words = new Set(text.match(/[\p{L}\p{N}_]+/gu));
  for (const layer of vectorLayers()) {
    if (!words.has(layer.table) && !text.includes(layer.name.toLowerCase())) continue;
    if (synced.get(layer.table) !== layer.version) {
      setEngine('sql', 'running', `Copying ${layer.name}`);
      await copyLayer(layer);
      synced.set(layer.table, layer.version);
    }
    if (layer.name.toLowerCase() !== layer.table) {
      await conn.query(`CREATE OR REPLACE VIEW ${quoteName(layer.name)} AS FROM ${quoteName(layer.table)}`);
    }
  }
  const { bbox, drawn } = useMap.getState();
  const geometry = (g: Geometry) => `ST_GeomFromGeoJSON(${quoteText(JSON.stringify(g))})`;
  const last = drawn.at(-1)?.geometry;
  await conn.query(`
    CREATE OR REPLACE MACRO geoai_map.get_bbox() AS ST_MakeEnvelope(${bbox.join(', ')});
    CREATE OR REPLACE MACRO geoai_map.get_drawn_geometry() AS ${last ? geometry(last) : 'NULL::GEOMETRY'};
    CREATE OR REPLACE TABLE geoai_map.drawn_features (id INTEGER, geom GEOMETRY);
    ${drawn.length ? `INSERT INTO geoai_map.drawn_features VALUES ${drawn.map((f, i) => `(${i + 1}, ${geometry(f.geometry)})`).join(', ')};` : ''}`);
}

/* ---------- Results → map ---------- */

function toFeatures(r: QueryResult): Feature<Geometry | null>[] {
  return r.rows.map((row) => ({
    type: 'Feature',
    geometry: row[r.geometry] ? (JSON.parse(row[r.geometry] as string) as Geometry) : null,
    properties: Object.fromEntries(r.columns.flatMap((c, i) => (i === r.geometry ? [] : [[c, row[i]]]))),
  }));
}

function styleFrom(o: Record<string, unknown>): Partial<VectorStyle> {
  const style: Partial<VectorStyle> = {};
  if (typeof o['color'] === 'string') style.color = o['color'];
  if (typeof o['color_by'] === 'string') style.colorBy = o['color_by'];
  if (typeof o['cmap'] === 'string') style.ramp = o['cmap'] as RampName;
  if (typeof o['radius'] === 'number') style.radius = o['radius'];
  if (typeof o['line_width'] === 'number') style.lineWidth = o['line_width'];
  if (typeof o['fill_opacity'] === 'number') style.fillOpacity = o['fill_opacity'];
  if (typeof o['renderer'] === 'string') style.renderer = o['renderer'] as VectorRenderer;
  return style;
}

function show(r: QueryResult, name: string, options: Record<string, unknown>, zoom: boolean): void {
  if (r.rows.length > MAX_MAP_FEATURES) {
    log({ kind: 'info', text: `The result has ${r.rows.length.toLocaleString('en')} rows. The map shows the first ${MAX_MAP_FEATURES.toLocaleString('en')}. Filter or aggregate to see all of it.` });
  }
  const layer = addVector(
    { type: 'FeatureCollection', features: toFeatures({ ...r, rows: r.rows.slice(0, MAX_MAP_FEATURES) }) },
    { name, origin: 'sql', style: styleFrom(options) },
  );
  log({ kind: 'info', text: `Added ${layer.data.features.length.toLocaleString('en')} feature${layer.data.features.length === 1 ? '' : 's'} to the map as "${layer.name}".` });
  if (zoom && layer.bbox) zoomTo({ bbox: layer.bbox });
}

async function call(method: string, args: CallArgs): Promise<void> {
  const first = args.positional[0] ?? '';
  const named = args.named;
  const name = typeof named['name'] === 'string' ? named['name'] : null;
  switch (method.toLowerCase()) {
    case 'add_geojson': {
      const text = literal(first);
      const source = /^\s*(\(|select\b|with\b|from\b)/i.test(first) ? first
        : `FROM ${quoteName(typeof text === 'string' ? (findLayer(text)?.table ?? text) : String(text))}`;
      const r = await select(source);
      if (r.geometry < 0) throw new Error('add_geojson needs a geometry column, for example the geom column of a layer.');
      return show(r, name ?? 'Result', named, named['zoom'] === true);
    }
    case 'add_cog': {
      const urls = literal(first);
      return addCog({
        urls: (Array.isArray(urls) ? urls : [urls]).map(String), name: name ?? 'Image',
        bands: Array.isArray(named['bands']) ? (named['bands'] as number[]) : null, zoom: named['zoom'] === true,
        style: {
          ...(typeof named['cmap'] === 'string' ? { ramp: named['cmap'] as RampName } : {}),
          ...(typeof named['mode'] === 'string' ? { mode: named['mode'] as 'rgb' } : {}),
          ...(typeof named['vmin'] === 'number' && typeof named['vmax'] === 'number' ? { range: [named['vmin'], named['vmax']] as [number, number] } : {}),
        },
      }, 'sql');
    }
    case 'zoom_to':
      return zoomTo({ layer: String(literal(first)) });
    default:
      throw new Error(`geoai_map.${method} is not available with CALL. Use add_geojson, add_cog or zoom_to.`);
  }
}

/* ---------- Public API ---------- */

function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

/** Hides geometry JSON behind a short label in the console table. */
function forTable(r: QueryResult): unknown[][] {
  return r.rows.slice(0, PREVIEW_ROWS).map((row) =>
    row.map((v, i) => {
      if (i !== r.geometry || typeof v !== 'string') return v;
      return (JSON.parse(v) as Geometry).type;
    }),
  );
}

/** Runs a script from the editor. Every result with a geometry column becomes a layer. */
export function runSql(script: string): Promise<boolean> {
  return exclusive(async () => {
    stopping = false;
    await startDuckDB();
    setEngine('sql', 'running', 'Running');
    let sql = '';
    try {
      await prepare(script);
      for (sql of splitStatements(script)) {
        const s = parseStatement(sql);
        if (s.type === 'call') await call(s.method, s.args);
        else if (s.type === 'command') {
          const r = await send(s.sql);
          if (r.rows.length && !(r.columns.length === 1 && r.columns[0] === 'Count' && /^(create|drop|set|install|load)/i.test(s.sql))) {
            log({ kind: 'table', table: { columns: r.columns, rows: r.rows.slice(0, PREVIEW_ROWS), total: r.rows.length } });
          }
        } else {
          const r = await select(s.sql);
          log({ kind: 'table', title: s.layer?.name, table: { columns: r.columns, rows: forTable(r), total: r.rows.length } });
          if (r.geometry >= 0 && r.rows.length) show(r, s.layer?.name ?? 'Query result', s.layer?.options ?? {}, s.layer?.options['zoom'] === true);
        }
      }
      return true;
    } catch (e) {
      if (stopping) log({ kind: 'info', text: 'Stopped.' });
      else log({ kind: 'error', text: errorText(e), language: 'sql', code: sql || script });
      return false;
    } finally {
      stopping = false;
      if (current) setEngine('sql', 'ready', 'DuckDB ready');
    }
  });
}

/** For geoai_map.sql() in Python: the rows of the last statement, with geometry as GeoJSON. */
export function queryRows(script: string): Promise<{ columns: string[]; rows: unknown[][] }> {
  return exclusive(async () => {
    stopping = false;
    await prepare(script);
    let last: { columns: string[]; rows: unknown[][] } = { columns: [], rows: [] };
    for (const sql of splitStatements(script)) {
      const s = parseStatement(sql);
      if (s.type === 'call') await call(s.method, s.args);
      else if (s.type === 'command') last = await send(s.sql);
      else {
        const r = await select(s.sql);
        last = {
          columns: r.columns,
          rows: r.geometry < 0 ? r.rows : r.rows.map((row) => row.map((v, i) => (i === r.geometry && typeof v === 'string' ? (JSON.parse(v) as unknown) : v))),
        };
      }
    }
    if (current) setEngine('sql', 'ready', 'DuckDB ready');
    return last;
  });
}

/** Cancels the query. If it does not react within 1.5 s, DuckDB restarts. */
export function stopSql(): void {
  if (!current) return;
  const target = current;
  const busy = queue;
  stopping = true;
  void target.conn.cancelSent().catch(() => {});
  let done = false;
  void busy.then(() => (done = true));
  setTimeout(() => {
    if (done || current !== target) return;
    target.worker.terminate();
    current = null;
    engine = null;
    queue = Promise.resolve();
    synced.clear();
    stopping = false;
    setEngine('sql', 'idle', 'Starts on first run');
    log({ kind: 'info', text: 'DuckDB was restarted. Tables you created are gone; map layers are still available.' });
  }, 1500);
}

/** Reads a table file or URL into features. Used by the importer. */
export function readTable(
  source: File | string, kind: 'parquet' | 'csv',
): Promise<{ result: QueryResult; note: string | null }> {
  return exclusive(async () => {
    stopping = false;
    const { db } = await startDuckDB();
    const { DuckDBDataProtocol } = await import('@duckdb/duckdb-wasm');
    const path = typeof source === 'string' ? source : `import-${crypto.randomUUID()}.${kind}`;
    if (typeof source !== 'string') await db.registerFileHandle(path, source, DuckDBDataProtocol.BROWSER_FILEREADER, true);
    const from = `${kind === 'parquet' ? 'read_parquet' : 'read_csv'}(${quoteText(path)})`;
    try {
      setEngine('sql', 'running', 'Reading file');
      const info = await send(`DESCRIBE FROM ${from}`);
      const columns = info.rows.map((r) => ({ name: String(r[0]), type: String(r[1]) }));
      const limit = `LIMIT ${MAX_MAP_FEATURES + 1}`;
      const plan = kind === 'parquet' ? await parquetGeometry(path, columns) : csvGeometry(columns);
      const drop = plan.drop.map(quoteName).join(', ');
      const result = await select(`SELECT * EXCLUDE (${drop}), ${plan.expression} AS geom FROM ${from} ${limit}`);
      let note: string | null = null;
      if (result.rows.length > MAX_MAP_FEATURES) {
        result.rows.pop();
        note = `The file has more than ${MAX_MAP_FEATURES.toLocaleString('en')} rows, so only the first ${MAX_MAP_FEATURES.toLocaleString('en')} were added. Query the file in SQL to reach the rest.`;
      }
      return { result, note };
    } finally {
      if (typeof source !== 'string') await db.dropFile(path);
      setEngine('sql', 'ready', 'DuckDB ready');
    }
  });
}
export const resultFeatures = toFeatures;

type Column = { name: string; type: string };
const LAT = /^(lat|latitude|y|lat_dd|decimallatitude)$/i;
const LON = /^(lon|lng|long|longitude|x|lon_dd|decimallongitude)$/i;
const WKT = /^(wkt|geom|geometry|the_geom|wkt_geom)$/i;

function csvGeometry(columns: Column[]): { expression: string; drop: string[] } {
  const lat = columns.find((c) => LAT.test(c.name));
  const lon = columns.find((c) => LON.test(c.name));
  if (lat && lon) {
    const [x, y] = [quoteName(lon.name), quoteName(lat.name)];
    return { expression: `ST_Point(TRY_CAST(${x} AS DOUBLE), TRY_CAST(${y} AS DOUBLE))`, drop: [lat.name, lon.name] };
  }
  const wkt = columns.find((c) => WKT.test(c.name));
  if (wkt) return { expression: `ST_GeomFromText(${quoteName(wkt.name)})`, drop: [wkt.name] };
  throw new Error(`No coordinates found. The file needs latitude and longitude columns, or a WKT column. It has: ${columns.map((c) => c.name).join(', ')}.`);
}

async function parquetGeometry(path: string, columns: Column[]) {
  let name: string | undefined;
  let crs: { id?: { authority?: string; code?: number | string } } | null | undefined;
  const meta = await send(`SELECT decode(value) FROM parquet_kv_metadata(${quoteText(path)}) WHERE decode(key) = 'geo'`);
  if (meta.rows[0]) {
    const geo = JSON.parse(String(meta.rows[0][0])) as { primary_column: string; columns: Record<string, { crs?: typeof crs }> };
    name = geo.primary_column;
    crs = geo.columns[name]?.crs;
  }
  const column = columns.find((c) => c.name === name) ?? columns.find((c) => c.type.startsWith('GEOMETRY')) ?? columns.find((c) => WKT.test(c.name) && c.type === 'BLOB');
  if (!column) return csvGeometry(columns);
  let expression = quoteName(column.name);
  if (column.type === 'BLOB') expression = `ST_GeomFromWKB(${expression})`;
  const code = crs?.id?.code;
  if (code && !['4326', 'CRS84'].includes(String(code))) {
    expression = `ST_Transform(${expression}, ${quoteText(`${crs!.id!.authority ?? 'EPSG'}:${code}`)}, 'EPSG:4326', always_xy := true)`;
  }
  return { expression, drop: [column.name] };
}
