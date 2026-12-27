# GeoAI Workbench

A coding environment for geospatial work that runs in your browser. Write Python or SQL next to a live map, pull in Sentinel-2 and Landsat, and ask an AI copilot for help. There is no account, no map token and no server to pay for.

- **Python** runs in WebAssembly (Pyodide), with geopandas, shapely, scikit-learn, rasterio and matplotlib.
- **SQL** runs in DuckDB-WASM with the spatial extension. Every vector layer on the map is a table.
- **The map** is MapLibre GL with deck.gl on free basemaps. You can draw, measure, inspect and style.
- **Imagery** comes from public STAC catalogs (Earth Search and Planetary Computer) and is read straight from cloud-optimized GeoTIFFs.
- **The copilot** talks to Ollama on your computer or to any OpenAI-compatible API with your own key.
- **An optional backend** in Docker adds SAM segmentation, object detection, and NDVI and NDWI time series.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the parts fit together.

## Quick start

You need Node.js 22 or newer.

```bash
git clone https://github.com/leudavid99-ops/agentic-geospatial-platform.git
cd agentic-geospatial-platform
npm install
npm run dev
```

Open http://localhost:5173 and press Ctrl+Enter (Cmd+Enter on a Mac). The first run downloads Python or DuckDB, about 10 to 50 MB, and the browser caches it.

With Docker instead of Node:

```bash
docker compose up --build        # http://localhost:8080
```

## Samples

Open **Samples** in the toolbar.

| Sample | Language | What it does |
| --- | --- | --- |
| Area and buffer of a drawn shape | SQL | Measures the polygon you drew and adds a 500 m buffer |
| Sentinel-2 over the map view | Python | Finds a recent clear scene, shows it and computes NDVI |
| Spatial join and city clusters | Python | Joins cities to countries and clusters them |
| AI segmentation on the local backend | Python | Calls the optional backend, and explains how to start it when it is offline |

## The `geoai_map` module

In Python, `import geoai_map` first. Functions marked *await* need `await`, which works at the top level of a script.

| Python | |
| --- | --- |
| `get_bbox()` | The visible area as `[west, south, east, north]` |
| `get_drawn_geometry()`, `get_drawn_features()` | The last drawn shape, or all of them, as GeoJSON |
| `layers()` | Names of the vector layers |
| `load_layer(name, as_gdf=False)`, `load_gdf(name)` | A layer as GeoJSON or as a GeoDataFrame |
| `add_geojson(data, name, color=, color_by=, cmap=)` | Adds GeoJSON or a GeoDataFrame |
| `add_cog(url, name, bands=, vmin=, vmax=, cmap=)` | Shows a cloud-optimized GeoTIFF |
| `add_raster(array, bounds, crs=)` | Shows a numpy array |
| `zoom_to(layer_or_bbox)`, `remove_layer(name)` | |
| *await* `read_cog(url, bands=, bbox=, max_size=)` | Pixels as an array with their position |
| *await* `stac_search(collection=, bbox=, max_cloud=)` | Searches a STAC catalog |
| *await* `sql(query, as_df=False)` | Runs DuckDB SQL from Python |
| *await* `backend(path, **payload)`, `backend_available()` | The optional backend |

In SQL:

```sql
-- @layer Big cities color=#e6c477 zoom=true
SELECT name, geom FROM cities WHERE ST_Within(geom, geoai_map.get_bbox());

CALL geoai_map.add_cog('https://example.org/image.tif', name => 'Image');
CALL geoai_map.zoom_to('Big cities');
```

A result with a geometry column becomes a map layer. The `-- @layer` comment names and styles it. `geoai_map.get_drawn_geometry()`, `geoai_map.drawn_features` and `geoai_map.load_layer('name')` work too.

You can import `.geojson`, `.csv`, `.parquet`, `.tif` and zipped shapefiles by dropping them on the page. **Export** saves a layer as GeoJSON, the map as an image, or your scripts as a Jupyter notebook.

## AI copilot

Open the settings (gear icon) and pick a provider.

**Free and local, with Ollama.** Ollama must allow the address of the page:

```bash
ollama pull qwen2.5-coder:7b
OLLAMA_ORIGINS=http://localhost:5173 ollama serve
```

Quit the Ollama app first if it is already running. Replace the address with your own when you deploy. From an https page, Safari blocks calls to localhost, and Chrome may ask for permission to reach your local network.

**With your own key.** OpenRouter, Google Gemini, Groq, OpenAI, Anthropic and any other OpenAI-compatible server work. The key stays in this browser's local storage and goes only to the provider you chose. Local storage is not encrypted, so avoid saving a key on a shared computer. Scripts run in a separate worker that cannot read it.

With each message, the copilot sends the code in the open tab, the last error, the map area, and the names of your layers and columns with one example value per column. It does not send whole datasets. With Ollama, all of this stays on your computer.

## Optional GeoAI backend

```bash
docker compose --profile backend up --build
```

This starts the backend on http://localhost:8000, with NDVI and NDWI, time series and a classical segmentation that needs no model. To add SAM and object detection (several GB, plus model weights on first use):

```bash
INSTALL_ML=true docker compose --profile backend up --build
```

On Windows PowerShell, run `$env:INSTALL_ML="true"` first, then the command without the prefix.

To run it without Docker, use Python 3.12 or newer:

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt          # or requirements-ml.txt
uvicorn app.main:app --port 8000
```

| Endpoint | Does |
| --- | --- |
| `GET /health` | Status, and which features are installed |
| `POST /indices` | NDVI or NDWI for a bounding box from two bands |
| `POST /timeseries` | NDVI or NDWI per date from Sentinel-2, without cloudy pixels |
| `POST /segment` | Polygons from SAM, or from classical segmentation without it |
| `POST /detect` | Buildings, cars or ships with geoai-py. Needs aerial images of about 1 m per pixel or finer |

http://localhost:8000/docs lists every parameter. From a script:

```python
r = await geoai_map.backend("timeseries", index="ndvi", bbox=geoai_map.get_bbox(),
                            start="2026-05-01", end="2026-09-30")
for row in r["series"]:
    print(row["date"], row["mean"])
```

The backend only answers pages it knows. If you deploy the workbench and want to use your local backend with it, add the address:

```bash
ALLOWED_ORIGINS=https://my-workbench.pages.dev,http://localhost:5173 docker compose --profile backend up
```

It has no login, so keep it on your own computer. Docker Compose publishes it on 127.0.0.1 only.

## Deploy for free

The build is a folder of static files. The needed headers are already in `vercel.json` and `public/_headers`.

**Vercel.** Import the repository at https://vercel.com/new and press Deploy. Or run `npx vercel --prod`. The free Hobby plan is for personal, non-commercial use.

**Cloudflare Pages.** Create a Pages project from the repository, with build command `npm run build` and output directory `dist`. Or:

```bash
npm run build
npx wrangler pages deploy dist
```

**Anywhere else.** Upload `dist/`. If you can, send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`. With them, Stop interrupts a running Python script and keeps its variables. Without them, Stop restarts Python.

### Without a CDN

Pyodide and DuckDB load from jsDelivr and extensions.duckdb.org. To serve them yourself:

```bash
npm run vendor                 # about 180 MB into public/vendor
cp .env.example .env           # then uncomment the three /vendor/ lines
npm run build
```

DuckDB's 36 MB file is above the 25 MiB file limit of Cloudflare Pages, so use another host for this. Basemaps and imagery still need the internet.

## Development

```bash
npm run typecheck
npm test                                   # unit tests
npx playwright install chromium            # once
npm run build && npm run test:e2e          # real browser, live services
cd backend && pip install pytest httpx && python -m pytest
```

The browser tests include the backend when one is running.

## Limits

- Browser Python has one thread and at most 4 GB of memory. Packages with compiled code work only when Pyodide ships them.
- Remote files must allow cross-origin requests.
- Landsat pixels come from Planetary Computer with a free, anonymous, short-lived token that the app requests for you.
- `npm audit` reports two issues in `dompurify`, which Monaco Editor bundles. The only fix npm offers is an older Monaco.

## License and data

The code is [CC0 1.0](LICENSE), public domain. Libraries keep their own licenses. Sample cities and countries are from Natural Earth (public domain). Basemaps are © OpenStreetMap contributors, through OpenFreeMap, CARTO and OpenStreetMap, whose tile servers have usage policies for busy sites. Sentinel-2 images contain modified Copernicus data.
