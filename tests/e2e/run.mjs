/**
 * Browser tests against the real services. Build first: npm run build && npm run test:e2e
 * Pass names to run some of them: npm run test:e2e -- imports chat
 */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { ask, clear, layerNames, open, openCode, openPanel, run, sample, serve, setCode, URL_ } from './harness.mjs';

const fixture = (name) => new URL(`../fixtures/${name}`, import.meta.url).pathname;
const has = async (page, name) => {
  for (let i = 0; i < 50 && !(await layerNames(page)).includes(name); i++) await page.waitForTimeout(200);
  const names = await layerNames(page);
  assert(names.includes(name), `layer "${name}" missing from ${names}`);
};
const pick = (page, label) => page.getByRole('button', { name: label, exact: true }).click();
/** Clicks at a fraction of the map canvas. */
const clickMap = async (page, x, y) => {
  const b = await page.locator('.maplibregl-canvas').first().boundingBox();
  await page.mouse.move(b.x + b.width * x, b.y + b.height * y, { steps: 3 });
  await page.waitForTimeout(80);
  await page.mouse.click(b.x + b.width * x, b.y + b.height * y);
  await page.waitForTimeout(120);
};
/** Degrees to the Swiss grid, exact to a metre, with the formula of swisstopo. */
const lv95 = ([lng, lat]) => {
  const [a, b] = [(lng * 3600 - 26782.5) / 1e4, (lat * 3600 - 169028.66) / 1e4];
  return [2600072.37 + 211455.93 * a - 10938.51 * a * b - 0.36 * a * b * b - 44.54 * a ** 3, 1200147.07 + 308807.95 * b + 3745.25 * a * a + 76.63 * b * b - 194.56 * a * a * b + 119.79 * b ** 3];
};
/** Like the real service of Basel-Stadt, which refuses GeoJSON for anything but features. */
const refused = (route, url) => {
  const bad = !url.pathname.endsWith('/items') && /geo\+json/.test(route.request().headers()['accept'] ?? '');
  if (bad) void route.fulfill({ status: 400, json: [{ code: 'Bad request error', description: 'Unsupported Content-Type: GEOJSON' }], headers: { 'access-control-allow-origin': '*' } });
  return bad;
};
const shoot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

const tests = {
  async samples({ page }) {
    await openCode(page);
    await page.locator('.monaco-editor').first().click();
    let r = await run(page, { shortcut: true });
    assert(r.ok && r.text.includes('The map shows'), r.text);
    await has(page, 'Map center');

    // Draw a polygon, then run the SQL sample on it.
    await pick(page, 'Draw a polygon');
    for (const [x, y] of [[0.35, 0.35], [0.65, 0.35], [0.65, 0.65], [0.35, 0.65], [0.35, 0.65]]) await clickMap(page, x, y);
    await page.keyboard.press('Enter');
    const measured = await page.getByTestId('measure').innerText();
    assert.match(measured, /km², perimeter .* km/);
    await clear(page);
    await sample(page, 'Area and buffer');
    r = await run(page);
    assert(r.ok, r.text);
    const drawnArea = Number(/EPSG:32632\s+([\d.]+)/.exec(r.text)[1]);
    const turfArea = Number(/([\d.,]+) km²/.exec(measured)[1].replace(',', ''));
    assert(Math.abs(drawnArea / turfArea - 1) < 0.01, `SQL ${drawnArea} km², Turf ${turfArea} km²`);
    await has(page, 'Buffer 500 m');
    await shoot(page, 'drawn');

    await page.route('http://localhost:8000/**', (route) => route.abort()); // even if one is running
    await clear(page);
    await sample(page, 'AI segmentation');
    r = await run(page);
    assert(r.ok && r.text.includes('backend is offline'), r.text);
  },

  async clusters({ page }) {
    await sample(page, 'Spatial join');
    await has(page, 'Cities');
    const r = await run(page);
    assert(r.ok, r.text);
    assert.match(r.text, /\d+ of 1251 cities matched a country/);
    assert.match(r.text, /name_country/);
    await has(page, 'Cluster areas');
    await page.waitForTimeout(1500);
    await shoot(page, 'clusters');
  },

  /** Needs the backend: docker compose --profile backend up */
  async backend({ page }) {
    const online = await fetch('http://localhost:8000/health').then((r) => r.ok, () => false);
    if (!online) return console.log('skip backend: nothing answers on http://localhost:8000');
    await sample(page, 'AI segmentation');
    let r = await run(page);
    assert(r.ok, r.text);
    assert.match(r.text, /[1-9]\d* segments, method: (sam|classical)/);
    await has(page, 'Segments');
    await page.waitForTimeout(3000);
    await shoot(page, 'backend');
    await clear(page);
    await setCode(page, 'python', `import geoai_map
r = await geoai_map.backend("timeseries", index="ndvi", bbox=[8.5, 47.35, 8.53, 47.37], start="2026-06-01", end="2026-06-30", max_items=2)
print([row["mean"] > 0 for row in r["series"]])
await geoai_map.backend("detect", image="https://example.org/a.tif", bbox=[0, 0, 1, 1])`);
    r = await run(page);
    assert(r.text.includes('[True, True]'), r.text);
    assert(!r.ok && r.text.includes('INSTALL_ML=true') || r.text.includes('Could not read'), r.text);
  },

  async sentinel({ page }) {
    await sample(page, 'Sentinel-2 over');
    const r = await run(page);
    assert(r.ok, r.text);
    assert.match(r.text, /Mean NDVI in view: 0\.\d+/);
    await page.waitForTimeout(3000);
    await shoot(page, 'sentinel');
  },

  async stac({ page }) {
    await openPanel(page, 'Imagery');
    await page.getByRole('button', { name: 'Search the map view' }).click();
    await page.getByTestId('scene').first().waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Insert Python code' }).first().click();
    await page.getByLabel('Show as').selectOption('ndvi');
    await page.getByRole('button', { name: 'Add to map' }).first().click();
    await openPanel(page, 'Layers');
    await page.getByTestId('layer').first().waitFor({ timeout: 40_000 });
    assert.match((await layerNames(page))[0], /^NDVI \d{4}-\d\d-\d\d/);
    await page.waitForTimeout(5000);
    await clickMap(page, 0.5, 0.45);
    await page.locator('.inspect').waitFor({ timeout: 20_000 });
    assert.match(await page.locator('.inspect').innerText(), /Band 1[\s\S]*\(a − b\)/);
    await shoot(page, 'stac');
    // Landsat needs signed URLs from the other catalog.
    await openPanel(page, 'Imagery');
    await page.getByLabel('Dataset').selectOption('landsat-pc');
    await page.getByLabel(/Cloud cover/).fill('80');
    await page.getByRole('button', { name: 'Search the map view' }).click();
    await page.getByText(/^L[CO]0/).first().waitFor({ timeout: 30_000 });
  },

  async imports({ page }) {
    const files = ['cities.csv', 'cities_wkt.csv', 'cities_lv95.parquet', 'zones.geojson', 'zones_shp.zip', 'ramp.tif'];
    await page.getByRole('banner').getByRole('button', { name: 'Import data' }).click();
    await page.getByTestId('file-input').setInputFiles(files.map(fixture));
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 60_000 });
    const names = await layerNames(page);
    for (const f of files) assert(names.includes(f.replace(/\.\w+$/, '')), `${f} missing from ${names}`);
    await page.waitForTimeout(1500);
    await shoot(page, 'imports');

    // Reprojected files must land in the same place as the plain ones.
    await setCode(page, 'sql', `
      SELECT round(max(ST_Distance_Sphere(a.geom, b.geom)), 1) AS off_m, count(*) AS n
      FROM cities a JOIN cities_lv95 b USING (name);
      SELECT count(*) AS inside FROM cities c JOIN zones z ON ST_Within(c.geom, z.geom);
      SELECT round(ST_Area(ST_Intersection(a.geom, b.geom)) / ST_Area(a.geom), 3) AS same
      FROM zones a JOIN zones_shp b USING (zone);`);
    let r = await run(page);
    assert(r.ok, r.text);
    const off = Number(/off_m\s+n\s+([\d.]+)\s+3/.exec(r.text)[1]);
    assert(off < 5, `LV95 import is ${off} m off`);
    assert.match(r.text, /same\s+1\s+1/);

    // Python reads the same layers, writes to the map, and SQL sees the result.
    await clear(page);
    await setCode(page, 'python', `import geoai_map
gdf = geoai_map.load_gdf("cities")
gdf["big"] = gdf["pop"] > 150000
geoai_map.add_geojson(gdf.to_crs(2056), name="From Python", color_by="big")
rows = await geoai_map.sql("SELECT name, big, ST_X(geom) AS x FROM from_python ORDER BY name")
print(rows)
print(geoai_map.layers())
import matplotlib.pyplot as plt
plt.plot([1, 2, 3])
gdf`);
    r = await run(page);
    assert(r.ok, r.text);
    assert.match(r.text, /'name': 'Basel', 'big': True, 'x': 7\.588/);
    assert.equal(await page.getByAltText('Plot made by the script').count(), 1);

    await clear(page);
    await setCode(page, 'sql', `CALL geoai_map.add_geojson((SELECT name, ST_Buffer(geom, 0.1) AS geom FROM cities), name => 'Rings', color => '#ff0000');
CALL geoai_map.zoom_to('Rings');
SELECT count(*) AS n FROM geoai_map.load_layer('cities');`);
    r = await run(page);
    assert(r.ok, r.text);
    await has(page, 'Rings');

    await page.getByRole('banner').getByRole('button', { name: 'Import data' }).click();
    await page.getByTestId('file-input').setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
    await page.getByRole('dialog').getByRole('alert').getByText('No coordinates found').waitFor();
  },

  async control({ page, context }) {
    // An endless loop must stop, and Python must keep its state.
    await setCode(page, 'python', 'x = 41\nwhile True:\n    pass');
    await page.getByRole('button', { name: /^Run/ }).click();
    await page.getByText('Running', { exact: true }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByTestId('done').waitFor({ timeout: 8000 });
    await setCode(page, 'python', 'print(x + 1)');
    let r = await run(page);
    assert(r.ok && r.text.includes('42'), r.text);

    await setCode(page, 'python', 'def f():\n    return 1 / 0\nf()');
    r = await run(page);
    assert(!r.ok && r.text.includes('File "<script>", line 2') && !r.text.includes('_pyodide'), r.text);
    await clear(page);
    await setCode(page, 'python', 'import geoai_map\ngeoai_map.add_cog("https://sentinel-cogs.s3.us-west-2.amazonaws.com/none.tif")\ngeoai_map.load_layer("nope")');
    r = await run(page);
    assert(!r.ok && r.text.includes("There is no vector layer called 'nope'") && r.text.includes('Could not read'), r.text);

    await setCode(page, 'sql', 'SELECT count(*) FROM range(100000000) a, range(100000) b WHERE a.range % 7 = b.range % 5;');
    await page.getByRole('button', { name: /^Run/ }).click();
    await page.getByTestId('engine-sql').and(page.locator('[data-status=running]')).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    const before = await page.getByTestId('done').count();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByTestId('done').nth(before).waitFor({ timeout: 8000 });
    await setCode(page, 'sql', 'SELEC 1;');
    r = await run(page);
    assert(!r.ok && r.text.includes('syntax error'), r.text);

    // Run only the selected line.
    await clear(page);
    await setCode(page, 'python', 'print("one")\nprint("two")');
    await page.keyboard.press('Shift+Home');
    r = await run(page, { shortcut: true });
    assert(r.text.includes('two') && !r.text.includes('one\n'), r.text);

    // Scripts survive a reload.
    await openPanel(page, 'Scripts');
    await page.getByLabel('Script name').fill('my script');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(800);
    await page.reload();
    await openPanel(page, 'Scripts');
    await page.getByText('my script', { exact: true }).first().waitFor();
    await openCode(page);
    await page.getByText('print("two")').waitFor();

    const second = await context.newPage();
    await second.setViewportSize({ width: 390, height: 800 });
    await second.goto(URL_);
    await second.getByLabel('Message').waitFor();
    const overflow = await second.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(overflow <= 0, `narrow layout overflows by ${overflow}px`);
    await second.waitForTimeout(2500);
    await shoot(second, 'narrow');
  },

  async layers({ page }) {
    await page.getByRole('button', { name: 'Add sample layers' }).click();
    await has(page, 'Cities');
    // The side panel can be made wider, and stays so.
    const panel = page.getByRole('complementary', { name: 'Layers' });
    const edge = page.getByRole('separator', { name: 'Resize side panel' });
    const width = async () => Math.round((await panel.boundingBox()).width);
    const drag = async (by) => {
      const b = await edge.boundingBox();
      await page.mouse.move(b.x + 2, 400);
      await page.mouse.down();
      await page.mouse.move(b.x + 2 + by, 400, { steps: 8 });
      await page.mouse.up();
    };
    assert.equal(await width(), 288);
    await drag(-200);
    assert.equal(await width(), 488);
    await shoot(page, 'wide-panel');
    await drag(-2000);
    assert.equal(await width(), 988, 'chat and map keep their room');
    await page.reload();
    await page.locator('.maplibregl-canvas').first().waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await width(), 988, 'the width is remembered');
    await edge.press('ArrowRight');
    assert.equal(await width(), 964);
    await edge.dblclick();
    assert.equal(await width(), 288);
    // On a small window the panel lies over the map, and has the same edge.
    await page.setViewportSize({ width: 800, height: 800 });
    await page.getByRole('tab', { name: 'Layers' }).click();
    await drag(-200);
    assert.equal(await width(), 488);
    await page.waitForTimeout(500);
    await edge.dblclick();
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.getByRole('button', { name: 'Add sample layers' }).click();
    await has(page, 'Cities');
    await page.getByLabel('Draw points as').selectOption('heatmap');
    await page.waitForTimeout(4000);
    await shoot(page, 'heatmap');
    await page.getByLabel('Draw points as').selectOption('hexbin');
    await page.waitForTimeout(2500);
    await shoot(page, 'hexbin');
    await page.getByLabel('Draw points as').selectOption('standard');
    await page.getByLabel('Color by').selectOption('pop_max');

    await openPanel(page, 'Tools');
    await page.getByRole('radio', { name: 'Dissolve' }).click();
    await page.getByRole('combobox', { name: 'Layer' }).selectOption({ label: 'Countries' });
    await page.getByLabel('Merge features that share').selectOption('continent');
    await page.getByRole('button', { name: 'Dissolve', exact: true }).click();
    await page.getByText('Added Countries dissolve').waitFor({ timeout: 30_000 });
    await openPanel(page, 'Layers');
    await page.getByText('8 features').waitFor();
    await page.getByLabel('Basemap').selectOption('positron');
    await page.waitForTimeout(4000);
    await shoot(page, 'layers');

    const save = async (item) => {
      await page.getByRole('banner').getByRole('button', { name: 'Export' }).click();
      const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: item }).click()]);
      return [d.suggestedFilename(), await readFile(await d.path())];
    };
    const [, png] = await save('Map image');
    assert(png.length > 50_000, `map image is only ${png.length} bytes`);
    const [, notebook] = await save('Jupyter notebook');
    assert.equal(JSON.parse(notebook).nbformat, 4);
    if (process.env.SHOTS) {
      await writeFile(`${process.env.SHOTS}/export.ipynb`, notebook);
      await writeFile(`${process.env.SHOTS}/export.png`, png);
    }
  },

  /** Every format from the dialog. KEEP=<dir> saves the files, to check them with other software. */
  async export({ page }) {
    const properties = (i) => ({ Name: ['Zürich', 'Élan, "Co"; x', '日本語'][i], 'Fläche in m²': [1.5, 0.1, -3][i], plz: '0400', aktiv: i > 0, datum: '2024-01-05' });
    const ring = (x) => [[x, 47.5], [x + 0.01, 47.5], [x + 0.01, 47.51], [x, 47.51], [x, 47.5]];
    const data = {
      type: 'FeatureCollection', features: [
        { type: 'Feature', properties: properties(0), geometry: { type: 'Polygon', coordinates: [ring(7.6)] } },
        { type: 'Feature', properties: properties(1), geometry: { type: 'MultiPolygon', coordinates: [[ring(7.62)], [ring(7.64)]] } },
        { type: 'Feature', properties: properties(2), geometry: { type: 'Polygon', coordinates: [ring(7.66)] } },
      ],
    };
    await page.getByRole('banner').getByRole('button', { name: 'Import data' }).click();
    await page.getByTestId('file-input').setInputFiles({ name: 'Flächen Test.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(data)) });
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 60_000 });
    await page.getByRole('banner').getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: 'Export a layer' }).click();
    const dialog = page.getByRole('dialog');
    const files = {};
    for (const [label, name] of [['GeoPackage', 'flaechen_test.gpkg'], ['File Geodatabase', 'flaechen_test.gdb.zip'], ['GeoParquet', 'flaechen_test.parquet'],
      ['FlatGeobuf', 'flaechen_test.fgb'], ['GeoJSON', 'flaechen_test.geojson'], ['Shapefile', 'flaechen_test_shp.zip'], ['CSV', 'flaechen_test.csv']]) {
      await dialog.getByRole('radio', { name: label }).check();
      const [d] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), dialog.getByRole('button', { name: 'Export', exact: true }).click()]);
      await dialog.getByText(`Saved as ${name}`).waitFor();
      assert.equal(d.suggestedFilename(), name);
      files[label] = await readFile(await d.path());
      if (process.env.KEEP) await d.saveAs(`${process.env.KEEP}/${name}`);
      if (label === 'Shapefile') await shoot(page, 'export');
    }
    assert.deepEqual(JSON.parse(files.GeoJSON).features.map((f) => [f.properties, f.geometry]), data.features.map((f) => [f.properties, f.geometry]));
    assert.equal(files.GeoPackage.subarray(0, 15).toString(), 'SQLite format 3');
    assert.equal(files.FlatGeobuf.subarray(0, 3).toString(), 'fgb');
    assert.equal(files.GeoParquet.subarray(0, 4).toString(), 'PAR1');
    assert.match(files.CSV.toString(), /WKT_LV95[\s\S]*Zürich,1\.5,0400,/);
    await dialog.getByRole('button', { name: 'Close' }).click();

    // What the app reads back from its own files lies where it was.
    await page.getByRole('banner').getByRole('button', { name: 'Import data' }).click();
    await page.getByTestId('file-input').setInputFiles([
      { name: 'back_shp.zip', mimeType: 'application/zip', buffer: files.Shapefile }, { name: 'back.parquet', mimeType: 'application/octet-stream', buffer: files.GeoParquet }]);
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 60_000 });
    await setCode(page, 'sql', `SELECT (SELECT round(sum(ST_Area(geom)) * 1e6) FROM flachen_test) AS a, (SELECT round(sum(ST_Area(geom)) * 1e6) FROM back_shp) AS b, (SELECT round(sum(ST_Area(geom)) * 1e6) FROM back) AS c;`);
    const r = await run(page);
    assert.match(r.text, /400\s+400\s+400/, r.text);

    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), ask(page, 'Exportiere die Flächen Test als FlatGeobuf')]);
    assert.equal(d.suggestedFilename(), 'flaechen_test.fgb');
  },

  /** The built-in commands, on live OpenStreetMap data and without any AI. */
  async chat({ page }) {
    await page.getByRole('button', { name: 'Zoom in' }).click({ clickCount: 3, delay: 50 });
    await page.waitForTimeout(1500);
    const zoom = page.getByText(/^Zoom \d/);
    const before = await zoom.innerText();

    // The layer must be on the map before the answer is finished.
    let partial = false;
    const watch = page.waitForFunction(() => document.querySelector('[data-testid=answer][data-busy=true]') && document.querySelector('[data-testid=layer]'), null, { timeout: 60_000 }).then(() => (partial = true), () => {});
    let r = await ask(page, 'Load rivers and buildings here, buffer the rivers by 100 m and intersect the buildings with the buffer');
    await watch;
    assert.deepEqual(r.steps, ['done', 'done', 'done', 'done'], r.text);
    assert(partial, 'no layer appeared while the data was loading');
    assert.equal(await zoom.innerText(), before, 'loading the map view must not move the map');
    const counts = [...r.text.matchAll(/([\d,]+) objects/g)].map((m) => Number(m[1].replace(/,/g, '')));
    assert(counts[0] > 1000 && counts.at(-1) > 10 && counts.at(-1) < counts[0], r.text);
    await has(page, 'Buildings');
    await has(page, 'Buildings ∩ Rivers, buffer 100 m');
    await shoot(page, 'chat');

    r = await ask(page, 'Färbe die Gebäude nach Höhe');
    assert.deepEqual(r.steps, ['done'], r.text);
    r = await ask(page, 'How many schools are there here?');
    assert.match(r.text, /\d+ objects/);
    await has(page, 'Schools');
    await page.getByTestId('answer').last().getByRole('button', { name: 'Undo' }).click();
    assert(!(await layerNames(page)).includes('Schools'), 'undo must remove the loaded layer');
    assert((await layerNames(page)).includes('Buildings'), 'undo must keep earlier layers');

    r = await ask(page, 'Subtract the volcanoes from the buildings');
    assert.deepEqual(r.steps, ['error'], r.text);
    assert(r.text.includes('There is no layer called'), r.text);
    r = await ask(page, 'Bake a cake');
    assert(r.text.includes('Connect AI'), r.text);

    // Files work from the chat, too.
    await page.locator('form').getByLabel('Add a file').last().setInputFiles(fixture('zones.geojson'));
    await has(page, 'zones');
  },

  async places({ page }) {
    // The place search is replaced, so the test does not depend on a shared public service.
    const ring = [[8.53, 47.36], [8.55, 47.36], [8.55, 47.38], [8.53, 47.38], [8.53, 47.36]];
    await page.route('https://nominatim.openstreetmap.org/**', (route) => route.fulfill({ json: [{
      name: 'Testdorf', display_name: 'Testdorf, Schweiz', boundingbox: ['47.36', '47.38', '8.53', '8.55'], geojson: { type: 'Polygon', coordinates: [ring] },
    }] }));
    let r = await ask(page, 'Zeige die Grenze von Testdorf');
    assert.match(r.text, /3\.3\d km²/);
    await has(page, 'Boundary, Testdorf');
    r = await ask(page, 'Lade Restaurants in Testdorf');
    assert.deepEqual(r.steps, ['done'], r.text);
    await has(page, 'Restaurants, Testdorf');
    r = await ask(page, 'Show NDVI for Testdorf');
    assert.deepEqual(r.steps, ['done'], r.text);
    assert((await layerNames(page)).at(-1).startsWith('NDVI'), 'an image belongs beneath vector layers');
    await page.waitForTimeout(4000);
    await shoot(page, 'places');
  },

  /** The two links to the description of a dataset. The canton's map is replaced, because its server does not answer everywhere. */
  async metadata({ page }) {
    const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.route('https://wms.geo.bs.ch/**', (r) => r.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: dot }));
    const r = await ask(page, 'Zeige die Statischen Waldgrenzen vom Kanton Basel-Stadt als Karte');
    assert.deepEqual(r.steps, ['done'], r.text);
    const row = page.getByTestId('layer').first();
    const link = row.locator('[data-testid=metadata][href="https://www.geocat.ch/datahub/dataset/760f928a-e394-4397-aa59-ba71dcce9b49"]');
    await link.waitFor({ timeout: 20000 });
    assert.equal(await row.getByTestId('metadata-details').getAttribute('href'), 'https://api.geo.bs.ch/geometa/v1/metadata_details/dataset/published/html/49a6d4ed-5c37-4ac7-98f8-ee498eec197b');
    if ((await row.locator('[data-layer-name]').getAttribute('aria-expanded')) !== 'true') await row.locator('[data-layer-name]').click();
    await shoot(page, 'metadata');
    const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
    await tab.getByText('Statische Waldgrenze').first().waitFor({ timeout: 45000 });
    await tab.waitForTimeout(2000);
    await shoot(tab, 'metadata-geocat');
    await tab.close();
  },

  /** Services of cantons that answered when this was written. */
  async datasets({ page }) {
    // The canton counts, not the part of it that the map shows.
    let r = await ask(page, 'Zoome auf Basel SBB');
    r = await ask(page, 'Lade und zeige alle Gebäude im Kanton Basel-Stadt in die Karte');
    assert.deepEqual(r.steps, ['done'], r.text);
    assert.match(r.text, /3\d,\d{3} objects/);
    await shoot(page, 'datasets-buildings');

    r = await ask(page, 'Lade alle FFF in Winterthur im Kanton Zürich.');
    assert.deepEqual(r.steps, ['done'], r.text);
    assert((await layerNames(page))[0].startsWith('Fruchtfolgeflächen'), String(await layerNames(page)));
    const row = page.getByTestId('layer').first();
    await row.locator('[data-testid=metadata][href*="geocat.ch/datahub/dataset/"]').waitFor({ timeout: 20000 });
    assert.match(await row.getByTestId('metadata-details').getAttribute('href'), /^https:\/\/\S+/);

    // Official data is marked as such, and results are not.
    const kinds = () => page.getByTestId('layer').getByTestId('provenance').evaluateAll((all) => all.map((x) => x.dataset.kind));
    assert.deepEqual(await kinds(), ['official', 'open']);
    // Colors by RGB and by hex code.
    await row.getByRole('button', { name: 'Change color' }).click();
    const panel = page.getByTestId('color-panel');
    await panel.getByLabel('Hex code').fill('#c81e1e');
    assert.equal(await panel.getByLabel('Red').inputValue(), '200');
    await panel.getByLabel('Green').fill('130');
    assert.equal(await panel.getByLabel('Hex code').inputValue(), '#c8821e');
    await page.waitForTimeout(1500);
    await shoot(page, 'datasets-color');

    r = await ask(page, 'Lade die Gemeinden vom Kanton Zürich, dann puffere sie um 100 m');
    assert.deepEqual(r.steps, ['done', 'done'], r.text);
    assert.deepEqual(await kinds(), ['processed', 'official', 'official', 'open']);
    assert.match(await page.getByTestId('origin').innerText(), /without an AI model/);
    await shoot(page, 'datasets-origin');

    // Nothing is loaded when nothing fits. The person chooses.
    const before = await layerNames(page);
    r = await ask(page, 'Lade denkmalgeschützte Gebäude im Kanton Basel-Stadt');
    assert.deepEqual(r.steps, ['error'], r.text);
    assert.deepEqual(await layerNames(page), before);
    await page.getByTestId('choices').last().getByRole('button').first().waitFor();
    await shoot(page, 'datasets-choices');
  },
  async geoservices({ page }) {
    const basemap = page.getByLabel('Basemap');
    const names = () => layerNames(page);
    // A colored map must cover the middle of the screen, not the dark basemap.
    const bright = async () => {
      for (let i = 0; i < 60; i++) {
        const light = await page.evaluate(() => {
          const map = document.querySelector('.maplibregl-canvas');
          const small = Object.assign(document.createElement('canvas'), { width: 20, height: 20 });
          const ctx = small.getContext('2d');
          ctx.drawImage(map, map.width * 0.3, map.height * 0.3, map.width * 0.4, map.height * 0.4, 0, 0, 20, 20);
          const d = ctx.getImageData(0, 0, 20, 20).data;
          return d.reduce((a, v, k) => a + (k % 4 === 3 ? 0 : v), 0) / 1200;
        });
        if (light > 60) return;
        await page.waitForTimeout(500);
      }
      throw new Error('the background stayed empty');
    };
    let r = await ask(page, 'Zeige das Orthofoto vom Kanton Zürich');
    assert.deepEqual(r.steps, ['done'], r.text);
    assert.deepEqual(await names(), ['Orthofoto, Zürich']);
    await bright();
    await shoot(page, 'geo-orthophoto');

    // WMTS in the Swiss grid. One background replaces another.
    await basemap.selectOption('KT_SZ/Ortsplan farbig');
    await has(page, 'Ortsplan farbig, Schwyz');
    assert.equal((await names()).length, 1);
    await bright();

    // WFS as data, on top of the background, ready for analysis.
    r = await ask(page, 'Lade die Haltestellen vom Kanton Zürich als Daten');
    assert.match(r.text, /[23],\d{3} objects/);
    assert.deepEqual(await names(), ['Haltestellen, Zürich', 'Ortsplan farbig, Schwyz']);
    // GML only, from the panel.
    await openPanel(page, 'Geoservices');
    await page.getByLabel('Canton or publisher').selectOption('KT_SZ');
    await page.getByLabel('Topic').fill('Haltestellen');
    await page.getByLabel('Type').selectOption('WFS');
    const row = page.getByTestId('services').locator('li', { hasText: 'Haltestellen' }).first();
    await row.getByRole('button', { name: 'Load data', exact: true }).click({ timeout: 30_000 });
    await has(page, 'Haltestellen, Schwyz');
    await shoot(page, 'geo-panel');

    // Any other service by address.
    await page.getByLabel('Topic').fill('');
    await page.getByLabel(/address of a WMS/).fill('https://geo.ur.ch/wms');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Back to all services' }).waitFor({ timeout: 30_000 });
    assert((await page.getByTestId('services').locator('li').count()) > 20);

    await openPanel(page, 'Layers');
    await basemap.selectOption('liberty');
    for (let i = 0; i < 50 && (await names()).length > 2; i++) await page.waitForTimeout(100);
    assert.deepEqual(await names(), ['Haltestellen, Schwyz', 'Haltestellen, Zürich']);
    r = await ask(page, 'https://nothing.example/wms als Hintergrund');
    assert.match(r.text, /nothing\.example did not answer/);
  },

  /** The new service of Basel-Stadt, with the answers of a QGIS Server, because the real one refuses some networks. */
  async ogcapi({ page }) {
    const root = 'https://api.geo.bs.ch/ogc/v1/wfs3';
    const square = (i) => { const [x, y] = [7.58 + (i % 40) / 1000, 47.55 + Math.floor(i / 40) / 1000]; return [[x, y], [x + 0.000512, y], [x + 0.000512, y + 0.000512], [x, y]].map((p) => p.map((v) => Number(v.toFixed(6)))); };
    let down = false;
    await page.route(`${root}/**`, (route) => {
      if (down) return route.abort();
      const u = new URL(route.request().url());
      const send = (json) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
      if (refused(route, u)) return;
      if (!u.pathname.endsWith('/items')) {
        const list = ['Statische Waldgrenzen', 'Testfl\u00e4chen'].map((title) => ({ id: title, title, description: '', crs: ['http://www.opengis.net/def/crs/OGC/1.3/CRS84'], extent: { spatial: { bbox: [[7.55, 47.51, 7.7, 47.61]] } } }));
        return send(u.pathname.endsWith('/collections') ? { collections: list } : list.find((c) => c.id === decodeURIComponent(u.pathname.split('/').at(-1))));
      }
      const [limit, offset] = [Math.min(100, Number(u.searchParams.get('limit'))), Number(u.searchParams.get('offset') ?? 0)];
      const features = Array.from({ length: Math.max(0, Math.min(limit, 250 - offset)) }, (_, k) => ({ type: 'Feature', id: String(offset + k), properties: { nr: offset + k }, geometry: { type: 'Polygon', coordinates: [square(offset + k)] } }));
      return send({ type: 'FeatureCollection', features, numberMatched: 250, links: offset + limit < 250 ? [{ rel: 'next', href: `http://inner/wfs3/items?offset=${offset + limit}&limit=${limit}` }] : [] });
    });
    let r = await ask(page, 'Lade die statischen Waldgrenzen vom Kanton Basel-Stadt');
    assert.deepEqual(r.steps, ['done'], r.text);
    assert.match(r.text, /250 objects\. The service rounds the coordinates to about 10 cm/);
    assert.match(r.text, /Official, unchanged\s/);
    assert.deepEqual(await layerNames(page), ['Statische Waldgrenzen, Basel-Stadt']);
    await openPanel(page, 'Geoservices');
    await page.getByLabel(/address of a WMS/).fill(`${root}/`);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByTestId('services').locator('li', { hasText: 'Testflächen' }).getByRole('button', { name: 'Load data in view' }).click();
    await has(page, 'Testflächen, Basel-Stadt');

    // Without the service, the search says what is missing.
    down = true;
    await page.reload();
    await page.getByLabel('Message').waitFor();
    r = await ask(page, 'Lade die Testflächenkartierung vom Kanton Basel-Stadt');
    assert.match(r.text, /api\.geo\.bs\.ch did not answer/);
  },

  async german({ browser }) {
    const context = await browser.newContext({ locale: 'de-DE', viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto(URL_);
    await page.getByRole('heading', { name: 'Was möchtest du auf der Karte sehen?' }).waitFor();
    await page.locator('.maplibregl-canvas').first().waitFor();
    await page.waitForTimeout(2500);
    await shoot(page, 'german-start');
    await page.getByRole('button', { name: 'Zeige den NDVI für den Kartenausschnitt' }).waitFor();
    await page.getByRole('button', { name: 'Einstellungen' }).click();
    await page.getByLabel('Sprache').selectOption('en');
    await page.getByRole('heading', { name: 'Settings' }).waitFor();
  },

  async assistant({ page }) {
    // A stand-in for any OpenAI-compatible server. It answers with tool calls, then with text.
    const seen = [];
    const call = (id, name, args) => ({ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    const replies = [
      { tool_calls: [call('a', 'buffer', { layer: 'Cities', distance_m: 50000 })] },
      { tool_calls: [call('b', 'run_python', { code: 'import geoai_map\ngeoai_map.add_geojson({"type": "Point", "coordinates": [8.5, 47.4]}, name="From the assistant")\nprint("hello from Python")' })] },
      { content: 'Done. There is **one** new point.' },
      { content: 'This adds a point.\n\n```python\nprint("from the editor")\n```\nRun it.' },
    ];
    const server = createServer((req, res) => {
      const head = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (req.method === 'OPTIONS') return res.writeHead(204, head).end();
      if (req.url === '/v1/models') return res.writeHead(200, { ...head, 'Content-Type': 'application/json' }).end('{"data":[{"id":"test-model"}]}');
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { content = '', tool_calls: calls } = replies[seen.length];
        seen.push(JSON.parse(body));
        const send = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
        res.writeHead(200, { ...head, 'Content-Type': 'text/event-stream' });
        for (const c of calls ?? []) {
          const { arguments: args, ...rest } = c.function;
          send({ tool_calls: [{ ...c, function: { ...rest, arguments: '' } }] });
          for (let i = 0; i < args.length; i += 9) send({ tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 9) } }] });
        }
        for (let i = 0; i < content.length; i += 7) send({ content: content.slice(i, i + 7) });
        res.end('data: [DONE]\n\n');
      });
    }).listen(0);
    try {
      await page.getByRole('button', { name: 'Add sample layers' }).click();
      await has(page, 'Cities');
      await page.getByRole('button', { name: 'Connect AI' }).click();
      await page.getByLabel('AI provider').selectOption('custom');
      await page.getByLabel('Server address').fill(`http://localhost:${server.address().port}/v1`);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.getByText('Connected. Models available: 1.').waitFor();
      await shoot(page, 'settings');
      await page.getByRole('button', { name: 'Close', exact: true }).click();

      await page.getByLabel('Message').fill('Buffer the cities and add a point');
      await page.keyboard.press('Enter');
      // Code runs only after the user agrees.
      const answer = page.getByTestId('answer');
      await answer.getByRole('button', { name: 'Run', exact: true }).waitFor({ timeout: 60_000 });
      assert(!(await layerNames(page)).includes('From the assistant'));
      await shoot(page, 'confirm');
      await answer.getByRole('button', { name: 'Run', exact: true }).click();
      await page.getByText('one new point').waitFor({ timeout: 60_000 });
      await has(page, 'From the assistant');
      await has(page, 'Cities, buffer 50 km');

      const system = seen[0].messages[0].content;
      assert(system.includes('pop_max') && system.includes('Map view'), 'context is incomplete');
      assert(seen[0].tools.some((x) => x.function.name === 'load_osm'));
      assert.equal(seen[1].messages.at(-1).role, 'tool');
      assert(seen[2].messages.at(-1).content.includes('hello from Python'), seen[2].messages.at(-1).content);

      await ask(page, 'Show me code');
      await answer.last().getByRole('button', { name: 'Insert into editor' }).click();
      await page.locator('.monaco-editor .view-lines').first().getByText('from the editor').waitFor({ timeout: 30_000 });
    } finally {
      server.close();
    }
  },

  /** Draw a perimeter, load data into it, evaluate, edit, keep and remove. */
  async perimeter({ page }) {
    await ask(page, 'Zoome auf Basel SBB');
    await page.waitForTimeout(1500);
    await openPanel(page, 'Tools');
    const tool = page.getByRole('region', { name: 'Perimeter' });
    await tool.getByRole('button', { name: 'Polygon', exact: true }).click();
    for (const [x, y] of [[0.35, 0.3], [0.68, 0.35], [0.62, 0.7], [0.3, 0.65], [0.3, 0.65]]) await clickMap(page, x, y);
    await page.keyboard.press('Enter');
    const size = tool.getByTestId('perimeter-size');
    await size.waitFor();
    const drawn = await size.innerText();
    assert.match(drawn, /ha|km²/);

    // More than the perimeter is loaded, but only the perimeter is shown.
    const r = await ask(page, 'Load all buildings and roads in the map view');
    assert(r.steps.every((s) => s === 'done'), r.text);
    const buildings = tool.getByRole('article', { name: 'Buildings' });
    await buildings.getByText(/ha|m²/).first().waitFor();
    const [inside, total] = (await buildings.getByText(/^[\d,]+ of [\d,]+$/).innerText()).replaceAll(',', '').match(/\d+/g).map(Number);
    assert(inside > 0 && inside < total, `${inside} of ${total}`);
    await buildings.getByRole('combobox', { name: /Evaluate/ }).selectOption({ index: 1 });
    await buildings.locator('[data-chart] svg').waitFor();
    await page.waitForTimeout(1500);
    await shoot(page, 'perimeter');

    await tool.getByLabel('Objects at the edge').selectOption('inside');
    await page.waitForFunction((n) => {
      const text = document.querySelector('[aria-label=Buildings] span')?.textContent ?? '';
      return Number(text.replaceAll(',', '').match(/\d+/)?.[0]) < n;
    }, inside);
    await tool.getByLabel('Objects at the edge').selectOption('cut');

    // A click inside reaches the data, not the perimeter: dragging moves the map and leaves the shape.
    const canvas = await page.locator('.maplibregl-canvas').first().boundingBox();
    const drag = async (x, y, dx, dy) => {
      const [px, py] = [canvas.x + canvas.width * x, canvas.y + canvas.height * y];
      await page.mouse.move(px, py);
      await page.mouse.down();
      await page.mouse.move(px + dx / 2, py + dy / 2, { steps: 8 });
      await page.mouse.move(px + dx, py + dy, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(500);
    };
    await clickMap(page, 0.5, 0.5);
    assert.equal(await size.innerText(), drawn);
    await tool.getByRole('button', { name: 'Move corners' }).click();
    await page.waitForTimeout(300);
    await drag(0.35, 0.3, -60, -40);
    assert.notEqual(await size.innerText(), drawn, 'dragging a corner changed nothing');
    await shoot(page, 'perimeter-edit');
    const edited = await size.innerText();
    await tool.getByRole('button', { name: 'Finish editing' }).click();
    await page.waitForTimeout(300);
    await clickMap(page, 0.5, 0.5);
    await drag(0.5, 0.5, 40, 30);
    assert.equal(await size.innerText(), edited, 'the locked perimeter moved');

    const [file] = await Promise.all([page.waitForEvent('download'), tool.getByRole('button', { name: 'Save evaluation as CSV' }).click()]);
    const table = await readFile(await file.path(), 'utf8');
    assert.match(table, /Buildings,/);

    await tool.getByLabel('Map around it').selectOption('hide');
    await page.waitForTimeout(800);
    await shoot(page, 'perimeter-only');
    await tool.getByRole('button', { name: 'Keep selection as new layers' }).click();
    await has(page, 'Buildings (Perimeter)');
    await openPanel(page, 'Tools');
    await tool.getByRole('button', { name: 'Remove perimeter' }).click();
    await size.waitFor({ state: 'detached' });
  },
  /** Statistics of a drawn area. The fields are those of the real dataset, the blocks and their values are made up. */
  async statistics({ page }) {
    const root = 'https://api.geo.bs.ch/ogc/v1/wfs3';
    const title = 'Karten der öffentlichen Statistik - Bevölkerung - Seniorenanteil';
    const id = 'ch.bs.karten_der_oeffentlichen_statistik_koes.bevoelkerung.seniorenanteil';
    const total = 600;
    const feature = (i) => {
      const [col, line] = [i % 30, Math.floor(i / 30)];
      const [x, y] = [7.565 + col * 0.0022, 47.535 + line * 0.0017];
      const [w, h] = [0.0019, 0.0014];
      const old = Math.round(1000 * (12 + 9 * Math.sin(col / 4) + 8 * Math.cos(line / 3) + ((i * 7919) % 13))) / 1000;
      const foreign = i % 9 === 0 ? -1 : 20 + ((i * 31) % 40);
      const text = (v) => (v < 0 ? 'Aus Datenschutzgründen nicht ausgewiesen' : String(v));
      const label = `${Math.floor(line / 5) + 1}.${(col % 9) + 1}.${String(i).padStart(3, '0')}`;
      return { type: 'Feature', id: String(i), properties: { 'Block ID': label.replaceAll('.', ''), 'Block Beschriftung': label, Seniorenanteil: Math.max(0, old), 'Seniorenanteil Beschriftung': text(Math.max(0, old)), 'Ausländeranteil': foreign, 'Ausländeranteil Beschriftung': text(foreign) },
        bbox: [...lv95([x, y]), ...lv95([x + w, y + h])],
        geometry: { type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(lv95)] } };
    };
    await page.route(`${root}/**`, (route) => {
      const u = new URL(route.request().url());
      const send = (json) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
      if (refused(route, u)) return;
      const about = { id, title, description: '', crs: ['http://www.opengis.net/def/crs/OGC/1.3/CRS84', 'http://www.opengis.net/def/crs/EPSG/0/2056'], extent: { spatial: { bbox: [[7.55, 47.51, 7.7, 47.61]] } } };
      // The real list takes this long.
      if (u.pathname.endsWith('/collections')) return setTimeout(() => void send({ collections: [about] }).catch(() => {}), 19_000);
      if (u.pathname.endsWith(id)) return send(about);
      assert.match(u.searchParams.get('crs') ?? '', /2056/);
      const [limit, offset] = [Math.min(1000, Number(u.searchParams.get('limit'))), Number(u.searchParams.get('offset') ?? 0)];
      return send({ type: 'FeatureCollection', features: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, k) => feature(offset + k)), numberMatched: total, links: [] });
    });
    const r = await ask(page, 'Lade den Seniorenanteil vom Kanton Basel-Stadt');
    assert.deepEqual(r.steps, ['done'], r.text);
    await page.waitForTimeout(2000);
    await openPanel(page, 'Tools');
    const tool = page.getByRole('region', { name: 'Perimeter' });
    await tool.getByRole('button', { name: 'Rectangle' }).click();
    await clickMap(page, 0.4, 0.35);
    await clickMap(page, 0.62, 0.65);

    // The chart is there at once, for the field the dataset is about.
    const report = tool.getByRole('article', { name: /Seniorenanteil/ });
    await report.locator('[data-chart] svg').waitFor();
    assert.equal(await report.getByRole('combobox', { name: /Evaluate/ }).inputValue(), 'Seniorenanteil');
    const figures = report.getByTestId('perimeter-figures');
    const bars = report.locator('[data-chart] g[role=img]');
    const counted = async () => (await bars.evaluateAll((all) => all.map((b) => Number(/: ([\d,]+) object/.exec(b.getAttribute('aria-label'))[1])))).reduce((a, b) => a + b, 0);
    const found = Number((await report.getByText(/ of 600/).innerText()).match(/\d+/)[0]);
    assert(found > 12 && found < total, `${found} blocks`);
    assert.equal(await counted(), found);
    assert.match(await figures.innerText(), /Average\s+[\d.]+ %/);
    assert.doesNotMatch(await figures.innerText(), /Sum/);
    await bars.nth(2).hover();
    await shoot(page, 'statistics');

    await report.getByRole('radio', { name: 'Single objects' }).click();
    await bars.first().waitFor();
    assert.equal(await bars.count(), 10);
    await report.getByRole('button', { name: /Show all/ }).click();
    await bars.nth(10).waitFor();
    assert.equal(await bars.count(), found);
    await report.getByRole('radio', { name: 'Distribution' }).click();
    const [saved] = await Promise.all([page.waitForEvent('download'), report.getByRole('button', { name: 'Save chart as an image' }).click()]);
    const png = await readFile(await saved.path());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/statistics-image.png`, png);

    // Withheld values are said, not counted.
    await report.getByRole('combobox', { name: /Evaluate/ }).selectOption('Ausländeranteil');
    await report.getByText(/objects have no value/).waitFor();
    assert.doesNotMatch(await figures.innerText(), /-1/);
    await bars.first().waitFor();
    assert(await counted() < found);

    // Moving the area changes the figures.
    const before = await figures.innerText();
    await tool.getByRole('button', { name: 'Remove perimeter' }).click();
    await tool.getByRole('button', { name: 'Polygon', exact: true }).click();
    for (const [x, y] of [[0.3, 0.3], [0.45, 0.32], [0.4, 0.5], [0.4, 0.5]]) await clickMap(page, x, y);
    await page.keyboard.press('Enter');
    await figures.waitFor();
    assert.notEqual(await figures.innerText(), before);

    // The same dataset as a map image has no values, so the tool offers the data behind it.
    const picture = Buffer.from(await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
      const ctx = c.getContext('2d');
      for (const [i, color] of ['#fde0c5', '#eb7f86', '#b05f8d'].entries()) { ctx.fillStyle = color; ctx.fillRect(i * 22, 0, 20, 60); }
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    await page.route('https://wms.geo.bs.ch/**', (route) => route.fulfill({ body: picture, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } }));
    await page.reload();
    await page.getByLabel('Message').waitFor();
    await page.waitForTimeout(2500);
    await ask(page, 'Zeige die Karte Seniorenanteil vom Kanton Basel-Stadt als WMS');
    await openPanel(page, 'Tools');
    await tool.getByRole('button', { name: 'Rectangle' }).click();
    await clickMap(page, 0.4, 0.35);
    await clickMap(page, 0.62, 0.65);
    const image = tool.getByRole('article', { name: /Seniorenanteil/ });
    await image.getByText(/map image/).waitFor();
    await shoot(page, 'statistics-wms');
    await image.getByRole('button', { name: 'Load as data and evaluate' }).click();
    await report.locator('[data-chart] svg').waitFor();
    await openPanel(page, 'Layers');
    assert.deepEqual(await layerNames(page), [`${title}, Basel-Stadt`]);
    await openPanel(page, 'Tools');
    await page.waitForTimeout(800);
    await shoot(page, 'statistics-colors');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Language').selectOption('de');
    await page.keyboard.press('Escape');
    await report.getByText('Verteilung', { exact: true }).waitFor();
    await page.waitForTimeout(500);
    await shoot(page, 'statistics-german');
  },
};

async function runTest(name) {
  const session = await open();
  const began = Date.now();
  try {
    await session.page.goto(URL_);
    await session.page.getByLabel('Message').waitFor({ timeout: 30_000 });
    await session.page.locator('.maplibregl-canvas').first().waitFor();
    await session.page.waitForTimeout(2500);
    await tests[name](session);
    assert.deepEqual(session.problems.filter((p) => p.startsWith('page error')), []);
    console.log(`ok   ${name} (${((Date.now() - began) / 1000).toFixed(0)} s)`);
    return true;
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}\n${session.problems.join('\n')}`);
    await shoot(session.page, `${name}-failed`);
    return false;
  } finally {
    await session.stop();
  }
}

const wanted = process.argv.slice(2);
const queue = Object.keys(tests).filter((name) => !wanted.length || wanted.includes(name));
const stopServer = await serve();
const results = [];
// Three browsers at a time is as fast as a 4-core machine gets.
await Promise.all([1, 2, 3].map(async () => {
  for (let name; (name = queue.shift()); ) results.push(await runTest(name));
}));
stopServer();
process.exit(results.every(Boolean) ? 0 : 1);
