import { Code2, Download, Import, Settings } from 'lucide-react';
import { exportGeoJson, exportMapImage, exportNotebook } from '../geo/exporters.ts';
import { t } from '../i18n.ts';
import { useLayers } from '../store/layers.ts';
import { errorText, notify, openPanel, useWorkspace } from '../store/workspace.ts';
import type { VectorLayer } from '../types.ts';
import { PanelBar } from './Sidebar.tsx';
import { IconButton, Menu } from './ui.tsx';

export function Toolbar() {
  const { projectName, codeOpen } = useWorkspace();
  const vectors = useLayers((s) => s.layers).filter((l): l is VectorLayer => l.kind === 'vector');
  const untitled = projectName === 'Untitled project';
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-shelf px-3">
      <img src="/favicon.svg" alt="GeoAI Workbench" className="size-6 shrink-0 max-sm:hidden" />
      <input
        aria-label={t('Project name')} value={untitled ? '' : projectName} placeholder={t('Untitled project')} spellCheck={false}
        onChange={(e) => useWorkspace.setState({ projectName: e.target.value || 'Untitled project' })}
        className="h-8 w-56 min-w-0 shrink rounded border border-transparent bg-transparent px-1.5 text-base font-semibold placeholder:text-ink hover:border-line focus:border-shoal focus:outline-none max-sm:hidden"
      />
      <div className="flex-1" />
      <button type="button" className="btn" title={t('Import data')} onClick={() => openPanel('import')}>
        <Import size={16} strokeWidth={1.8} /> <span className="max-lg:sr-only">{t('Import data')}</span>
      </button>
      <Menu
        label={t('Export')} icon={Download}
        items={[
          { label: t('Map image'), detail: t('PNG of the current view'), onSelect: () => void exportMapImage().catch((e: unknown) => notify(errorText(e), 'error')) },
          {
            label: t('Jupyter notebook'), detail: t('Both editor tabs, with layers embedded'),
            onSelect: () => {
              const skipped = exportNotebook();
              if (skipped.length) notify(t('Too large to embed, so left out: {names}', { names: skipped.join(', ') }));
            },
          },
          ...vectors.slice(0, 12).map((l) => ({ label: t('{name} as GeoJSON', { name: l.name }), onSelect: () => exportGeoJson(l) })),
          ...(vectors.length ? [] : [{ label: 'GeoJSON', detail: t('Add a vector layer first'), disabled: true, onSelect: () => {} }]),
        ]}
      />
      <span className="mx-1.5 h-5 w-px shrink-0 bg-line" aria-hidden />
      <PanelBar />
      <button
        type="button" aria-pressed={codeOpen} title={t('Code')} className={`btn ${codeOpen ? 'bg-raised !text-shoal' : ''}`}
        onClick={() => useWorkspace.setState({ codeOpen: !codeOpen })}
      >
        <Code2 size={16} strokeWidth={1.8} /> <span className="max-lg:sr-only">{t('Code')}</span>
      </button>
      <span className="mx-1.5 h-5 w-px shrink-0 bg-line max-sm:hidden" aria-hidden />
      <IconButton icon={Settings} label={t('Settings')} onClick={() => openPanel('settings')} />
    </header>
  );
}
