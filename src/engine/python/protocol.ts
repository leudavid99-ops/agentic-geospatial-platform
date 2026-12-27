import type { BBox, DrawnFeature, TablePreview } from '../../types.ts';

export interface LayerCopy {
  id: string;
  name: string;
  table: string;
  /** GeoJSON text, or null when the worker already holds this version. */
  data: string | null;
}
export interface RunContext {
  bbox: BBox;
  drawn: DrawnFeature[];
  layers: LayerCopy[];
}
export type ToWorker =
  | { type: 'init'; indexURL: string; interrupt: SharedArrayBuffer | null }
  | { type: 'run'; id: number; code: string; context: RunContext }
  | { type: 'reply'; id: number; ok: true; value: string; array?: Float32Array }
  | { type: 'reply'; id: number; ok: false; error: string };

export type FromWorker =
  | { type: 'ready'; version: string }
  | { type: 'failed'; error: string }
  | { type: 'status'; text: string }
  | { type: 'stdout' | 'stderr'; text: string }
  | { type: 'table'; table: TablePreview }
  | { type: 'image'; src: string }
  | { type: 'post'; method: string; payload: string; array?: Float32Array }
  | { type: 'call'; id: number; method: string; payload: string }
  | { type: 'done'; id: number; ok: true }
  | { type: 'done'; id: number; ok: false; error: string; interrupted: boolean };
