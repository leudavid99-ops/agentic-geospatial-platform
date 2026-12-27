import { FileCode2, Layers, Map as MapIcon, Satellite, Shapes, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { openPanel, useWorkspace, type PanelId } from '../store/workspace.ts';
import { FilesPanel } from './FilesPanel.tsx';
import { LayersPanel } from './LayersPanel.tsx';
import { ServicesPanel } from './ServicesPanel.tsx';
import { StacPanel } from './StacPanel.tsx';
import { ToolsPanel } from './ToolsPanel.tsx';
import { IconButton } from './ui.tsx';

const TABS = [
  { id: 'layers', label: 'Layers', icon: Layers, panel: LayersPanel },
  { id: 'services', label: 'Geoservices', icon: MapIcon, panel: ServicesPanel },
  { id: 'tools', label: 'Tools', icon: Shapes, panel: ToolsPanel },
  { id: 'imagery', label: 'Imagery', icon: Satellite, panel: StacPanel },
  { id: 'scripts', label: 'Scripts', icon: FileCode2, panel: FilesPanel },
] as const satisfies { id: PanelId; [k: string]: unknown }[];

/** Buttons over the map that open the panel. */
export function PanelBar() {
  const panel = useWorkspace((s) => s.panel);
  const count = useLayers((s) => s.layers.length);
  return (
    <div role="tablist" aria-label={t('Panels')} className="flex shrink-0 items-center">
      {TABS.map(({ id, label, icon: Icon }) => (
        <button
          key={id} type="button" role="tab" aria-selected={panel === id} title={t(label)}
          onClick={() => (panel === id ? useWorkspace.setState({ panel: null }) : openPanel(id))}
          className={`btn ${panel === id ? 'bg-raised !text-shoal' : ''}`}
        >
          <Icon size={16} strokeWidth={1.8} /> <span className="max-lg:sr-only">{t(label)}</span>
          {id === 'layers' && count > 0 && <span className="text-xs text-soft tabular-nums max-lg:hidden" aria-hidden>{count}</span>}
        </button>
      ))}
    </div>
  );
}

const WIDTH = { usual: 288, min: 240, key: 'side-panel-width' };
const savedWidth = () => {
  const v = Number(localStorage.getItem(WIDTH.key));
  return v >= WIDTH.min ? v : WIDTH.usual;
};

/** The edge of the side panel. Drag it, use the arrow keys, or double-click for the usual width. */
function Edge({ panel, onResize }: { panel: React.RefObject<HTMLElement | null>; onResize: (width: number) => void }) {
  const from = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  // The style sheet keeps room for chat and map, so the real width counts, not the wanted one.
  const width = () => panel.current!.getBoundingClientRect().width;
  const set = (v: number) => onResize(Math.max(WIDTH.min, Math.round(v)));
  const end = () => {
    if (!from.current) return;
    from.current = null;
    setActive(false);
    set(width());
  };
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={t('Resize side panel')} title={t('Drag to resize, double-click to reset')} tabIndex={0}
      data-separator={active ? 'active' : undefined} className="splitter-x shrink-0 cursor-col-resize touch-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = { x: e.clientX, width: width() };
        setActive(true);
      }}
      onPointerMove={(e) => from.current && set(from.current.width + from.current.x - e.clientX)}
      onPointerUp={end} onLostPointerCapture={end}
      onDoubleClick={() => set(WIDTH.usual)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
        if (!step) return;
        e.preventDefault();
        set(width() + step);
      }}
    />
  );
}

export function Sidebar({ floating }: { floating: boolean }) {
  const panel = useWorkspace((s) => s.panel);
  const close = () => useWorkspace.setState({ panel: null });
  const tab = TABS.find((x) => x.id === panel);
  const aside = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(savedWidth);
  const resize = (v: number) => {
    setWidth(v);
    localStorage.setItem(WIDTH.key, String(v));
  };
  return (
    <>
      {floating && tab && <button type="button" aria-label={t('Close panel')} className="absolute inset-0 z-20 bg-deep/60" onClick={close} />}
      {!floating && tab && <Edge panel={aside} onResize={resize} />}
      <aside
        ref={aside} style={{ width, maxWidth: floating ? 'calc(100% - 2.5rem)' : 'max(15rem, calc(100% - 32rem))' }}
        aria-label={tab ? t(tab.label) : undefined} hidden={!tab}
        className={`shrink-0 flex-col bg-shelf ${tab ? 'flex' : ''} ${floating ? 'absolute inset-y-0 right-0 z-30' : ''}`}
      >
        {floating && tab && <div className="absolute inset-y-0 right-full flex"><Edge panel={aside} onResize={resize} /></div>}
        <header className="flex h-9 shrink-0 items-center justify-between border-b border-line pr-1 pl-3">
          <h2 className="font-semibold">{tab && t(tab.label)}</h2>
          <IconButton icon={X} label={t('Close panel')} onClick={close} />
        </header>
        {/* Panels stay mounted so a search survives switching. */}
        {TABS.map(({ id, panel: Panel }) => (
          <div key={id} className={`min-h-0 flex-1 overflow-y-auto ${panel === id ? '' : 'hidden'}`}><Panel /></div>
        ))}
      </aside>
    </>
  );
}
