import type { BBox, Metadata } from '../types.ts';

export type ServiceType = 'WMS' | 'WMTS' | 'WFS';

/** One layer of a map or feature service. */
export interface ServiceLayer {
  service: ServiceType;
  /** An OGC API Features, the successor of WFS. */
  api?: boolean;
  /** Address of the service. For WMTS, of its capabilities. */
  url: string;
  /** Name the service knows the layer by. */
  name: string;
  title: string;
  /** Who publishes it, such as KT_ZH. Empty for an address the user typed. */
  owner: string;
  bbox: BBox | null;
  legend: string | null;
  metadata?: Metadata | null;
}

export const serviceName = (l: ServiceLayer) => (l.api ? 'OGC API' : l.service);
