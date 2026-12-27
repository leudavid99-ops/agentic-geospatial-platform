import {
  BookOpen, Download, Import, PanelLeftClose, PanelLeftOpen, Play, Settings, Sparkles, Square,
} from 'lucide-react';
import { runCode, stopRun } from '../engine/run.ts';
import { exportGeoJson, exportMapImage, exportNotebook } from '../geo/exporters.ts';
import { addSampleLayer, SAMPLES } from '../samples/index.ts';
import { useLayers } from '../store/layers.ts';
import { errorText, notify, openCode, useWorkspace } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { IconButton, Menu } from './ui.tsx';

export const MOD = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl ';

export function Toolbar({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const { projectName, language, running, copilotOpen } = useWorkspace();
  const layers = useLayers((s) => s.layers);
  const vectors = layers.filter((l): l is VectorLayer => l.kind === 'vector');

  const loadSample = async (id: string) => {
    const sample = SAMPLES.find((s) => s.id === id)!;
    try {
      for (const name of sample.layers ?? []) await addSampleLayer(name);
      openCode(sample.language, sample.code);
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-shelf px-2">
      <IconButton
        icon={sidebarOpen ? PanelLeftClose : PanelLeftOpen}
        label={sidebarOpen ? 'Hide side panel' : 'Show side panel'} onClick={onToggleSidebar}
      />
      <img src="/favicon.svg" alt="" className="ml-0.5 size-6 max-sm:hidden" />
      <input
        aria-label="Project name" value={projectName} spellCheck={false}
        onChange={(e) => useWorkspace.setState({ projectName: e.target.value })}
        onBlur={(e) => !e.target.value.trim() && useWorkspace.setState({ projectName: 'Untitled project' })}
        className="h-8 w-44 min-w-0 shrink rounded border border-transparent bg-transparent px-1.5 text-base font-semibold hover:border-line focus:border-shoal focus:outline-none max-sm:w-24"
      />
      {running ? (
        <button type="button" className="btn btn-line text-bad" onClick={stopRun}>
          <Square size={14} fill="currentColor" /> Stop
        </button>
      ) : (
        <button
          type="button" className="btn btn-main" title={`Run (${MOD}Enter)`}
          onClick={() => void runCode(language, useWorkspace.getState().code[language])}
        >
          <Play size={14} fill="currentColor" /> Run
          <kbd className="font-sans text-xs font-normal opacity-70 max-lg:hidden">{MOD}Enter</kbd>
        </button>
      )}
      <Menu
        label="Samples" icon={BookOpen}
        items={SAMPLES.map((s) => ({ label: s.title, detail: `${s.language === 'sql' ? 'SQL' : 'Python'}. ${s.summary}`, onSelect: () => void loadSample(s.id) }))}
      />
      <button type="button" className="btn" title="Import data" onClick={() => useWorkspace.setState({ dialog: 'import' })}>
        <Import size={16} strokeWidth={1.8} /> <span className="max-xl:sr-only">Import data</span>
      </button>
      <Menu
        label="Export" icon={Download}
        items={[
          { label: 'Map image', detail: 'PNG of the current view', onSelect: () => void exportMapImage().catch((e: unknown) => notify(errorText(e), 'error')) },
          {
            label: 'Jupyter notebook', detail: 'Both editor tabs, with layers embedded',
            onSelect: () => {
              const skipped = exportNotebook();
              if (skipped.length) notify(`Too large to embed, so left out: ${skipped.join(', ')}`);
            },
          },
          ...vectors.slice(0, 12).map((l) => ({ label: `${l.name} as GeoJSON`, onSelect: () => exportGeoJson(l) })),
          ...(vectors.length ? [] : [{ label: 'GeoJSON', detail: 'Add a vector layer first', disabled: true, onSelect: () => {} }]),
        ]}
      />
      <div className="flex-1" />
      <button
        type="button" aria-pressed={copilotOpen} className={`btn ${copilotOpen ? 'bg-raised' : ''}`} title="Copilot"
        onClick={() => useWorkspace.setState({ copilotOpen: !copilotOpen })}
      >
        <Sparkles size={16} strokeWidth={1.8} /> <span className="max-lg:sr-only">Copilot</span>
      </button>
      <IconButton icon={Settings} label="AI and backend settings" onClick={() => useWorkspace.setState({ dialog: 'settings' })} />
    </header>
  );
}
