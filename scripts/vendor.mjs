/**
 * Copies Pyodide, DuckDB-WASM and GDAL into public/vendor, so that a deployment needs no CDN.
 *
 *   npm run vendor                   the packages that the samples use
 *   npm run vendor -- xarray scipy   and more Pyodide packages
 *
 * Then set the VITE_*_URL values listed in .env.example and build.
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const PACKAGES = ['numpy', 'pandas', 'geopandas', 'shapely', 'pyproj', 'scikit-learn', 'rasterio', 'matplotlib'];
// The DuckDB version inside duckdb-wasm. `SELECT version()` in the SQL editor shows it.
const DUCKDB_VERSION = 'v1.5.4';
const EXTENSIONS = ['spatial', 'parquet', 'json', 'icu', 'httpfs'];

const root = new URL('../', import.meta.url);
const out = new URL('public/vendor/', root);
const modules = new URL('node_modules/', root);

async function download(url, target, sha256) {
  const existing = await readFile(target).catch(() => null);
  const matches = (bytes) => !sha256 || createHash('sha256').update(bytes).digest('hex') === sha256;
  if (existing && sha256 && matches(existing)) return;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matches(bytes)) throw new Error(`${url} does not match its checksum`);
  await mkdir(new URL('./', target), { recursive: true });
  await writeFile(target, bytes);
  console.log(`${(bytes.length / 1e6).toFixed(1).padStart(6)} MB  ${target.pathname.slice(out.pathname.length)}`);
}

// Pyodide itself comes from npm, its packages from jsDelivr.
const pyodide = new URL('pyodide/', out);
await mkdir(pyodide, { recursive: true });
for (const file of ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) {
  await cp(new URL(`pyodide/${file}`, modules), new URL(file, pyodide));
}
const { version } = JSON.parse(await readFile(new URL('pyodide/package.json', modules), 'utf8'));
const lock = JSON.parse(await readFile(new URL('pyodide-lock.json', pyodide), 'utf8'));
const wanted = new Set();
const add = (name) => {
  const key = name.toLowerCase().replaceAll('_', '-');
  if (wanted.has(key)) return;
  if (!lock.packages[key]) throw new Error(`Pyodide ${version} has no package named ${name}`);
  wanted.add(key);
  lock.packages[key].depends.forEach(add);
};
[...PACKAGES, ...process.argv.slice(2)].forEach(add);
for (const key of wanted) {
  const { file_name, sha256 } = lock.packages[key];
  await download(`https://cdn.jsdelivr.net/pyodide/v${version}/full/${file_name}`, new URL(file_name, pyodide), sha256);
}

const duckdb = new URL('duckdb/', out);
await mkdir(duckdb, { recursive: true });
for (const file of ['duckdb-eh.wasm', 'duckdb-mvp.wasm']) {
  await cp(new URL(`@duckdb/duckdb-wasm/dist/${file}`, modules), new URL(file, duckdb));
}
for (const name of EXTENSIONS) {
  const path = `${DUCKDB_VERSION}/wasm_eh/${name}.duckdb_extension.wasm`;
  await download(`https://extensions.duckdb.org/${path}`, new URL(`duckdb-extensions/${path}`, out));
}
const gdal = new URL('gdal/', out);
await mkdir(gdal, { recursive: true });
for (const file of ['gdal3WebAssembly.wasm', 'gdal3WebAssembly.data']) {
  await cp(new URL(`gdal3.js/dist/package/${file}`, modules), new URL(file, gdal));
}
console.log('Done. Set the VITE_*_URL values from .env.example, then run npm run build.');
