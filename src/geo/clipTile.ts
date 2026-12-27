import { latToY, lonToX, xToLon, yToLat } from './projection.ts';
import { AreaTest, type Area } from './tools.ts';

const areaTests = new WeakMap<Area, AreaTest>();

/** Leaves only the part of a tile inside an area. A tile that lies fully outside is not even fetched. */
export async function clipTile(area: Area | null, z: number, x: number, y: number, render: () => Promise<ImageBitmap>): Promise<ImageBitmap> {
  if (!area) return render();
  let test = areaTests.get(area);
  if (!test) areaTests.set(area, (test = new AreaTest(area)));
  const n = 2 ** z;
  const where = test.box([xToLon(x / n), yToLat((y + 1) / n), xToLon((x + 1) / n), yToLat(y / n)]);
  if (where === 'in') return render();
  if (where === 'out') return createImageBitmap(new ImageData(1, 1));
  const image = await render();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d')!;
  ctx.beginPath();
  const polygons = area.geometry.type === 'Polygon' ? [area.geometry.coordinates] : area.geometry.coordinates;
  for (const ring of polygons.flat()) {
    ring.forEach(([lon, lat], i) => ctx[i ? 'lineTo' : 'moveTo']((lonToX(lon!) * n - x) * image.width, (latToY(lat!) * n - y) * image.height));
    ctx.closePath();
  }
  ctx.clip('evenodd');
  ctx.drawImage(image, 0, 0);
  return canvas.transferToImageBitmap();
}
