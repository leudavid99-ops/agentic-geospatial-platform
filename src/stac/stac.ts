import type { Geometry } from 'geojson';
import type { BBox, Metadata, Provenance, RasterSource, RasterStyle } from '../types.ts';

export type CatalogId = 'earth-search' | 'planetary-computer';
export interface StacAsset {
  href: string;
  type?: string;
  'raster:bands'?: { scale?: number; offset?: number; nodata?: number | string }[];
}
export interface StacItem {
  id: string;
  collection: string;
  bbox: BBox;
  geometry: Geometry;
  properties: Record<string, unknown> & { datetime: string | null; 'eo:cloud_cover'?: number };
  assets: Record<string, StacAsset>;
  links?: { rel: string; href: string }[];
}
/** The catalogue's own record of an image, with date, cloud and processing. */
const recordOf = (item: StacItem): Metadata | undefined => {
  const url = item.links?.find((l) => l.rel === 'self')?.href;
  return url ? { url, kind: 'page' } : undefined;
};
/** The image as the space agency publishes it, or an index calculated from its bands. */
export const aboutImage = (item: StacItem, dataset: Dataset, style: { mode?: string }): { metadata?: Metadata; provenance: Provenance } => ({
  metadata: recordOf(item),
  provenance: style.mode === 'normalized-difference' ? { kind: 'processed', publisher: dataset.label } : { kind: 'open', publisher: dataset.label },
});
export interface Dataset {
  id: string;
  label: string;
  catalog: CatalogId;
  collection: string;
  /** Asset names for each role, because catalogs name bands differently. */
  bands: Record<'red' | 'green' | 'blue' | 'nir' | 'swir', string>;
  visual?: string;
  query?: Record<string, unknown>;
}

export const CATALOGS: Record<CatalogId, { label: string; url: string; sort: string }> = {
  'earth-search': { label: 'Element 84 Earth Search', url: 'https://earth-search.aws.element84.com/v1', sort: 'properties.datetime' },
  'planetary-computer': { label: 'Microsoft Planetary Computer', url: 'https://planetarycomputer.microsoft.com/api/stac/v1', sort: 'datetime' },
};

export const DATASETS: Dataset[] = [
  {
    id: 's2-e84', label: 'Sentinel-2 L2A, 10 m (Earth Search)', catalog: 'earth-search', collection: 'sentinel-2-l2a',
    bands: { red: 'red', green: 'green', blue: 'blue', nir: 'nir', swir: 'swir16' }, visual: 'visual',
  },
  {
    id: 'landsat-pc', label: 'Landsat 8 and 9 L2, 30 m (Planetary Computer)', catalog: 'planetary-computer', collection: 'landsat-c2-l2',
    bands: { red: 'red', green: 'green', blue: 'blue', nir: 'nir08', swir: 'swir16' },
    query: { platform: { in: ['landsat-8', 'landsat-9'] } },
  },
  {
    id: 's2-pc', label: 'Sentinel-2 L2A, 10 m (Planetary Computer)', catalog: 'planetary-computer', collection: 'sentinel-2-l2a',
    bands: { red: 'B04', green: 'B03', blue: 'B02', nir: 'B08', swir: 'B11' }, visual: 'visual',
  },
];

export const COMPOSITES = [
  { id: 'true-color', label: 'True color' },
  { id: 'false-color', label: 'False color (NIR)' },
  { id: 'ndvi', label: 'NDVI (vegetation)' },
  { id: 'ndwi', label: 'NDWI (water)' },
] as const;
/** Short form for layer names: "NDVI" rather than "NDVI (vegetation)". */
export const compositeName = (id: CompositeId) => COMPOSITES.find((c) => c.id === id)!.label.replace(/ \(.*/, '');
export type CompositeId = (typeof COMPOSITES)[number]['id'];

export interface SearchParams {
  bbox: BBox;
  start: string;
  end: string;
  maxCloud: number;
  limit?: number;
}

export async function searchItems(
  target: { catalog: CatalogId; collection: string; query?: Record<string, unknown> },
  p: SearchParams, signal?: AbortSignal,
): Promise<StacItem[]> {
  const catalog = CATALOGS[target.catalog];
  let response: Response;
  try {
    response = await fetch(`${catalog.url}/search`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: [target.collection],
        bbox: p.bbox,
        datetime: `${p.start}T00:00:00Z/${p.end}T23:59:59Z`,
        limit: p.limit ?? 20,
        query: { 'eo:cloud_cover': { lte: p.maxCloud }, ...target.query },
        sortby: [{ field: catalog.sort, direction: 'desc' }],
      }),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`Could not reach ${catalog.label}. Check your connection and try again.`);
  }
  if (!response.ok) {
    const text = (await response.text()).slice(0, 300);
    throw new Error(`${catalog.label} answered HTTP ${response.status}: ${text}`);
  }
  return ((await response.json()) as { features: StacItem[] }).features;
}

/** Converts stored integers to surface reflectance, including the 2022 Sentinel-2 offset. */
export function reflectance(item: StacItem, asset: string): { scale: number; offset: number; nodata: number | null } {
  if (item.collection.startsWith('sentinel-2')) {
    const p = item.properties;
    const baseline = Number(p['s2:processing_baseline'] ?? 0);
    // From baseline 04.00 the files carry a +1000 offset. Earth Search removes it from its copies.
    const shifted = baseline >= 4 && p['earthsearch:boa_offset_applied'] !== true;
    return { scale: 1e-4, offset: shifted ? -0.1 : 0, nodata: 0 };
  }
  const band = item.assets[asset]?.['raster:bands']?.[0];
  return {
    scale: band?.scale ?? 1,
    offset: band?.offset ?? 0,
    nodata: band?.nodata == null ? null : Number(band.nodata),
  };
}

export interface Composite {
  source: Extract<RasterSource, { type: 'cog' }>;
  style: Partial<RasterStyle> & { bands: number[] };
}

export function compose(item: StacItem, dataset: Dataset, id: CompositeId): Composite {
  const sign = dataset.catalog === 'planetary-computer' ? ('planetary-computer' as const) : undefined;
  const pick = (...names: string[]) => ({
    type: 'cog' as const, sign,
    urls: names.map((n) => {
      const asset = item.assets[n];
      if (!asset) throw new Error(`This scene has no "${n}" file.`);
      return asset.href;
    }),
  });
  const { red, green, blue, nir } = dataset.bands;
  const r = reflectance(item, red);
  if (id === 'true-color') {
    if (dataset.visual && item.assets[dataset.visual]) {
      return { source: pick(dataset.visual), style: { bands: [1, 2, 3], mode: 'rgb', nodata: 0 } };
    }
    return { source: pick(red, green, blue), style: { ...r, bands: [1, 2, 3], mode: 'rgb', range: [0, 0.3] } };
  }
  if (id === 'false-color') {
    return { source: pick(nir, red, green), style: { ...r, bands: [1, 2, 3], mode: 'rgb', range: [0, 0.45] } };
  }
  return {
    source: id === 'ndvi' ? pick(nir, red) : pick(green, nir),
    style: {
      ...r, bands: [1, 2], mode: 'normalized-difference',
      range: id === 'ndvi' ? [-0.1, 0.9] : [-0.6, 0.6], ramp: id === 'ndvi' ? 'vegetation' : 'water',
    },
  };
}

export function thumbnailOf(item: StacItem): string | null {
  const link = item.assets['thumbnail']?.href ?? item.assets['rendered_preview']?.href;
  return link?.startsWith('https://') ? link : null;
}

/** Python that loads the same scene, for "Insert code". */
export function pythonFor(item: StacItem, dataset: Dataset, id: CompositeId): string {
  const { source, style } = compose(item, dataset, id);
  const label = compositeName(id);
  const date = (item.properties.datetime ?? '').slice(0, 10);
  const args = [
    source.urls.length === 1 ? `    ${JSON.stringify(source.urls[0])},` : `    [\n${source.urls.map((u) => `        ${JSON.stringify(u)},`).join('\n')}\n    ],`,
    `    name=${JSON.stringify(`${label} ${date}`)},`,
    `    bands=${JSON.stringify(style.bands)},`,
    ...(style.mode === 'normalized-difference' ? ['    mode="normalized-difference",'] : []),
    ...(style.range ? [`    vmin=${style.range[0]}, vmax=${style.range[1]},`] : []),
    ...(style.ramp ? [`    cmap="${style.ramp}",`] : []),
    ...(style.scale != null && style.scale !== 1 ? [`    scale=${style.scale}, offset=${style.offset ?? 0},`] : []),
    ...(style.nodata != null ? [`    nodata=${style.nodata},`] : []),
  ];
  return `import geoai_map

# ${item.id}, ${Number(item.properties['eo:cloud_cover'] ?? 0).toFixed(1)}% cloud, ${CATALOGS[dataset.catalog].label}
geoai_map.add_cog(
${args.join('\n')}
)
`;
}
