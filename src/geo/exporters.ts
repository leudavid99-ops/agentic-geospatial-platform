import shim from '../engine/python/notebook_shim.py?raw';
import { vectorLayers } from '../store/layers.ts';
import { useMap } from '../store/map.ts';
import { useWorkspace } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { tableName } from './features.ts';
import { getMap } from './mapController.ts';

export function download(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const fileBase = () => tableName(useWorkspace.getState().projectName);

export function exportGeoJson(layer: VectorLayer): void {
  download(`${layer.table}.geojson`, new Blob([JSON.stringify(layer.data)], { type: 'application/geo+json' }));
}

/** Saves what the map shows, with every canvas and the attribution. */
export async function exportMapImage(): Promise<void> {
  const map = getMap();
  if (!map) throw new Error('The map is not ready.');
  const base = map.getCanvas();
  const canvas = document.createElement('canvas');
  canvas.width = base.width;
  canvas.height = base.height;
  const ctx = canvas.getContext('2d')!;
  map.redraw();
  for (const c of map.getContainer().querySelectorAll('canvas')) {
    if (c.width) ctx.drawImage(c, 0, 0, canvas.width, canvas.height);
  }
  const credit = map.getContainer().querySelector('.maplibregl-ctrl-attrib-inner')?.textContent ?? '';
  if (credit) {
    const px = Math.round(11 * devicePixelRatio);
    ctx.font = `${px}px sans-serif`;
    const width = ctx.measureText(credit).width + px;
    ctx.fillStyle = 'rgba(18,33,42,.75)';
    ctx.fillRect(canvas.width - width, canvas.height - px * 1.7, width, px * 1.7);
    ctx.fillStyle = '#dce7e8';
    ctx.fillText(credit, canvas.width - width + px / 2, canvas.height - px * 0.5);
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('The browser could not create the image.');
  download(`${fileBase()}.png`, blob);
}

const MAX_EMBEDDED = 5_000_000;

/** A notebook that runs in plain Jupyter: a shim cell replaces the live map. */
export function buildNotebook(): { notebook: object; skipped: string[] } {
  const { projectName, code } = useWorkspace.getState();
  const { bbox, drawn } = useMap.getState();
  const layers: Record<string, unknown> = {};
  const skipped: string[] = [];
  let size = 0;
  for (const l of vectorLayers()) {
    const text = JSON.stringify(l.data);
    size += text.length;
    if (size > MAX_EMBEDDED) skipped.push(l.name);
    else layers[l.name] = { table: l.table, data: l.data };
  }
  const lines = (text: string) => text.split(/(?<=\n)/);
  const cell = (source: string) => ({
    cell_type: 'code', id: crypto.randomUUID().slice(0, 8), metadata: {}, execution_count: null, outputs: [], source: lines(source),
  });
  const state = JSON.stringify({ bbox, drawn, layers });
  const cells: object[] = [
    {
      cell_type: 'markdown', id: 'intro', metadata: {},
      source: lines(`# ${projectName}\n\nExported from GeoAI Workbench. The first code cell stands in for the live map: it holds the map view, drawn shapes and layers as they were, and draws results with folium.`),
    },
    cell('%pip install -q geopandas duckdb folium rasterio pystac-client'),
    cell(`${shim}\n\n_install(r'''${state.replaceAll("'''", "\\u0027\\u0027\\u0027")}''')`),
  ];
  if (code.python.trim()) cells.push(cell(code.python));
  if (code.sql.trim()) cells.push(cell(`import geoai_map\n\nresult = await geoai_map.sql(r"""\n${code.sql.replaceAll('"""', '\\"\\"\\"')}\n""", as_df=True)\nresult`));
  cells.push(cell('import geoai_map\n\ngeoai_map.show()'));
  return {
    skipped,
    notebook: {
      nbformat: 4, nbformat_minor: 5,
      metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' }, language_info: { name: 'python' } },
      cells,
    },
  };
}
export function exportNotebook(): string[] {
  const { notebook, skipped } = buildNotebook();
  download(`${fileBase()}.ipynb`, new Blob([JSON.stringify(notebook, null, 1)], { type: 'application/x-ipynb+json' }));
  return skipped;
}
