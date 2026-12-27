/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_PYODIDE_URL?: string;
  readonly VITE_DUCKDB_URL?: string;
  readonly VITE_DUCKDB_EXTENSIONS_URL?: string;
  readonly VITE_BACKEND_URL?: string;
  readonly VITE_GEOSERVICES_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
