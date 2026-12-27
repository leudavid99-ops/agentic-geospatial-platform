import { useEffect, useState } from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { ConsolePane } from './components/ConsolePane.tsx';
import { Copilot } from './components/Copilot.tsx';
import { EditorPane } from './components/EditorPane.tsx';
import { ImportDialog, importAll } from './components/ImportDialog.tsx';
import { MapPane } from './components/MapPane.tsx';
import { SettingsDialog } from './components/SettingsDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Toolbar } from './components/Toolbar.tsx';
import { runCode } from './engine/run.ts';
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
  const copilotOpen = useWorkspace((s) => s.copilotOpen);
  const dialog = useWorkspace((s) => s.dialog);
  const notice = useWorkspace((s) => s.notice);
  const narrow = useNarrow();
  const [sidebarOpen, setSidebarOpen] = useState(!narrow);
  const [dropping, setDropping] = useState(false);
  const columns = useDefaultLayout({ id: narrow ? 'rows' : 'columns', storage: localStorage });
  const center = useDefaultLayout({ id: 'center', storage: localStorage });

  // Monaco handles the shortcut while it has focus; this covers the rest of the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.defaultPrevented) {
        e.preventDefault();
        const { language, code } = useWorkspace.getState();
        void runCode(language, code[language]);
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

  return (
    <div className="flex h-full flex-col">
      <Toolbar sidebarOpen={sidebarOpen} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <main className="relative flex min-h-0 flex-1">
        {sidebarOpen && <Sidebar floating={narrow} onClose={() => setSidebarOpen(false)} />}
        <Group
          key={narrow ? 'rows' : 'columns'}
          orientation={narrow ? 'vertical' : 'horizontal'}
          defaultLayout={columns.defaultLayout}
          onLayoutChanged={columns.onLayoutChanged}
          className="min-w-0 flex-1"
        >
          <Panel id="code" defaultSize="46%" minSize="20%">
            <Group orientation="vertical" defaultLayout={center.defaultLayout} onLayoutChanged={center.onLayoutChanged}>
              <Panel id="editor" defaultSize="62%" minSize="15%"><EditorPane /></Panel>
              <Separator className="splitter-y" aria-label="Resize editor and console" />
              <Panel id="console" defaultSize="38%" minSize="10%"><ConsolePane /></Panel>
            </Group>
          </Panel>
          <Separator className={narrow ? 'splitter-y' : 'splitter-x'} aria-label="Resize code and map" />
          <Panel id="map" defaultSize="54%" minSize="20%"><MapPane /></Panel>
        </Group>
        {copilotOpen && <Copilot />}
        {dropping && (
          <div className="pointer-events-none absolute inset-2 z-40 grid place-items-center rounded border-2 border-dashed border-shoal bg-deep/85 text-center">
            <p className="text-lg font-medium">
              Drop to add to the map
              <span className="block text-sm font-normal text-soft">GeoJSON, GeoParquet, CSV, GeoTIFF or zipped Shapefile</span>
            </p>
          </div>
        )}
      </main>
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'import' && <ImportDialog />}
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
