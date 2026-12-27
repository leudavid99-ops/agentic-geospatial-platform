import type { Language } from '../types.ts';
import clusters from './clusters.py?raw';
import drawnArea from './drawn_area.sql?raw';
import segmentation from './segmentation.py?raw';
import sentinel2 from './sentinel2.py?raw';

export interface Sample {
  id: string;
  title: string;
  summary: string;
  language: Language;
  code: string;
  /** Sample layers that must be on the map first. */
  layers?: ('Cities' | 'Countries')[];
}

export const SAMPLES: Sample[] = [
  { id: 'drawn-area', title: 'Area and buffer of a drawn shape', summary: 'Spatial SQL on what you draw', language: 'sql', code: drawnArea },
  { id: 'sentinel2', title: 'Sentinel-2 over the map view', summary: 'STAC search, true color and NDVI', language: 'python', code: sentinel2 },
  { id: 'clusters', title: 'Spatial join and city clusters', summary: 'geopandas and scikit-learn', language: 'python', code: clusters, layers: ['Countries', 'Cities'] },
  { id: 'segmentation', title: 'AI segmentation on the local backend', summary: 'Needs the optional backend', language: 'python', code: segmentation },
];

/** Adds a bundled Natural Earth layer if it is not on the map yet. */
export async function addSampleLayer(name: 'Cities' | 'Countries'): Promise<void> {
  const { addVector, findLayer } = await import('../store/layers.ts');
  if (findLayer(name)) return;
  const data = name === 'Cities' ? await import('./data/cities.json') : await import('./data/countries.json');
  addVector(structuredClone(data.default), {
    name, origin: 'sample',
    style: name === 'Cities' ? { color: '#e6c477', radius: 3 } : { color: '#6fb7c9', fillOpacity: 0.12, lineWidth: 1 },
  });
}

/** Opens a sample in the editor, with the layers it needs. */
export async function openSample(sample: Sample): Promise<void> {
  const { errorText, notify, openCode } = await import('../store/workspace.ts');
  try {
    for (const name of sample.layers ?? []) await addSampleLayer(name);
    openCode(sample.language, sample.code);
  } catch (e) {
    notify(errorText(e), 'error');
  }
}

/** Adds both sample layers and shows them. */
export async function addSampleLayers(): Promise<void> {
  await addSampleLayer('Countries');
  await addSampleLayer('Cities');
  const { zoomToLayer } = await import('../geo/mapController.ts');
  zoomToLayer('Cities');
}

export const DEFAULT_PYTHON = `import geoai_map

# Draw a shape on the map, or use the current view.
west, south, east, north = geoai_map.get_bbox()
print(f"The map shows {west:.3f}, {south:.3f} to {east:.3f}, {north:.3f}")

center = {"type": "Point", "coordinates": [(west + east) / 2, (south + north) / 2]}
geoai_map.add_geojson(center, name="Map center", color="#e6c477", radius=8)
`;

export const DEFAULT_SQL = `-- Layers on the map are tables. The geometry column is called geom.
-- A result with a geometry column is added to the map.

-- @layer View outline color=#6fb7c9
SELECT 'current view' AS name, geoai_map.get_bbox() AS geom;
`;
