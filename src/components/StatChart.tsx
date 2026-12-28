import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Bin } from '../geo/statistics.ts';
import { getLanguage, t } from '../i18n.ts';

/** The charts of the evaluation. Colors are written into the drawing, so that a saved image looks the same. */
const INK = { mark: '#6fb7c9', quiet: '#5b7681', text: '#e3ecec', soft: '#a3b8be', line: '#2f4b59', surface: '#182b36' };
const FONT = "'Barlow', system-ui, sans-serif";

let ruler: CanvasRenderingContext2D | null = null;
function widthOf(text: string, size: number, bold = false): number {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = `${bold ? 600 : 400} ${size}px ${FONT}`;
  return ruler.measureText(text).width;
}
function shorten(text: string, size: number, room: number): string {
  if (widthOf(text, size) <= room) return text;
  let n = text.length;
  while (n > 1 && widthOf(`${text.slice(0, n)}…`, size) > room) n--;
  return `${text.slice(0, n).trimEnd()}…`;
}
export const short = (v: number) => v.toLocaleString(getLanguage(), { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 1 : 3 });

/** A drawing as wide as its place, with a readout for the mark under the pointer or in focus. */
function Chart({ height, label, children }: { height: number; label: string; children: (width: number, show: (at: { x: number; y: number; value: string; name: string } | null) => void) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [tip, setTip] = useState<{ x: number; y: number; value: string; name: string } | null>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={box} className="relative" data-chart>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={label} fontFamily={FONT} onPointerLeave={() => setTip(null)}>
        {width > 0 && children(width, setTip)}
      </svg>
      {tip && (
        <p className="pointer-events-none absolute z-10 max-w-52 -translate-x-1/2 -translate-y-full rounded border border-line bg-raised px-2 py-1 text-xs" style={{ left: Math.max(70, Math.min(width - 70, tip.x)), top: tip.y - 4 }}>
          <b className="block font-semibold tabular-nums">{tip.value}</b><span className="text-soft">{tip.name}</span>
        </p>
      )}
    </div>
  );
}

/** The top corners are round, the foot is square. */
const column = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};
const bar = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, h / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
};

/** How many objects have which value, with the average as a line. */
export function Histogram({ bins, mean, unit, field }: { bins: Bin[]; mean: number; unit: string; field: string }) {
  const height = 168;
  const [top, foot, left, right] = [22, 34, 26, 6];
  const most = Math.max(...bins.map((b) => b.count));
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000].find((s) => most / s <= 4) ?? 100_000;
  const high = Math.ceil(most / step) * step;
  const [from, to] = [bins[0]!.from, bins.at(-1)!.to];
  return (
    <Chart height={height} label={t('Distribution of {field}', { field })}>
      {(width, show) => {
        const x = (v: number) => left + ((v - from) / (to - from)) * (width - left - right);
        const y = (n: number) => top + (1 - n / high) * (height - top - foot);
        const edges = [...bins.map((b) => b.from), to];
        // As many labels along the foot as fit.
        const every = Math.ceil(edges.length / Math.max(1, Math.floor((width - left) / (Math.max(...edges.map((e) => widthOf(short(e), 11))) + 12))));
        const average = `Ø ${short(mean)}${unit}`;
        const half = widthOf(average, 11.5, true) / 2;
        const objects = t('Objects');
        return (
          <>
            {Array.from({ length: high / step + 1 }, (_, i) => i * step).map((n) => (
              <g key={n}>
                <line x1={left} x2={width - right} y1={y(n)} y2={y(n)} stroke={INK.line} />
                <text x={left - 5} y={y(n)} dy="0.35em" textAnchor="end" fontSize={11} fill={INK.soft}>{short(n)}</text>
              </g>
            ))}
            {bins.map((b) => {
              const [x1, x2] = [x(b.from), x(b.to)];
              const name = `${short(b.from)}–${short(b.to)}${unit}`;
              const value = b.count === 1 ? t('1 object') : t('{n} objects', { n: short(b.count) });
              const on = () => show({ x: (x1 + x2) / 2, y: y(b.count), value, name });
              return (
                <g key={b.from} className="group outline-none" tabIndex={0} role="img" aria-label={`${name}: ${value}`} onPointerMove={on} onFocus={on} onBlur={() => show(null)}>
                  {b.count > 0 && <path d={column(x1 + 1, y(b.count), Math.max(1, x2 - x1 - 2), y(0) - y(b.count))} fill={INK.mark} className="group-hover:brightness-125 group-focus-visible:brightness-125" />}
                  <rect x={x1} y={top} width={x2 - x1} height={height - top - foot} fill="transparent" />
                </g>
              );
            })}
            {edges.map((e, i) => i % every === 0 && <text key={e} x={x(e)} y={height - foot + 14} textAnchor={i === 0 ? 'start' : i === edges.length - 1 ? 'end' : 'middle'} fontSize={11} fill={INK.soft}>{short(e)}</text>)}
            <text x={(left + width - right) / 2} y={height - 5} textAnchor="middle" fontSize={11} fill={INK.soft}>{shorten(unit ? `${field} (${unit.trim()})` : field, 11, width - left)}</text>
            <line x1={x(mean)} x2={x(mean)} y1={top - 4} y2={y(0)} stroke={INK.text} strokeWidth={1.5} strokeDasharray="6 4" pointerEvents="none" />
            <text x={0} y={11} fontSize={11} fill={INK.soft}>{objects}</text>
            <text x={Math.max(widthOf(objects, 11) + 10 + half, Math.min(width - right - half, x(mean)))} y={11} textAnchor="middle" fontSize={11.5} fontWeight={600} fill={INK.text}>{average}</text>
          </>
        );
      }}
    </Chart>
  );
}

export interface BarRow {
  name: string;
  value: number;
  /** The number at the end of the bar. */
  text: string;
  /** More, for the readout. */
  detail: string;
  /** Not a real value, such as "not published". */
  quiet?: boolean;
}
/** One bar per row, with its name above it. */
export function Bars({ rows, label, most = Math.max(...rows.map((r) => r.value)) }: { rows: BarRow[]; label: string; most?: number }) {
  const line = 34;
  return (
    <Chart height={rows.length * line} label={label}>
      {(width, show) => rows.map((r, i) => {
        const room = Math.max(...rows.map((o) => widthOf(o.text, 12))) + 8;
        const long = most > 0 ? (Math.max(0, r.value) / most) * (width - room) : 0;
        const y = i * line;
        const on = () => show({ x: Math.max(70, long / 2), y: y + 14, value: r.detail, name: r.name });
        return (
          <g key={`${i} ${r.name}`} className="group outline-none" tabIndex={0} role="img" aria-label={`${r.name}: ${r.detail}`} onPointerMove={on} onFocus={on} onBlur={() => show(null)}>
            <text x={0} y={y + 12} fontSize={12} fill={INK.text}>{shorten(r.name, 12, width)}</text>
            <line x1={0} x2={0} y1={y + 17} y2={y + 29} stroke={INK.line} />
            {long > 0 && <path d={bar(0, y + 18, Math.max(1.5, long), 10)} fill={r.quiet ? INK.quiet : INK.mark} className="group-hover:brightness-125 group-focus-visible:brightness-125" />}
            <text x={long + 6} y={y + 27} fontSize={12} fill={INK.soft}>{r.text}</text>
            <rect x={0} y={y} width={width} height={line} fill="transparent" />
          </g>
        );
      })}
    </Chart>
  );
}

/** The chart as a picture, with its title and what it is based on. */
export async function chartImage(svg: SVGSVGElement, title: string, notes: string[]): Promise<Blob> {
  const scale = 3;
  const pad = 16;
  const [w, h] = [svg.width.baseVal.value, svg.height.baseVal.value];
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(w * scale));
  copy.setAttribute('height', String(h * scale));
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await image.decode();
  const wrap = (text: string, size: number, bold = false) => {
    const lines: string[] = [];
    for (const word of text.split(' ')) {
      const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
      if (lines.length && widthOf(longer, size, bold) <= w) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines;
  };
  const head = wrap(title, 14, true);
  const foot = notes.flatMap((n) => wrap(n, 11));
  const canvas = document.createElement('canvas');
  canvas.width = (w + 2 * pad) * scale;
  canvas.height = (h + 2 * pad + head.length * 18 + 8 + foot.length * 15 + 8) * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.fillStyle = INK.surface;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'top';
  let y = pad;
  ctx.fillStyle = INK.text;
  ctx.font = `600 14px ${FONT}`;
  for (const l of head) { ctx.fillText(l, pad, y); y += 18; }
  y += 8;
  ctx.drawImage(image, pad, y, w, h);
  y += h + 8;
  ctx.fillStyle = INK.soft;
  ctx.font = `400 11px ${FONT}`;
  for (const l of foot) { ctx.fillText(l, pad, y); y += 15; }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error(t('The browser could not create the image.'));
  return blob;
}
