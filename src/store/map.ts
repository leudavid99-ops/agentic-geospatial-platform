import { create } from 'zustand';
import type { BasemapId } from '../config.ts';
import type { BBox, DrawMode, DrawnFeature } from '../types.ts';

export interface ViewState {
  center: [number, number];
  zoom: number;
}
interface MapState {
  bbox: BBox;
  view: ViewState;
  basemap: BasemapId;
  drawMode: DrawMode;
  drawn: DrawnFeature[];
  measuring: boolean;
}

export const INITIAL_VIEW: ViewState = { center: [8.54, 47.37], zoom: 10 };

export const useMap = create<MapState>(() => ({
  bbox: [8.2, 47.2, 8.9, 47.55],
  view: INITIAL_VIEW,
  basemap: 'dark',
  drawMode: 'select',
  drawn: [],
  measuring: false,
}));
