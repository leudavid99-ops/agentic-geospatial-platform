import { get as idbGet, set as idbSet } from 'idb-keyval';
import { create } from 'zustand';
import { DEFAULT_PYTHON, DEFAULT_SQL } from '../samples/index.ts';
import type { Language, SavedScript } from '../types.ts';

export type EngineStatus = 'idle' | 'loading' | 'ready' | 'running' | 'error';

export type PanelId = 'layers' | 'services' | 'imagery' | 'tools' | 'scripts';

interface WorkspaceState {
  projectName: string;
  language: Language;
  code: Record<Language, string>;
  scripts: SavedScript[];
  /** The saved script each tab was opened from. */
  openScript: Record<Language, string | null>;
  engines: Record<Language, { status: EngineStatus; detail: string }>;
  running: Language | null;
  /** The editor and console below the map. */
  codeOpen: boolean;
  /** The panel on the right. */
  panel: PanelId | null;
  dialog: 'settings' | 'import' | 'export' | null;
  /** Layer the export dialog starts with. */
  exporting: string | null;
  notice: { text: string; tone: 'info' | 'error' } | null;
}

export const useWorkspace = create<WorkspaceState>(() => ({
  projectName: 'Untitled project',
  language: 'python',
  code: { python: DEFAULT_PYTHON, sql: DEFAULT_SQL },
  scripts: [],
  openScript: { python: null, sql: null },
  engines: {
    python: { status: 'idle', detail: 'Starts on first run' },
    sql: { status: 'idle', detail: 'Starts on first run' },
  },
  running: null,
  codeOpen: false,
  panel: 'layers',
  dialog: null,
  exporting: null,
  notice: null,
}));

const set = useWorkspace.setState;
const get = useWorkspace.getState;
const KEY = 'geoai-workspace';

type Saved = Pick<WorkspaceState, 'projectName' | 'language' | 'code' | 'scripts' | 'openScript'>;

/** Loads the saved workspace, then writes every later change back to IndexedDB. */
export async function initWorkspace(): Promise<void> {
  try {
    const saved = await idbGet<Saved>(KEY);
    if (saved) set(saved);
  } catch {
    notify('This browser blocks local storage, so scripts will not be kept after you close the tab.', 'error');
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const { projectName, language, code, scripts, openScript } = get();
    void idbSet(KEY, { projectName, language, code, scripts, openScript } satisfies Saved);
  };
  useWorkspace.subscribe((s, p) => {
    if (
      s.projectName === p.projectName && s.language === p.language && s.code === p.code &&
      s.scripts === p.scripts && s.openScript === p.openScript
    ) return;
    clearTimeout(timer);
    timer = setTimeout(write, 400);
  });
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) write();
  });
}

export const setLanguage = (language: Language) => set({ language });
export const setCode = (language: Language, code: string) =>
  set((s) => ({ code: { ...s.code, [language]: code } }));
export const setEngine = (language: Language, status: EngineStatus, detail: string) =>
  set((s) => ({ engines: { ...s.engines, [language]: { status, detail } } }));

export function openCode(language: Language, code: string, scriptId: string | null = null): void {
  set((s) => ({
    language,
    codeOpen: true,
    code: { ...s.code, [language]: code },
    openScript: { ...s.openScript, [language]: scriptId },
  }));
}

/** Saves the active tab under a name. The same name and language overwrites. */
export function saveScript(name: string): void {
  const { language, code, scripts } = get();
  const existing = scripts.find((s) => s.name === name && s.language === language);
  const script: SavedScript = {
    id: existing?.id ?? crypto.randomUUID(),
    name, language, code: code[language], updatedAt: Date.now(),
  };
  set((s) => ({
    scripts: [script, ...s.scripts.filter((x) => x.id !== script.id)],
    openScript: { ...s.openScript, [language]: script.id },
  }));
  notify(`Saved ${name}`);
}
export const deleteScript = (id: string) =>
  set((s) => ({
    scripts: s.scripts.filter((x) => x.id !== id),
    openScript: {
      python: s.openScript.python === id ? null : s.openScript.python,
      sql: s.openScript.sql === id ? null : s.openScript.sql,
    },
  }));

export function openPanel(id: PanelId | 'settings' | 'import'): void {
  set(id === 'settings' || id === 'import' ? { dialog: id } : { panel: id });
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
export function notify(text: string, tone: 'info' | 'error' = 'info'): void {
  clearTimeout(noticeTimer);
  set({ notice: { text, tone } });
  noticeTimer = setTimeout(() => set({ notice: null }), tone === 'error' ? 9000 : 3500);
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
