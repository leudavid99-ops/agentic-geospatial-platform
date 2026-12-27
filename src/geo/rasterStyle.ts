import type { RasterStyle } from '../types.ts';

/** Fills in a raster style from whatever the caller gave. */
export function rasterStyle(
  bandCount: number, o: Partial<RasterStyle> = {}, given: { bands?: number[] | null } = {},
): RasterStyle {
  const bands = given.bands ?? o.bands ?? (bandCount >= 3 ? [1, 2, 3] : [1]);
  if (o.mode === 'normalized-difference' && bands.length !== 2) {
    throw new Error('A normalized difference needs exactly two bands, for example bands=[4, 1].');
  }
  if (o.mode !== 'normalized-difference' && bands.length !== 1 && bands.length !== 3) {
    throw new Error(`Use one band for a colour ramp or three for red, green and blue. Got ${bands.length}.`);
  }
  return {
    ramp: o.mode === 'normalized-difference' ? 'vegetation' : 'viridis',
    range: null, scale: 1, offset: 0, nodata: null,
    ...o,
    bands,
    mode: o.mode ?? (bands.length === 3 ? 'rgb' : 'single'),
  };
}
