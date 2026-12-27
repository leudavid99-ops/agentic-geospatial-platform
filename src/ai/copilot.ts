import { create } from 'zustand';
import { errorText, useWorkspace } from '../store/workspace.ts';
import { chat, type ChatMessage } from './client.ts';
import { systemMessage } from './context.ts';

export interface CopilotMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  error?: string;
}
export const useCopilot = create<{ messages: CopilotMessage[]; busy: boolean; draft: string }>(() => ({
  messages: [], busy: false, draft: '',
}));
const set = useCopilot.setState;
let nextId = 1;
let abort: AbortController | null = null;

export async function ask(text: string): Promise<void> {
  if (useCopilot.getState().busy || !text.trim()) return;
  const answer = nextId + 1;
  const history = useCopilot.getState().messages.filter((m) => m.text && !m.error).slice(-12);
  set((s) => ({
    busy: true, draft: '',
    messages: [...s.messages, { id: nextId, role: 'user', text }, { id: answer, role: 'assistant', text: '' }],
  }));
  nextId += 2;
  const patch = (p: Partial<CopilotMessage>) =>
    set((s) => ({ messages: s.messages.map((m) => (m.id === answer ? { ...m, ...p } : m)) }));
  abort = new AbortController();
  try {
    const messages: ChatMessage[] = [
      systemMessage(), ...history.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: text },
    ];
    await chat(messages, (t) => patch({ text: t }), abort.signal);
  } catch (e) {
    if (!abort.signal.aborted) patch({ error: errorText(e) });
  } finally {
    abort = null;
    set({ busy: false });
  }
}
export const stopAnswer = () => abort?.abort();
export const clearChat = () => {
  stopAnswer();
  set({ messages: [] });
};

export function explainError(error: string, code: string | null): void {
  useWorkspace.setState({ copilotOpen: true });
  void ask(`My code failed. Explain the error and fix it.\n\n\`\`\`\n${error.slice(0, 3000)}\n\`\`\`${code ? `\n\nThe statement was:\n\`\`\`sql\n${code.slice(0, 3000)}\n\`\`\`` : ''}`);
}
