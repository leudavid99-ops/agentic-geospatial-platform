import proj4 from 'proj4';

export type Transform = (x: number, y: number) => [number, number];
const LONLAT = '+proj=longlat +datum=WGS84 +no_defs';

const SWISS = '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +ellps=bessel +towgs84=674.374,15.056,405.346 +units=m +no_defs';

/** Turns "EPSG:32632" or a proj4 string into a proj4 string. */
export function resolveCrs(crs: string): string {
  const text = crs.trim();
  if (text.startsWith('+')) return text;
  const code = Number(/^(?:EPSG:)?(\d+)$/i.exec(text)?.[1]);
  if (code === 4326) return LONLAT;
  if (code === 3857) {
    return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs';
  }
  // Switzerland: LV95, and LV03 before it.
  if (code === 2056) return `${SWISS} +x_0=2600000 +y_0=1200000`;
  if (code === 21781) return `${SWISS} +x_0=600000 +y_0=200000`;
  if (code > 25827 && code <= 25838) return `+proj=utm +zone=${code - 25800} +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs`;
  if (code > 32600 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code > 32700 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  throw new Error(
    `The browser cannot resolve the coordinate system "${crs}". Pass a proj4 string, or reproject to EPSG:4326, EPSG:3857, EPSG:2056 or a UTM zone.`,
  );
}

export function transformer(crs: string): { forward: Transform; inverse: Transform } {
  const def = resolveCrs(crs);
  if (def === LONLAT) {
    const same: Transform = (x, y) => [x, y];
    return { forward: same, inverse: same };
  }
  const p = proj4(LONLAT, def);
  return {
    forward: (x, y) => p.forward([x, y]) as [number, number],
    inverse: (x, y) => p.inverse([x, y]) as [number, number],
  };
}

const MAX_LAT = 85.0511287798066;
export const lonToX = (lon: number) => (lon + 180) / 360;
export const latToY = (lat: number) => {
  const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
export const xToLon = (x: number) => x * 360 - 180;
export const yToLat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
