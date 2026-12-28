# GeoAI Workbench

Write what you need, and watch the data arrive on the map. GeoAI Workbench is a chat next to a live map that loads, buffers and intersects geodata in your browser. There is no account, no map token and no server to pay for. The interface is in English and German.

![The chat has loaded the buildings and rivers of Zurich and intersected them](docs/screenshot.png)

- **The chat** loads OpenStreetMap data, boundaries, satellite images and files, and runs the analysis. Common requests work without any AI. With Ollama or your own API key you can write freely.
- **The map** is MapLibre GL with deck.gl on free basemaps. Layers grow on it while they load. You can draw, measure, inspect and style.
- **Python and SQL** are one click away under **Code**: geopandas, shapely, scikit-learn, rasterio and matplotlib in WebAssembly (Pyodide), and DuckDB with its spatial extension. Every vector layer is a table.
- **Imagery** comes from public STAC catalogs (Earth Search and Planetary Computer) and is read straight from cloud-optimized GeoTIFFs.
- **Maps and data of the Swiss cantons** come from their own WMS, WMTS, WFS and OGC API Features services, as background maps, layers or data. Any other service works by address.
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

Open http://localhost:5173 and click one of the examples in the chat.

With Docker instead of Node:

```bash
docker compose up --build        # http://localhost:8080
```

## What you can write

These work without AI, in English and German:

| Request | What happens |
| --- | --- |
| Load all buildings in Bern | Loads OpenStreetMap objects for a place |
| Load rivers and buildings here, buffer the rivers by 100 m and intersect the buildings with the buffer | Several steps in one message. "Here" is the visible map |
| Lade Restaurants und Bahnhöfe hier, dann zeige Restaurants im Umkreis von 300 m um Bahnhöfe | Selects by distance |
| Clip the roads to the drawn area | Uses the shape you drew |
| How many schools are there here? | Loads and counts |
| Count the schools per district | Counts points in the polygons of a layer |
| Show the boundary of Zurich | Adds the outline of a place |
| Show NDVI for the map view | Finds the clearest recent Sentinel-2 image |
| Zeige das Orthofoto vom Kanton Zürich | Sets a cantonal map as the background |
| Lade die Haltestellen vom Kanton Zürich als Daten | Loads a cantonal WFS as a layer you can analyze |
| Color the buildings by height, hide the rivers | Styles layers |

OpenStreetMap kinds include buildings, roads, railways, paths, rivers, lakes, forests, parks, farmland, schools, hospitals, restaurants, shops, stations and stops. `src/agent/osmKinds.ts` has the full list. A request covers up to a large city; for bigger areas, small objects are left out, and the answer says so.

Each step shows its progress and result. **Undo** restores the layers from before a request. The same analysis tools are available as a form under **Tools**.

### Connect an AI model

Without a model, the chat understands requests like the ones above and says so when it does not understand. A model adds free wording, follow-up questions, filters and code. Open the settings (gear icon) and pick a provider. The model must support tool calling.

**Free and local, with Ollama.** Ollama must allow the address of the page:

```bash
ollama pull qwen3
OLLAMA_ORIGINS=http://localhost:5173 ollama serve
```

Quit the Ollama app first if it is already running. Replace the address with your own when you deploy. From an https page, Safari blocks calls to localhost, and Chrome may ask for permission to reach your local network.

**With your own key.** OpenRouter, Google Gemini, Groq, OpenAI, Anthropic and any other OpenAI-compatible server work. The key stays in this browser's local storage and goes only to the provider you chose. Local storage is not encrypted, so avoid saving a key on a shared computer. Scripts run in a separate worker that cannot read it.

The model can load data and run the analysis tools by itself. Before it runs Python, it shows you the code and waits for your click.

## Perimeter of a project

For a new site, an area development or a building project, open **Tools** and draw a **Perimeter** as a polygon or rectangle. You can draw several areas, move the corners later, or use shapes you have already drawn.

- **Only what is inside is shown.** Data layers, map images and satellite images end at the perimeter, and the map around it is dimmed or hidden. The background map stays for orientation. The layers themselves are not changed, so removing the perimeter brings everything back.
- **You decide what happens at the edge**: cut objects, show them whole if they reach into the perimeter, or show only objects fully inside.
- **The evaluation** lists for each visible data layer the number of objects, the area with its share of the perimeter, or the length. A chart appears right after drawing, for the attribute the dataset is most likely about, and you can choose another one.
- **Charts and figures** cover only the area. Categories, such as the type of zone, get a bar each. Numbers get a distribution or one bar per object, with average, median and range, and the average of all loaded objects for comparison. A chart can be saved as an image.
- **Rates are averaged, amounts are added up.** A share such as the percentage of senior citizens is never summed. Its average is weighted by the area inside, or by the number of residents if the dataset has it, and you can change that. Without residents it is an average over the objects, not over people. Amounts of objects cut at the edge count in proportion to their size inside, which makes the sum an estimate. Values withheld for privacy are left out and counted separately.
- **Map images have no values.** If the publisher offers the same dataset as data, one button loads it and evaluates it.
- **Keep the result** as new layers, or save the evaluation as CSV.

In the chat, "Load all buildings in the perimeter" loads data for that area. Swiss areas and lengths are measured in LV95, all others on the WGS84 ellipsoid. Python and SQL see the full layers; keep the selection as new layers to work with it there.

## Origin, metadata and color of a layer

Every layer says what it is, in the chat answer and in the layer list:

| Label | Meaning |
| --- | --- |
| Official, unchanged | From a canton, the Confederation, geodienste.ch or a city, with shape and attributes as published. "Selection" is added when only some of the objects are loaded. |
| Open data | Public but not official, such as OpenStreetMap and satellite images |
| Processed, no AI | Calculated here, such as a buffer, an intersection or a query |
| Processed with AI | A model took part, an AI model wrote the code, or an input was already processed with AI |
| Own data, Outside service | Your files, and addresses whose publisher the app does not know |

For Python, the app recognizes AI by the packages the code uses and by calls to the segmentation backend. It cannot see into other code. The info button opens the page of exactly this dataset on geocat.ch, the national catalogue. The document button beside it opens the detailed description by the publisher, such as the canton's own metadata page, or all fields of the geocat.ch entry if the publisher has no such page. The app finds the entry by layer name, download address or title. If no entry clearly belongs to the layer, the info button opens a search instead. Click the color swatch to set a color by eye, by RGB or by hex code, also for single categories.

## Geoservices of the Swiss cantons

There are three ways to them:

- **The basemap menu** on the map lists ready-made backgrounds: aerial photos and base maps of the cantons that publish them, and the national maps of swisstopo for all others.
- **Geoservices**, next to Layers, searches about 44,000 layers of all 26 cantons, the Confederation, geodienste.ch and some cities. Use a WMS or WMTS as **Background** or **Layer**, and load a WFS as data, for the whole canton you chose or else for the visible area. The same panel opens the address of any WMS, WMTS or WFS.
- **The chat**: "Zeige die Gefahrenkarte vom Kanton Uri", "Lade Fruchtfolgeflächen vom Kanton Zürich als Daten", or an address with "als Hintergrund". "Lade" prefers data, "Zeige" a map image.

Services in the Swiss grid (LV95 and LV03) are drawn onto the web map in the browser. WFS data becomes a normal layer, so buffers, overlays and SQL work on it. Click a WMS layer to read its values.

Tested from a server abroad, with maps loading in the browser: AI, AR, BS (without the aerial photo), FR, GL, LU, NW, OW, SH, SZ, TI, UR, VD, ZH and swisstopo. BE, BL, GE, GR, JU, NE, SG, SO, TG, VS, ZG, AG and geodienste.ch refuse connections from there, so they are untested. To see which backgrounds your own connection can use, run `npm run check:geoservices`. The app loads services straight from the canton, without a proxy, so a service that does not allow access from browsers cannot be shown.

Basel-Stadt is moving its datasets from the WFS to a new service, [OGC API Features](https://api.geo.bs.ch/ogc/v1/wfs3/). The app asks it directly for its datasets, so new ones appear in the search and in the chat without an update. Any other OGC API Features works by address. The service in Basel gives coordinates in WGS 84 only. If they are rounded, the app says to what size, and it switches to LV95 by itself once the service offers it. This part was tested with a QGIS Server, which the canton uses too, because api.geo.bs.ch refuses connections from the test server. Check it with `npm run check:geoservices`.

The list of all other layers is [geoservice_harvester_poc](https://github.com/davidoesch/geoservice_harvester_poc) by David Oesch, updated weekly and loaded when you first search. Set `VITE_GEOSERVICES_URL` to use your own copy.

### What leaves your browser

- **Place names** you mention go to Nominatim (OpenStreetMap) or, if that fails, Photon (komoot).
- **The chat** goes to a model only if you connect one: your messages, the script in the open editor tab, the last error, the map area, the names of your layers and columns with an example value, and the results of each step, including the first rows of a query. Whole datasets are not sent. With Ollama, all of this stays on your computer.
- **Geoservices** receive the map area you look at, straight from your browser.
- Everything else is computed in the browser.

## Code

**Code** opens the editor beneath the map. Press Ctrl+Enter (Cmd+Enter on a Mac) to run. The first run downloads Python or DuckDB, about 10 to 50 MB, and the browser caches it. **Scripts** has your saved scripts and these samples:

| Sample | Language | What it does |
| --- | --- | --- |
| Area and buffer of a drawn shape | SQL | Measures the polygon you drew and adds a 500 m buffer |
| Sentinel-2 over the map view | Python | Finds a recent clear scene, shows it and computes NDVI |
| Spatial join and city clusters | Python | Joins cities to countries and clusters them |
| AI segmentation on the local backend | Python | Calls the optional backend, and explains how to start it when it is offline |

### The `geoai_map` module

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

You can import `.geojson`, `.csv`, `.parquet`, `.tif` and zipped shapefiles by dropping them on the page. **Export** saves a layer in one of the formats below, the map as an image, or your scripts as a Jupyter notebook.

### Export formats

Choose **Export**, then **Export a layer**, or write "Exportiere die Gebäude als GeoPackage" in the chat. Layers in Switzerland are saved in LV95 (EPSG:2056) unless you choose WGS 84.

| Format | Good for | What it cannot hold |
| --- | --- | --- |
| GeoPackage | QGIS, ArcGIS and most other programs | Points, lines and areas in one layer. They become separate layers. |
| File Geodatabase | ArcGIS, as a zipped `.gdb` folder | As GeoPackage. Yes and no become 1 and 0, dates get a time, spaces in field names become `_`. |
| GeoParquet | Python, DuckDB, data platforms | |
| FlatGeobuf | Reading over the web | Two field names that differ only in upper and lower case |
| GeoJSON | Web maps | Always longitude and latitude |
| Shapefile | Older programs | Field names over 10 characters, texts over 254 bytes, empty texts. The original names are in `field_names.csv`. |
| CSV | Excel | Field types and the coordinate system. Points get coordinate columns, other shapes well-known text. |

After each export, the app lists what changed in this file. KML and DXF are left out because they lose attributes or their types. The app opens GeoPackage, File Geodatabase, FlatGeobuf and Shapefile files again and counts the objects before it hands them over. The files were also compared with their layers in GDAL 3.12 and GeoPandas, but not in ArcGIS itself.

GeoPackage, File Geodatabase, FlatGeobuf and Shapefile are written by [GDAL](https://gdal.org) in the browser ([gdal3.js](https://github.com/bugra9/gdal3.js), LGPL), about 40 MB on first use. No data leaves the browser.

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

Pyodide, DuckDB and GDAL load from jsDelivr and extensions.duckdb.org. To serve them yourself:

```bash
npm run vendor                 # about 220 MB into public/vendor
cp .env.example .env           # then uncomment the four /vendor/ lines
npm run build
```

DuckDB's 36 MB file is above the 25 MiB file limit of Cloudflare Pages, so use another host for this. Basemaps and imagery still need the internet.

## Development

```bash
npm run typecheck
npm test                                   # unit tests
npx playwright install chromium            # once
npm run build && npm run test:e2e          # real browser, live services
npm run check:geoservices                  # which cantonal services answer
cd backend && pip install pytest httpx && python -m pytest
```

The browser tests include the backend when one is running.

## Limits

- OpenStreetMap objects are read from OpenFreeMap's vector tiles. They are precise to well under a metre at street level, but carry only basic attributes, such as name, class and building height. Tiles split long lines, so the app reports lengths instead of counting lines.
- Distances in *near* and *buffer* are computed on a local plane, which suits areas up to the size of a region.
- Browser Python has one thread and at most 4 GB of memory. Packages with compiled code work only when Pyodide ships them.
- Remote files must allow cross-origin requests.
- A WFS layer stops at 150,000 objects or 2 million corner points. Curves in GML become straight pieces between their given points. Swiss coordinates are converted with the standard formula, which is accurate to about a metre.
- Landsat pixels come from Planetary Computer with a free, anonymous, short-lived token that the app requests for you.
- `npm audit` reports two issues in `dompurify`, which Monaco Editor bundles. The only fix npm offers is an older Monaco.

## License and data

The code is [CC0 1.0](LICENSE), public domain. Libraries keep their own licenses. Sample cities and countries are from Natural Earth (public domain). Basemaps are © OpenStreetMap contributors, through OpenFreeMap, CARTO and OpenStreetMap, whose tile servers have usage policies for busy sites. The same goes for the public [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) and [Photon](https://photon.komoot.io) place search. Data you load from OpenStreetMap is under the [ODbL](https://www.openstreetmap.org/copyright), so credit it when you publish results. Sentinel-2 images contain modified Copernicus data. Maps and data from geoservices are under the terms of their publisher, whom the map names in the corner.
