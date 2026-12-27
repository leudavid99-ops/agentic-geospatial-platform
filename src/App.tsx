import { useEffect, useState } from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { importAll } from './agent/agent.ts';
import { Chat } from './components/Chat.tsx';
import { ConsolePane } from './components/ConsolePane.tsx';
import { EditorPane } from './components/EditorPane.tsx';
import { ExportDialog } from './components/ExportDialog.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { MapPane } from './components/MapPane.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Toolbar } from './components/Toolbar.tsx';
import { runCode } from './engine/run.ts';
import { t } from './i18n.ts';
import { useSettings } from './store/settings.ts';
import { useWorkspace } from './store/workspace.ts';

const NARROW = '(max-width: 900px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return narrow;
}

export function App() {
  const { dialog, notice, codeOpen } = useWorkspace();
  const language = useSettings((s) => s.language);
  const narrow = useNarrow();
  const [dropping, setDropping] = useState(false);
  const columns = useDefaultLayout({ id: narrow ? 'chat-rows' : 'chat-columns', storage: localStorage });
  const center = useDefaultLayout({ id: 'map-code', storage: localStorage });
  useEffect(() => void (document.documentElement.lang = language), [language]);
  // The side panel would cover the map on a phone, so it starts closed there.
  useEffect(() => {
    if (narrow) useWorkspace.setState({ panel: null });
  }, [narrow]);

  // Monaco handles the shortcut while it has focus; this covers the rest of the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.defaultPrevented && useWorkspace.getState().codeOpen) {
        e.preventDefault();
        const { language: tab, code } = useWorkspace.getState();
        void runCode(tab, code[tab]);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      void importAll([...e.dataTransfer!.files]);
    };
    // Capture, so that Monaco does not insert the file path into the editor.
    addEventListener('dragover', over, true);
    addEventListener('dragleave', leave, true);
    addEventListener('drop', drop, true);
    return () => {
      removeEventListener('dragover', over, true);
      removeEventListener('dragleave', leave, true);
      removeEventListener('drop', drop, true);
    };
  }, []);

  const chat = <Panel id="chat" defaultSize={narrow ? '52%' : '36%'} minSize={narrow ? '25%' : '20rem'} maxSize={narrow ? '75%' : '60%'}><Chat /></Panel>;
  return (
    <div className="flex h-full flex-col">
      <Toolbar />
      <main className="relative flex min-h-0 flex-1">
        <Group
          key={narrow ? 'rows' : 'columns'}
          orientation={narrow ? 'vertical' : 'horizontal'}
          defaultLayout={columns.defaultLayout}
          onLayoutChanged={columns.onLayoutChanged}
          className="min-w-0 flex-1"
        >
          {!narrow && chat}
          {!narrow && <Separator className="splitter-x" aria-label={t('Resize chat and map')} />}
          <Panel id="map" defaultSize={narrow ? '48%' : '64%'} minSize="25%">
            <Group orientation="vertical" defaultLayout={codeOpen ? center.defaultLayout : undefined} onLayoutChanged={codeOpen ? center.onLayoutChanged : undefined}>
              <Panel id="map-view" defaultSize={codeOpen ? '55%' : '100%'} minSize="15%"><MapPane /></Panel>
              {codeOpen && <Separator className="splitter-y" aria-label={t('Resize map and code')} />}
              {codeOpen && (
                <Panel id="code" defaultSize="45%" minSize="20%">
                  <Group orientation={narrow ? 'vertical' : 'horizontal'}>
                    <Panel id="editor" defaultSize="58%" minSize="20%"><EditorPane /></Panel>
                    <Separator className={narrow ? 'splitter-y' : 'splitter-x'} aria-label={t('Resize editor and console')} />
                    <Panel id="console" defaultSize="42%" minSize="15%"><ConsolePane /></Panel>
                  </Group>
                </Panel>
              )}
            </Group>
          </Panel>
          {narrow && <Separator className="splitter-y" aria-label={t('Resize chat and map')} />}
          {narrow && chat}
        </Group>
        <Sidebar floating={narrow} />
        {dropping && (
          <div className="pointer-events-none absolute inset-2 z-40 grid place-items-center rounded border-2 border-dashed border-shoal bg-deep/85 text-center">
            <p className="text-lg font-medium">
              {t('Drop to add to the map')}
              <span className="block text-sm font-normal text-soft">{t('GeoJSON, GeoParquet, CSV with coordinates, GeoTIFF, zipped Shapefile')}</span>
            </p>
          </div>
        )}
      </main>
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'import' && <ImportDialog />}
      {dialog === 'export' && <ExportDialog />}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
        {notice && (
          <p className={`max-w-xl rounded border px-3.5 py-2 text-sm ${notice.tone === 'error' ? 'border-bad bg-[#3a2527]' : 'border-line bg-raised'}`}>
            {notice.text}
          </p>
        )}
      </div>
    </div>
  );
}
