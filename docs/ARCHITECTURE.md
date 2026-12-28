# Architecture

GeoAI Workbench is a static web app. Everything in the core path runs in the browser tab, so hosting it costs nothing. A local FastAPI sidecar is optional and only serves models that are too heavy for WebAssembly.

```
┌──────────────────────────── browser tab ────────────────────────────┐
│ React UI                                                            │
│  chat │ map, with Monaco + console beneath │ layers · tools · STAC  │
│   │                       │                          │              │
│  agent (src/agent)        │                          │              │
│   ├ built-in commands     │                          │              │
│   ├ model, tool calls     │                          │              │
│   └ actions ─────── Zustand stores (layers, map, console) ──────────┤
│                         │                                           │
│              bridge (src/engine/bridge.ts)                          │
│        ┌────────────────┼─────────────────┬──────────────┐          │
│  Pyodide worker   DuckDB-WASM worker   Turf.js     cog://, ows://   │
│  geoai_map module spatial extension    (main)      geotiff.js       │
└────────┬────────────────┬─────────────────┬──────────────┬──────────┘
         │                │                 │              │
   optional sidecar   remote Parquet   STAC, vector   COG range reads
   localhost:8000     and CSV          tiles, places  (public buckets)
```

## How a chat message becomes a layer

1. `agent.ts` takes the message. With a model connected, it sends the message with the list of actions as tools and runs the calls the model returns, up to 14 rounds. Without one, `commands.ts` parses English and German requests into the same calls.
2. `actions.ts` holds the actions. Each one checks its arguments, reports progress and returns a short text for the person and data for the model. `run_python` waits for the person to allow it.
3. `places.ts` turns "here", "the drawn area", a layer name or a place name into an area. `osm.ts` reads the OpenStreetMap vector tiles for it, from the centre outwards, and joins polygons that tiles cut apart.
4. Long work is split into small steps (`toolSteps` in `geo/tools.ts`). `geo/pace.ts` decides when to let the browser draw and how often to refresh the growing layer, based on how long drawing takes on this computer.
5. The layers from before the message are kept, so Undo can restore them.

## How a request finds its data

1. `agent/commands.ts` brings a request into one form and splits off the place. A named place always sets the area. The map view counts only if no place is named.
2. Known kinds such as buildings come from OpenStreetMap. Everything else is looked up in the catalogue by whole words, with abbreviations (FFF, KBS) and small spelling mistakes.
3. `geoservices/find.ts` tries the canton first, then geodienste.ch and the Confederation. If nothing fits well, nothing is loaded and the chat offers choices.
4. `geo/provenance.ts` records the origin of each new layer and passes it on to results. AI in an input marks everything made from it.

## How a geoservice becomes a layer

1. `geoservices/catalog.ts` loads the weekly list of Swiss geoservices (Parquet, read with hyparquet) and searches it. `backgrounds.ts` holds the ready-made backgrounds, `ows.ts` reads the capabilities of any address.
2. A WMS or WMTS becomes a layer of kind `tiles`. `geoservices/tiles.ts` answers the `ows://` protocol: it asks for the picture in web mercator if the service has it. Otherwise it fetches the picture or tiles in the Swiss grid and draws them into the map tile with an affine transform, one per tile, or 64 per tile far out where the projections bend.
3. The background is a `tiles` layer with `background: true`. The layer store keeps one of them at the bottom.
4. `geoservices/wfs.ts` pages through a WFS, as GeoJSON where offered and GML otherwise. It converts coordinates by their size, because services mix up axis order and projection. The result is a normal vector layer.

## How the perimeter works

The perimeter is every shape drawn in one of the two perimeter modes. `store/perimeter.ts` turns it into an area and works out a selection for each visible vector layer, one object at a time. The layer store never changes: `layerInPerimeter` gives the map a copy with the selected objects, and `clipTile` cuts image tiles. Because of that, removing the perimeter restores everything, and Python, SQL and exports see full layers until someone keeps the selection as new layers.

`geo/perimeter.ts` holds the selection and the evaluation, without any state. `geo/statistics.ts` works out the figures for numbers: it tells rates from amounts by the name of the field, skips codes such as -1 that publishers use for withheld values, and picks the field to show first. `components/LayerReport.tsx` shows them, and `components/StatChart.tsx` draws the charts as SVG. `geoservices/asData.ts` finds the data behind a map image and accepts only the same dataset name or title from the same publisher. `geo/planar.ts` measures in LV95 inside Switzerland and on the ellipsoid elsewhere, because Turf's sphere is off by about 0.3 %.

## Principles

1. **One layer store.** The chat, Python, SQL, STAC, file import and Turf all write to the same layer store. The map is a projection of that store, and nothing else calls MapLibre to add data.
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
├── scripts/                  self-host the Pyodide, DuckDB and GDAL files, check the geoservices
├── src/
│   ├── main.tsx, App.tsx, index.css
│   ├── types.ts, config.ts
│   ├── i18n.ts, i18n.de.ts   interface texts; the English text is the key
│   ├── agent/                chat: commands, actions, places, OpenStreetMap loader
│   ├── store/                layers, map, workspace, settings
│   ├── engine/
│   │   ├── bridge.ts         geoai_map calls → stores
│   │   ├── run.ts            run and stop, for both languages
│   │   ├── python/           worker, client, geoai_map.py
│   │   └── sql/              DuckDB client, layer ↔ table sync
│   ├── geo/                  COG protocol, importers, Turf tools, pacing
│   │   └── export/           column types, GeoParquet and CSV writers, GDAL worker for the other formats
│   ├── geoservices/          WMS, WMTS and WFS: catalogue, capabilities, tiles, features
│   ├── stac/                 catalogs, search, URL signing
│   ├── ai/                   OpenAI-compatible client, instructions and context for the model
│   ├── samples/              the four templates and their data
│   └── components/           chat, map, toolbar, panels, editor, console
├── tests/                    unit tests and a browser test
└── backend/
    ├── Dockerfile, requirements*.txt
    └── app/                  FastAPI: health, indices, timeseries, segment, detect
```
