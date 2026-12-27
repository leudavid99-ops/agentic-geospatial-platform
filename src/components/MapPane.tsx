import {
  MapPin, MousePointer2, Pentagon, Ruler, Spline, SquareDashed, Trash2, type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BASEMAPS, type BasemapId } from '../config.ts';
import { clearDrawings, createMap, getMap, setDrawMode } from '../geo/mapController.ts';
import { measure } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import { useMap } from '../store/map.ts';
import type { DrawMode } from '../types.ts';
import { MapFrame } from './MapFrame.tsx';
import { IconButton } from './ui.tsx';

const TOOLS: { mode: DrawMode; icon: LucideIcon; label: string }[] = [
  { mode: 'select', icon: MousePointer2, label: 'Select and inspect' },
  { mode: 'rectangle', icon: SquareDashed, label: 'Draw a bounding box' },
  { mode: 'polygon', icon: Pentagon, label: 'Draw a polygon' },
  { mode: 'linestring', icon: Spline, label: 'Draw a line' },
  { mode: 'point', icon: MapPin, label: 'Draw a point' },
];
const HINTS: Partial<Record<DrawMode, string>> = {
  rectangle: 'Click two opposite corners.',
  polygon: 'Click to add corners. Click the first corner to finish.',
  linestring: 'Click to add points. Click the last point to finish.',
  point: 'Click to place a point.',
};

export function MapPane() {
  const host = useRef<HTMLDivElement>(null);
  const { drawMode, drawn, basemap, measuring } = useMap();
  // The frame and the readout listen to the map, so they mount after it exists.
  const [created, setCreated] = useState(false);
  useEffect(() => {
    const destroy = createMap(host.current!);
    setCreated(true);
    return destroy;
  }, []);
  const last = drawn.at(-1);

  return (
    <section aria-label={t('Map')} className="relative h-full bg-deep">
      <div className="absolute inset-0 pt-5 pl-5"><div ref={host} className="h-full" /></div>
      {created && <MapFrame />}
      <div className="absolute top-8 left-8 z-10 flex flex-col gap-0.5 rounded border border-line bg-shelf p-0.5">
        {TOOLS.map((tool) => (
          <IconButton key={tool.mode} icon={tool.icon} label={t(tool.label)} active={drawMode === tool.mode && !(measuring && tool.mode === 'linestring')} onClick={() => setDrawMode(tool.mode)} />
        ))}
        <IconButton icon={Ruler} label={t('Measure distance')} active={measuring && drawMode === 'linestring'} onClick={() => setDrawMode('linestring', true)} />
        <IconButton icon={Trash2} label={t('Clear drawings')} disabled={!drawn.length} onClick={clearDrawings} />
      </div>
      <select
        aria-label={t('Basemap')} value={basemap} onChange={(e) => useMap.setState({ basemap: e.target.value as BasemapId })}
        className="absolute top-8 right-3 z-10 h-8 rounded border border-line bg-shelf px-2 text-sm"
      >
        {BASEMAPS.map((b) => <option key={b.id} value={b.id}>{t(b.label)}</option>)}
      </select>
      <div className="pointer-events-none absolute inset-x-0 top-8 z-10 flex justify-center px-24">
        {HINTS[drawMode] ? (
          <p className="rounded bg-shelf/95 px-3 py-1.5 text-center">{t(HINTS[drawMode])}</p>
        ) : last ? (
          <p className="rounded bg-shelf/95 px-3 py-1.5 text-center tabular-nums" data-testid="measure">
            <span className="mr-1.5 inline-block size-2 rounded-full bg-mark" />{measure(last.geometry)}
          </p>
        ) : null}
      </div>
      {created && <Readout />}
    </section>
  );
}

/** Pointer position. Written straight to the DOM, because it changes on every mouse move. */
function Readout() {
  const text = useRef<HTMLSpanElement>(null);
  const zoom = useMap((s) => s.view.zoom);
  useEffect(() => {
    const map = getMap();
    if (!map) return;
    const move = (e: { lngLat: { lng: number; lat: number } }) => {
      const lng = ((((e.lngLat.lng + 180) % 360) + 360) % 360) - 180;
      if (text.current) text.current.textContent = `${e.lngLat.lat.toFixed(5)}, ${lng.toFixed(5)}`;
    };
    map.on('mousemove', move);
    return () => void map.off('mousemove', move);
  }, []);
  return (
    <p className="pointer-events-none absolute bottom-9 left-8 z-10 rounded bg-shelf/90 px-2 py-1 text-xs tabular-nums" title="Latitude, longitude">
      <span ref={text}>{t('Lat, lon')}</span>
      <span className="ml-3 text-soft">Zoom {zoom.toFixed(1)}</span>
    </p>
  );
}
