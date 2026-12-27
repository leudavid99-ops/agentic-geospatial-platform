# Architecture

GeoAI Workbench is a static web app. Everything in the core path runs in the browser tab, so hosting it costs nothing. A local FastAPI sidecar is optional and only serves models that are too heavy for WebAssembly.

```
┌──────────────────────────── browser tab ────────────────────────────┐
│ React UI                                                            │
│  toolbar · layers · STAC · files │ Monaco + console │ map │ copilot │
│        │                │                  │              │         │
│        └────────── Zustand stores (layers, map, console) ─┘         │
│                         │                                           │
│              bridge (src/engine/bridge.ts)                          │
│        ┌────────────────┼─────────────────┬──────────────┐          │
│  Pyodide worker   DuckDB-WASM worker   Turf.js     cog:// protocol  │
│  geoai_map module spatial extension    (main)      geotiff.js       │
└────────┬────────────────┬─────────────────┬──────────────┬──────────┘
         │                │                 │              │
   optional sidecar   remote Parquet    STAC APIs     COG range reads
   localhost:8000     and CSV           (public)      (public buckets)
```

## Principles

1. **One layer store.** Python, SQL, STAC, file import and Turf all write to the same layer store. The map is a projection of that store, and nothing else calls MapLibre to add data.
2. **`geoai_map` is synchronous for reads.** Before each run the app sends the Python worker the current bbox, drawn shapes and any changed layers. `get_bbox()` and `load_layer()` then answer without a round trip, so scripts need no `await` for them.
3. **Every vector layer is a SQL table.** Before a query runs, layers named in it are registered in DuckDB with a `geom` column. A result with a geometry column returns to the map as a layer.
4. **COGs are read by range request.** A custom `cog://` protocol picks an overview, reads one window per tile and reprojects it in the browser. No tile server is involved.
5. **Cross-origin isolation is an upgrade, not a requirement.** COOP/COEP headers allow a running Python script to be interrupted. Without them, Stop restarts the Python worker instead.

## Directory structure

```
geoai-workbench/
├── index.html
├── package.json
├── vite.config.ts            dev server, COOP/COEP headers, chunking
├── tsconfig.json
├── vercel.json               headers for Vercel
├── public/_headers           headers for Cloudflare Pages and Netlify
├── Dockerfile, nginx.conf    self-hosted frontend
├── docker-compose.yml        frontend, plus the sidecar under a profile
├── scripts/vendor.mjs        optional: self-host the Pyodide and DuckDB files
├── src/
│   ├── main.tsx, App.tsx, index.css
│   ├── types.ts, config.ts
│   ├── store/                layers, map, workspace, settings
│   ├── engine/
│   │   ├── bridge.ts         geoai_map calls → stores
│   │   ├── run.ts            run and stop, for both languages
│   │   ├── python/           worker, client, geoai_map.py
│   │   └── sql/              DuckDB client, layer ↔ table sync
│   ├── geo/                  COG protocol, importers, exporters, Turf tools
│   ├── stac/                 catalogs, search, URL signing
│   ├── ai/                   OpenAI-compatible client, context, prompts
│   ├── samples/              the four templates and their data
│   └── components/           toolbar, panels, editor, console, map, copilot
├── tests/                    unit tests and a browser test
└── backend/
    ├── Dockerfile, requirements*.txt
    └── app/                  FastAPI: health, indices, timeseries, segment, detect
```
