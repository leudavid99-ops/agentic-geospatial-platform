const env = import.meta.env;

/** Must match the `pyodide` devDependency; tests/unit/config.test.ts checks it. */
export const PYODIDE_VERSION = '314.0.8';

const absolute = (url: string) =>
  typeof location === 'undefined' ? url : new URL(url, location.origin).href;

export const PYODIDE_URL = absolute(
  env.VITE_PYODIDE_URL ?? `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`,
);

/**
 * The DuckDB .wasm files are about 36 MB, above the 25 MiB per-file limit of Cloudflare Pages, so
 * they load from jsDelivr unless VITE_DUCKDB_URL points at a copy you host.
 */
export const DUCKDB_URL: string | null = env.VITE_DUCKDB_URL ? absolute(env.VITE_DUCKDB_URL) : null;
export const DUCKDB_EXTENSIONS_URL: string | null = env.VITE_DUCKDB_EXTENSIONS_URL
  ? absolute(env.VITE_DUCKDB_EXTENSIONS_URL)
  : null;

export const DEFAULT_BACKEND_URL: string = env.VITE_BACKEND_URL ?? 'http://localhost:8000';

/** GDAL compiled for the browser, which writes the GIS formats. The .wasm is 28 MB, so it is not part of the build either. */
export const GDAL_VERSION = '2.8.1';
export const GDAL_URL: string = absolute(env.VITE_GDAL_URL ?? `https://cdn.jsdelivr.net/npm/gdal3.js@${GDAL_VERSION}/dist/package/`);

/** The weekly list of Swiss geoservices by David Oesch, https://github.com/davidoesch/geoservice_harvester_poc */
export const GEOSERVICES_URL: string = env.VITE_GEOSERVICES_URL
  ? absolute(env.VITE_GEOSERVICES_URL)
  : 'https://raw.githubusercontent.com/davidoesch/geoservice_harvester_poc/main/data/geoservices_CH.parquet';

/** Rows shown in the console table. The map receives every row, up to MAX_MAP_FEATURES. */
export const PREVIEW_ROWS = 500;
export const MAX_MAP_FEATURES = 250_000;
/** Above this many points, deck.gl draws the layer instead of MapLibre circles. */
export const DECK_POINT_THRESHOLD = 50_000;

export const BASEMAPS = [
  { id: 'dark', label: 'Dark', style: 'https://tiles.openfreemap.org/styles/dark' },
  { id: 'liberty', label: 'Streets', style: 'https://tiles.openfreemap.org/styles/liberty' },
  { id: 'positron', label: 'Light', style: 'https://tiles.openfreemap.org/styles/positron' },
  {
    id: 'carto-dark',
    label: 'Carto dark',
    style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  },
  {
    id: 'osm',
    label: 'OpenStreetMap',
    style: {
      version: 8 as const,
      sources: {
        osm: {
          type: 'raster' as const,
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© OpenStreetMap contributors',
        },
      },
      layers: [{ id: 'osm', type: 'raster' as const, source: 'osm' }],
    },
  },
  {
    id: 'none',
    label: 'No basemap',
    style: {
      version: 8 as const,
      sources: {},
      layers: [
        { id: 'bg', type: 'background' as const, paint: { 'background-color': '#1b303b' } },
      ],
    },
  },
] as const;
export type BasemapId = (typeof BASEMAPS)[number]['id'];
