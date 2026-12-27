import { useEffect, useRef } from 'react';
import { getMap } from '../geo/mapController.ts';

const STEPS = [30, 20, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001, 0.0005];
const SIZE = 20;

const label = (v: number, step: number, pos: string, neg: string) => {
  const digits = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) - 1e-9) + (step === 0.25 ? 1 : 0));
  const wrapped = pos === 'E' ? ((((v + 180) % 360) + 360) % 360) - 180 : v;
  return `${Math.abs(wrapped).toFixed(digits)}°${Math.abs(wrapped) < 1e-9 ? '' : wrapped > 0 ? pos : neg}`;
};

/** The graduated border of a printed chart: alternating bars mark even steps of longitude and latitude. */
export function MapFrame() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const map = getMap();
    const canvas = ref.current!;
    if (!map) return;
    const draw = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      const ratio = devicePixelRatio;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      const c = canvas.getContext('2d')!;
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, w, h);
      c.fillStyle = '#182b36';
      c.fillRect(0, 0, w, SIZE);
      c.fillRect(0, 0, SIZE, h);
      // With a tilted or turned map the border would be wrong, so it stays blank.
      if (map.getBearing() !== 0 || map.getPitch() !== 0) return;
      const inner = { w: w - SIZE, h: h - SIZE };
      const west = map.unproject([0, 0]).lng;
      const east = map.unproject([inner.w, 0]).lng;
      if (!(east > west)) return;
      const step = STEPS.findLast((s) => (inner.w * s) / (east - west) >= 92) ?? 30;
      const north = map.unproject([0, 0]).lat;
      const south = map.unproject([0, inner.h]).lat;
      c.font = "500 10.5px 'Barlow', sans-serif";
      c.textBaseline = 'middle';
      const bar = (i: number) => (i % 2 === 0 ? '#dce7e8' : '#3f5f6e');

      c.save();
      c.beginPath();
      c.rect(SIZE, 0, inner.w, SIZE);
      c.clip();
      for (let i = Math.floor(west / step); i * step <= east; i++) {
        const x0 = SIZE + map.project([i * step, 0]).x;
        const x1 = SIZE + map.project([(i + 1) * step, 0]).x;
        c.fillStyle = bar(i);
        c.fillRect(x0, SIZE - 4, x1 - x0, 4);
        c.fillStyle = '#a3b8be';
        c.fillText(label(i * step, step, 'E', 'W'), x0 + 4, SIZE / 2 - 2);
      }
      c.restore();
      c.save();
      c.beginPath();
      c.rect(0, SIZE, SIZE, inner.h);
      c.clip();
      const lng = map.getCenter().lng;
      for (let i = Math.max(Math.floor(south / step), Math.ceil(-85 / step)); i * step <= Math.min(north, 85); i++) {
        const y0 = SIZE + map.project([lng, i * step]).y;
        const y1 = SIZE + map.project([lng, Math.min(85.05, (i + 1) * step)]).y;
        c.fillStyle = bar(i);
        c.fillRect(SIZE - 4, y1, 4, y0 - y1);
        if (y0 - y1 < 44) continue;
        c.save();
        c.translate(SIZE / 2 - 2, y0 - 4);
        c.rotate(-Math.PI / 2);
        c.fillStyle = '#a3b8be';
        c.fillText(label(i * step, step, 'N', 'S'), 0, 0);
        c.restore();
      }
      c.restore();
    };
    map.on('move', draw);
    map.on('resize', draw);
    void document.fonts.ready.then(draw);
    draw();
    return () => {
      map.off('move', draw);
      map.off('resize', draw);
    };
  }, []);
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5] size-full" />;
}
