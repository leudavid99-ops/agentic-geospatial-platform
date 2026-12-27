import { openCode, setLanguage, useWorkspace } from '../store/workspace.ts';
import type { Language } from '../types.ts';

let insert: ((language: Language, text: string) => void) | null = null;
/** The Monaco component registers itself here, so other panels need not load Monaco. */
export const registerInsert = (fn: typeof insert) => void (insert = fn);

/** Puts code at the cursor of the matching tab, on its own lines. */
export function insertCode(language: Language, code: string): void {
  if (!insert || !useWorkspace.getState().code[language].trim()) return openCode(language, `${code}\n`);
  useWorkspace.setState({ codeOpen: true });
  setLanguage(language);
  insert(language, code);
}
