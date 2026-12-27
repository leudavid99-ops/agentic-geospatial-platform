import { create } from 'zustand';
import { chat, type ChatMessage, type ToolCall } from '../ai/client.ts';
import { systemMessage } from '../ai/context.ts';
import { importData } from '../geo/importers.ts';
import { getLanguage, t } from '../i18n.ts';
import { findLayer, useLayers } from '../store/layers.ts';
import { useSettings } from '../store/settings.ts';
import { errorText, openPanel } from '../store/workspace.ts';
import type { Language, Layer, Provenance } from '../types.ts';
import { actionByName, ACTIONS, Unsure, type ActionContext, type Choice, type Result, type StepUpdate } from './actions.ts';
import { parseCommand, type Call } from './commands.ts';

export interface Step extends StepUpdate {
  id: number;
  label: string;
  status: 'running' | 'confirm' | 'done' | 'error' | 'stopped';
  code?: { language: Language; code: string };
  /** Origin of the layers this step added. */
  made?: { name: string; provenance: Provenance }[];
  /** Other datasets the person can pick. */
  choices?: Choice[];
}
export interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  steps: Step[];
  error?: string;
  /** Set when the request was not understood without a model. */
  unclear?: boolean;
  /** Layers before this answer, for undo. */
  before?: Layer[];
  /** What the model saw and said during this answer. */
  wire?: ChatMessage[];
}
export const useAgent = create<{ messages: Message[]; busy: boolean; draft: string }>(() => ({ messages: [], busy: false, draft: '' }));
const set = useAgent.setState;
const get = useAgent.getState;

const MAX_ROUNDS = 14;
let nextId = 1;
let abort: AbortController | null = null;
const answers = new Map<number, (yes: boolean) => void>();

const patchMessage = (id: number, change: (m: Message) => Partial<Message>) =>
  set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...change(m) } : m)) }));
const patchStep = (message: number, step: number, p: Partial<Step>) =>
  patchMessage(message, (m) => ({ steps: m.steps.map((s) => (s.id === step ? { ...s, ...p } : s)) }));

/** The person's answer to "Run this code?". */
export const answerStep = (id: number, yes: boolean) => answers.get(id)?.(yes);

type Task = (c: ActionContext) => Promise<Result>;
/** Runs one action as a visible step. Throws after marking the step as failed. */
async function runStep(message: number, label: string, task: Task, signal: AbortSignal): Promise<unknown> {
  const id = nextId++;
  let over = false;
  const patch = (p: Partial<Step>) => patchStep(message, id, p);
  // Work that runs on for a moment after an error must not write over the message.
  const update = (p: StepUpdate) => {
    if (!over) patch(p);
  };
  patchMessage(message, (m) => ({ steps: [...m.steps, { id, label, status: 'running' }] }));
  const confirm = (language: Language, code: string) => new Promise<boolean>((resolve) => {
    const finish = (yes: boolean) => {
      answers.delete(id);
      signal.removeEventListener('abort', refuse);
      patch({ status: 'running' });
      resolve(yes);
    };
    const refuse = () => finish(false);
    signal.addEventListener('abort', refuse, { once: true });
    answers.set(id, finish);
    patch({ status: 'confirm', code: { language, code } });
  });
  try {
    signal.throwIfAborted();
    const { layers: old } = useLayers.getState();
    const newest = old[0]?.id;
    const { text, data, choices } = await task({ signal, update, confirm });
    const { layers } = useLayers.getState();
    const top = layers[0];
    const made = layers.filter((l) => !old.some((x) => x.id === l.id && x.version === l.version)).map(({ name, provenance }) => ({ name, provenance }));
    over = true;
    patch({ status: 'done', detail: text, fraction: null, choices, made, ...(top && top.id !== newest ? { layer: top.name } : {}) });
    return data;
  } catch (e) {
    over = true;
    if (signal.aborted) patch({ status: 'stopped', fraction: null });
    else patch({ status: 'error', detail: errorText(e), fraction: null, ...(e instanceof Unsure ? { choices: e.choices } : {}) });
    throw e;
  }
}
const runCall = (message: number, { name, args }: Call, signal: AbortSignal) => {
  const action = actionByName(name);
  if (!action) throw new Error(`There is no tool called ${name}. Tools: ${ACTIONS.map((a) => a.name).join(', ')}.`);
  return runStep(message, action.label(args), (c) => action.run(args, c), signal);
};

/** Starts an answer, runs the work and records how it ended. */
async function answer(question: string | null, work: (id: number, signal: AbortSignal) => Promise<void>): Promise<void> {
  if (get().busy) return;
  const id = nextId++;
  const before = useLayers.getState().layers;
  set((s) => ({
    busy: true,
    messages: [
      ...s.messages, ...(question ? [{ id: nextId++, role: 'user' as const, text: question, steps: [] }] : []),
      { id, role: 'assistant', text: '', steps: [], before },
    ],
  }));
  const controller = (abort = new AbortController());
  try {
    await work(id, controller.signal);
  } catch (e) {
    // A failed step already shows its own error.
    const failed = get().messages.find((m) => m.id === id)?.steps.some((s) => s.status === 'error');
    if (!controller.signal.aborted && !failed) patchMessage(id, () => ({ error: errorText(e) }));
  } finally {
    abort = null;
    const changed = useLayers.getState().layers !== before;
    patchMessage(id, () => (changed ? {} : { before: undefined }));
    set({ busy: false });
  }
}

/** Handles a request, with the chosen model or, without one, through the built-in commands. */
export async function ask(text: string): Promise<void> {
  const question = text.trim();
  if (!question || get().busy) return;
  const history = get().messages;
  set({ draft: '' });
  const { model } = useSettings.getState();
  await answer(question, model ? (id, signal) => withModel(id, question, history, signal) : (id, signal) => withCommands(id, question, signal));
}

/** Loads a dataset the person picked from the suggestions. */
export const choose = (c: Choice) => answer(c.label, async (id, signal) => void (await runCall(id, c, signal)));

async function withCommands(id: number, question: string, signal: AbortSignal): Promise<void> {
  const parsed = parseCommand(question);
  if ('unclear' in parsed) {
    patchMessage(id, () => ({ unclear: true, text: t('I did not understand "{text}".', { text: parsed.unclear }) }));
    return;
  }
  for (const call of parsed.calls) await runCall(id, call, signal);
}

/** Earlier turns as the model saw them. Whole turns only, so tool results keep their calls. */
function remembered(history: Message[]): ChatMessage[] {
  const turns: ChatMessage[][] = [];
  for (const m of history) {
    if (m.role === 'user') turns.push([{ role: 'user', content: m.text }]);
    else if (m.wire?.length) turns.at(-1)?.push(...m.wire);
    else {
      const done = m.steps.map((s) => `${s.label}: ${s.status === 'done' ? (s.detail ?? 'done') : s.status}`).join('\n');
      turns.at(-1)?.push({ role: 'assistant', content: m.text || done || '(no answer)' });
    }
  }
  return turns.slice(-8).flat();
}

const parseArgs = (call: ToolCall): Record<string, unknown> => {
  const raw: unknown = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The arguments must be a JSON object.');
  return raw as Record<string, unknown>;
};

async function withModel(id: number, question: string, history: Message[], signal: AbortSignal): Promise<void> {
  const wire: ChatMessage[] = [];
  const past = remembered(history);
  const tools = ACTIONS.map(({ name, description, properties, required }) => ({
    type: 'function' as const, function: { name, description, parameters: { type: 'object', properties, required: required ?? [] } },
  }));
  let said = '';
  for (let round = 0; round < MAX_ROUNDS; round++) {
    // The workspace is described afresh each round, because the tools change it.
    const reply = await chat([systemMessage(), ...past, { role: 'user', content: question }, ...wire], {
      tools, signal, onText: (text) => patchMessage(id, () => ({ text: said + text })),
    });
    wire.push({ role: 'assistant', content: reply.text, ...(reply.calls.length ? { tool_calls: reply.calls } : {}) });
    if (reply.text) said += `${reply.text}\n\n`;
    patchMessage(id, () => ({ text: said.trim() }));
    if (!reply.calls.length) {
      patchMessage(id, () => ({ wire }));
      return;
    }
    for (const call of reply.calls) {
      let result: unknown;
      try {
        result = await runCall(id, { name: call.function.name, args: parseArgs(call) }, signal);
      } catch (e) {
        if (signal.aborted) throw e;
        result = { error: errorText(e) };
      }
      wire.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 8000) });
    }
  }
  throw new Error(t('Stopped after {n} rounds. Ask again to continue.', { n: MAX_ROUNDS }));
}

export const stopAgent = () => abort?.abort();
export function clearChat(): void {
  stopAgent();
  set({ messages: [] });
}
export function undo(id: number): void {
  const before = get().messages.find((m) => m.id === id)?.before;
  if (!before || get().busy) return;
  useLayers.setState({ layers: before, selectedId: null });
  // Later answers built on what was just removed.
  set((s) => ({ messages: s.messages.map((m) => (m.id >= id ? { ...m, before: undefined } : m)) }));
}

/** Loads files or addresses as steps in the chat. Resolves to the error messages. */
export async function importAll(sources: (File | string)[]): Promise<string[]> {
  const errors: string[] = [];
  if (get().busy) return [t('Wait until the current request is finished, or stop it.')];
  await answer(null, async (id, signal) => {
    for (const source of sources) {
      const label = typeof source === 'string' ? source : source.name;
      await runStep(id, t('Load {kind}', { kind: label }), async (c) => {
        const { name, note } = await importData(source);
        const layer = findLayer(name);
        c.update({ layer: name });
        const count = layer?.kind === 'vector' ? t('{n} objects', { n: layer.data.features.length.toLocaleString(getLanguage()) }) : t('Image');
        return { text: [count, note].filter(Boolean).join('. '), data: null };
      }, signal).catch((e: unknown) => errors.push(errorText(e)));
    }
  });
  return errors;
}

export function explainError(error: string, code: string | null): void {
  if (!useSettings.getState().model) return openPanel('settings');
  void ask(`${t('My code failed. Explain the error and fix it.')}\n\n\`\`\`\n${error.slice(0, 3000)}\n\`\`\`${code ? `\n\n\`\`\`sql\n${code.slice(0, 3000)}\n\`\`\`` : ''}`);
}
