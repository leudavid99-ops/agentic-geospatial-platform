import type { Feature, FeatureCollection, Geometry } from 'geojson';

export type BBox = [west: number, south: number, east: number, north: number];
export type Language = 'python' | 'sql';

export interface Field {
  name: string;
  type: 'number' | 'string' | 'boolean' | 'mixed';
}

export type RampName = 'viridis' | 'magma' | 'terrain' | 'vegetation' | 'water' | 'gray';
export type VectorRenderer = 'standard' | 'heatmap' | 'hexbin';

export interface VectorStyle {
  color: string;
  /** Property that drives the colour, or null for a single colour. */
  colorBy: string | null;
  /** Colors set by hand for single values of `colorBy`. */
  colors?: Record<string, string>;
  ramp: RampName;
  radius: number;
  lineWidth: number;
  fillOpacity: number;
  renderer: VectorRenderer;
}

/** Where to read about a dataset. */
export interface Metadata {
  url: string;
  /** The publisher's page, a search in the national catalogue, or the source as a whole. */
  kind: 'page' | 'search' | 'source';
  /** The publisher's detailed description, when the page above is the summary in the national catalogue. */
  details?: string;
}

/** What a layer is: published data as it came, or something made from it. */
export type SourceKind = 'official' | 'open' | 'external' | 'own' | 'processed' | 'ai';
export interface Source { name: string; kind: SourceKind }
export interface Provenance {
  kind: SourceKind;
  publisher?: string;
  /** Only some of the published objects are loaded. */
  partial?: boolean;
  /** Layers it was made from. */
  from?: Source[];
  /** Set when a script made it. */
  code?: Language;
  /** How AI was involved: a model processed the data, a model wrote the code, or an input was already AI-processed. */
  ai?: 'model' | 'code' | 'input';
}

interface LayerBase {
  id: string;
  /** Display name, unique across layers. */
  name: string;
  /** SQL-safe form of the name, also unique. */
  table: string;
  visible: boolean;
  opacity: number;
  bbox: BBox | null;
  /** Official description of the data. Own files and results have none. */
  metadata?: Metadata | null;
  provenance: Provenance;
  /** Where the layer came from, shown in the inspector. */
  origin: 'python' | 'sql' | 'file' | 'stac' | 'tool' | 'sample' | 'osm' | 'service';
}

export interface VectorLayer extends LayerBase {
  kind: 'vector';
  data: FeatureCollection<Geometry | null>;
  /** Bumped when `data` changes, so engines know when to copy it again. */
  version: number;
  fields: Field[];
  geometryTypes: string[];
  style: VectorStyle;
}

export interface RasterArray {
  width: number;
  height: number;
  /** One array per band, row-major from the top-left. */
  bands: Float32Array[];
  /** [xmin, ymin, xmax, ymax] in `crs`. */
  bounds: [number, number, number, number];
  /** "EPSG:4326", "EPSG:32632" or a proj4 string. */
  crs: string;
}

export type RasterSource =
  /** One multi-band file, or one single-band file per band. */
  | { type: 'cog'; urls: string[]; sign?: 'planetary-computer' }
  | { type: 'file'; file: Blob }
  | { type: 'array'; array: RasterArray };

export interface RasterStyle {
  /** 1-based. With several URLs, band n is the first band of URL n. */
  bands: number[];
  /** `normalized-difference` shows (a - b) / (a + b) of the two bands. */
  mode: 'rgb' | 'single' | 'normalized-difference';
  /** Null means a 2–98 % stretch computed from the smallest overview. */
  range: [number, number] | null;
  ramp: RampName;
  /** Applied to the stored pixel value before anything else. */
  scale: number;
  offset: number;
  nodata: number | null;
}

export interface RasterLayer extends LayerBase {
  kind: 'raster';
  source: RasterSource;
  style: RasterStyle;
  /** Bumped when the pixels must be drawn again. */
  version: number;
}

/** Tiles in one projection, as a WMTS describes them. */
export interface TileGrid {
  /** With {TileMatrix}, {TileRow} and {TileCol} left open. */
  template: string;
  crs: string;
  /** From coarse to fine. */
  levels: { id: string; resolution: number; origin: [x: number, y: number]; tile: [width: number, height: number]; count: [columns: number, rows: number] }[];
}
export type TileSource =
  | { type: 'wms'; url: string; layer: string; crs: string }
  | { type: 'wmts'; grid: TileGrid };

/** A map from a WMS or WMTS, drawn by the server. */
export interface TileLayer extends LayerBase {
  kind: 'tiles';
  source: TileSource;
  /** Sits beneath everything else. There is one background at a time. */
  background: boolean;
  /** Identifies the service layer, so the same one is not added twice. */
  key: string;
  attribution: string;
  legend: string | null;
  version: number;
}

export type Layer = VectorLayer | RasterLayer | TileLayer;

export type DrawMode = 'select' | 'point' | 'linestring' | 'polygon' | 'rectangle' | PerimeterMode;
/** Shapes drawn in these modes make up the project perimeter. */
export type PerimeterMode = 'perimeter' | 'perimeter-box';
export type DrawnFeature = Feature<Geometry, { mode?: string }>;

export interface TablePreview {
  columns: string[];
  rows: unknown[][];
  total: number;
}

export type ConsoleEntry = { id: number } & (
  | { kind: 'stdout' | 'stderr' | 'info'; text: string }
  | { kind: 'error'; text: string; language: Language | null; code: string | null }
  | { kind: 'input'; text: string; language: Language }
  | { kind: 'table'; table: TablePreview; title?: string }
  | { kind: 'image'; src: string }
  | { kind: 'done'; ok: boolean; ms: number }
);
export type NewConsoleEntry = ConsoleEntry extends infer E
  ? E extends { id: number }
    ? Omit<E, 'id'>
    : never
  : never;

export interface SavedScript {
  id: string;
  name: string;
  language: Language;
  code: string;
  updatedAt: number;
}
