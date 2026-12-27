import * as turf from '@turf/turf';
import type { Feature, Geometry, Position } from 'geojson';
import { transformer, type Transform } from './projection.ts';

/**
 * Areas and lengths in metres. Turf treats the Earth as a sphere, which makes an area in Switzerland
 * about 0.3 % too small. Here Swiss shapes are measured in LV95, as the land survey does, and all
 * others on the WGS84 ellipsoid.
 */
const A = 6_378_137;
const E2 = 0.00669437999014;
const RAD = Math.PI / 180;
/** Radii of curvature: along the meridian, and across it. */
function radii(lat: number): [m: number, n: number] {
  const w = 1 - E2 * Math.sin(lat * RAD) ** 2;
  return [(A * (1 - E2)) / w ** 1.5, A / Math.sqrt(w)];
}

let toSwiss: Transform | undefined;
const swiss = (x: number, y: number) => (toSwiss ??= transformer('EPSG:2056').forward)(x, y);
function inSwitzerland(g: Geometry): boolean {
  const [w, s, e, n] = turf.bbox(g);
  return w! >= 5.8 && e! <= 10.6 && s! >= 45.7 && n! <= 47.9;
}

const simple = (g: Geometry): Geometry[] => {
  switch (g.type) {
    case 'GeometryCollection': return g.geometries.flatMap(simple);
    case 'MultiPolygon': return g.coordinates.map((coordinates) => ({ type: 'Polygon', coordinates }));
    case 'MultiLineString': return g.coordinates.map((coordinates) => ({ type: 'LineString', coordinates }));
    default: return [g];
  }
};
const geometry = (g: Geometry | Feature): Geometry => (g.type === 'Feature' ? g.geometry : g);

/** Square metres. Zero for points and lines. */
export function areaOf(shape: Geometry | Feature): number {
  let sum = 0;
  for (const g of simple(geometry(shape))) {
    if (g.type !== 'Polygon' || !g.coordinates[0]?.length) continue;
    if (inSwitzerland(g)) {
      g.coordinates.forEach((ring, i) => (sum += (i ? -1 : 1) * ringArea(ring)));
    } else {
      const [, s, , n] = turf.bbox(g);
      const [m, across] = radii((s! + n!) / 2);
      sum += (turf.area(g) * m * across) / turf.earthRadius ** 2;
    }
  }
  return sum;
}
function ringArea(ring: Position[]): number {
  const [x0, y0] = swiss(ring[0]![0]!, ring[0]![1]!);
  let [twice, px, py] = [0, 0, 0];
  for (const [lon, lat] of ring) {
    const [east, north] = swiss(lon!, lat!);
    const [x, y] = [east - x0, north - y0];
    twice += px * y - x * py;
    [px, py] = [x, y];
  }
  return Math.abs(twice) / 2;
}

/** Metres. Zero for points and polygons. */
export function lengthOf(shape: Geometry | Feature): number {
  let sum = 0;
  for (const g of simple(geometry(shape))) if (g.type === 'LineString') sum += pathLength(g.coordinates);
  return sum;
}
/** The length of all edges of a polygon, holes included. */
export function perimeterOf(shape: Geometry | Feature): number {
  let sum = 0;
  for (const g of simple(geometry(shape))) if (g.type === 'Polygon') for (const ring of g.coordinates) sum += pathLength(ring);
  return sum;
}
function pathLength(path: Position[]): number {
  if (path.length < 2) return 0;
  const local = inSwitzerland({ type: 'LineString', coordinates: path });
  let sum = 0;
  for (let i = 1; i < path.length; i++) {
    const [x1, y1] = path[i - 1] as [number, number];
    const [x2, y2] = path[i] as [number, number];
    if (local) {
      const [a, b] = [swiss(x1, y1), swiss(x2, y2)];
      sum += Math.hypot(b[0] - a[0], b[1] - a[1]);
    } else if (Math.abs(x2 - x1) + Math.abs(y2 - y1) > 2) {
      sum += turf.distance([x1, y1], [x2, y2], { units: 'meters' });
    } else {
      const mid = (y1 + y2) / 2;
      const [m, across] = radii(mid);
      sum += Math.hypot((x2 - x1) * RAD * across * Math.cos(mid * RAD), (y2 - y1) * RAD * m);
    }
  }
  return sum;
}
