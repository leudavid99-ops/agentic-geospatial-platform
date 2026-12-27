import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/sql/register';
import * as monaco from 'monaco-editor/editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { useEffect, useRef } from 'react';
import { runCode } from '../engine/run.ts';
import { setCode, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';
import { registerCompletions } from './completions.ts';
import { registerInsert } from './editorHandle.ts';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

monaco.editor.defineTheme('chart', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'dce7e8' },
    { token: 'comment', foreground: '7f99a1' },
    { token: 'keyword', foreground: '6fb7c9' },
    { token: 'string', foreground: 'e6c477' },
    { token: 'number', foreground: 'e79ab9' },
    { token: 'operator', foreground: 'a3b8be' },
    { token: 'predefined', foreground: '93c98a' },
    // The SQL grammar has its own token names, which vs-dark would otherwise colour.
    { token: 'string.sql', foreground: 'e6c477' },
    { token: 'predefined.sql', foreground: '93c98a' },
    { token: 'operator.sql', foreground: 'a3b8be' },
  ],
  colors: {
    'editor.background': '#12212a',
    'editor.lineHighlightBackground': '#182b36',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#34586a',
    'editorLineNumber.foreground': '#55707b',
    'editorLineNumber.activeForeground': '#a3b8be',
    'editorCursor.foreground': '#e6c477',
    'editorWidget.background': '#182b36',
    'editorWidget.border': '#2f4b59',
    'editorSuggestWidget.selectedBackground': '#2a4655',
    'editorIndentGuide.background1': '#203744',
  },
});
registerCompletions(monaco);

/** Runs the selection if there is one, or the whole script. */
function runFrom(editor: monaco.editor.IStandaloneCodeEditor): void {
  const { language } = useWorkspace.getState();
  const model = editor.getModel()!;
  const selection = editor.getSelection();
  const selected = selection && !selection.isEmpty() ? dedent(model.getValueInRange(selection)) : '';
  void runCode(language, selected.trim() ? selected : model.getValue());
}
function dedent(text: string): string {
  const lines = text.split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length);
  // The first line may start mid-indent when the selection does.
  const cut = Math.min(...indents);
  return Number.isFinite(cut) && cut > 0 ? lines.map((l) => l.slice(cut)).join('\n') : text;
}

export default function CodeEditor() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const { code, language } = useWorkspace.getState();
    const models: Record<Language, monaco.editor.ITextModel> = {
      python: monaco.editor.createModel(code.python, 'python'),
      sql: monaco.editor.createModel(code.sql, 'sql'),
    };
    const views: Partial<Record<Language, monaco.editor.ICodeEditorViewState | null>> = {};
    const editor = monaco.editor.create(host.current!, {
      model: models[language], theme: 'chart', automaticLayout: true, fontFamily: "'JetBrains Mono', monospace",
      fontSize: 13, lineHeight: 20, minimap: { enabled: false }, scrollBeyondLastLine: false, padding: { top: 10, bottom: 10 },
      tabSize: 4, renderLineHighlight: 'line', overviewRulerLanes: 0, fixedOverflowWidgets: true, wordBasedSuggestions: 'currentDocument',
      ariaLabel: 'Code editor',
    });
    editor.addAction({
      id: 'run', label: 'Run selection or script', contextMenuGroupId: 'navigation', contextMenuOrder: 0,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => runFrom(editor),
    });
    for (const lang of ['python', 'sql'] as const) {
      models[lang].onDidChangeContent(() => setCode(lang, models[lang].getValue()));
    }
    const stop = useWorkspace.subscribe((s, p) => {
      for (const lang of ['python', 'sql'] as const) {
        const model = models[lang];
        if (s.code[lang] !== p.code[lang] && model.getValue() !== s.code[lang]) {
          // An edit, not setValue, so that undo brings the old code back.
          model.pushEditOperations([], [{ range: model.getFullModelRange(), text: s.code[lang] }], () => null);
          if (lang === s.language) editor.setScrollTop(0);
        }
      }
      if (s.language !== p.language) {
        views[p.language] = editor.saveViewState();
        editor.setModel(models[s.language]);
        editor.restoreViewState(views[s.language] ?? null);
      }
    });
    // Until the user has clicked into a tab, its cursor position means nothing, so add at the end.
    const visited = new Set<Language>();
    editor.onDidFocusEditorText(() => visited.add(useWorkspace.getState().language));
    registerInsert((language, text) => {
      const model = editor.getModel()!;
      const at = visited.has(language) ? editor.getPosition()! : { lineNumber: model.getLineCount() };
      const line = model.getLineContent(at.lineNumber);
      // Go to the end of the current line rather than splitting it.
      const column = line.length + 1;
      const range = new monaco.Range(at.lineNumber, column, at.lineNumber, column);
      editor.setPosition({ lineNumber: at.lineNumber, column });
      editor.pushUndoStop();
      editor.executeEdits('insert', [{ range, text: `${line.trim() ? '\n' : ''}${text}\n`, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      editor.revealPositionInCenterIfOutsideViewport(editor.getPosition()!);
      editor.focus();
    });
    return () => {
      registerInsert(null);
      stop();
      editor.dispose();
      models.python.dispose();
      models.sql.dispose();
    };
  }, []);
  return <div ref={host} className="h-full" />;
}
