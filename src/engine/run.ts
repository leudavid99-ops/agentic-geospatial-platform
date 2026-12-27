import { beginRun, endRun } from '../geo/provenance.ts';
import { log } from '../store/console.ts';
import { useLayers } from '../store/layers.ts';
import { errorText, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';

/** Runs code in either language and logs what happened. */
export async function runCode(language: Language, code: string, byModel = false): Promise<boolean> {
  const { running } = useWorkspace.getState();
  if (running || !code.trim()) return false;
  useWorkspace.setState({ running: language });
  const lines = code.trim().split('\n').length;
  log({ kind: 'input', language, text: lines > 1 ? `Run ${language === 'python' ? 'Python' : 'SQL'}, ${lines} lines` : code.trim() });
  const start = performance.now();
  let ok = false;
  beginRun(language, code, byModel, useLayers.getState().layers);
  try {
    ok = language === 'python'
      ? await (await import('./python/client.ts')).runPython(code)
      : await (await import('./sql/duckdb.ts')).runSql(code);
  } catch (e) {
    log({ kind: 'error', text: errorText(e), language, code: null });
  } finally {
    endRun();
    useWorkspace.setState({ running: null });
    log({ kind: 'done', ok, ms: performance.now() - start });
  }
  return ok;
}

export function stopRun(): void {
  const { running } = useWorkspace.getState();
  if (running === 'python') void import('./python/client.ts').then((m) => m.stopPython());
  else if (running === 'sql') void import('./sql/duckdb.ts').then((m) => m.stopSql());
}
