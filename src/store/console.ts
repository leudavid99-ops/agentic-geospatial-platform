import { create } from 'zustand';
import type { ConsoleEntry, NewConsoleEntry } from '../types.ts';

const MAX_ENTRIES = 600;
let nextId = 1;

export const useConsole = create<{ entries: ConsoleEntry[] }>(() => ({ entries: [] }));

export function log(entry: NewConsoleEntry): void {
  useConsole.setState((s) => {
    const last = s.entries.at(-1);
    // Printing in a loop should not create one DOM node per line.
    if (
      last && (entry.kind === 'stdout' || entry.kind === 'stderr') &&
      last.kind === entry.kind && last.text.length < 20_000
    ) {
      return { entries: s.entries.with(-1, { ...last, text: `${last.text}\n${entry.text}` }) };
    }
    return { entries: [...s.entries, { ...entry, id: nextId++ } as ConsoleEntry].slice(-MAX_ENTRIES) };
  });
}
export const clearConsole = () => useConsole.setState({ entries: [] });
export const lastError = () =>
  useConsole.getState().entries.findLast((e) => e.kind === 'error') as
    | Extract<ConsoleEntry, { kind: 'error' }>
    | undefined;
